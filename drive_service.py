"""Todo lo que habla con la API de Google Drive: listar, construir el árbol
de carpetas/PDFs visible para el usuario, y descargar contenido a disco."""
import io
import os

from google.auth.transport.requests import Request
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload

from auth import credentials_from_dict, credentials_to_dict

FOLDER_MIME = "application/vnd.google-apps.folder"
PDF_MIME = "application/pdf"


def get_drive_service(session):
    creds = credentials_from_dict(session["credentials"])
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
        session["credentials"] = credentials_to_dict(creds)
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def _list_all(service, query, fields):
    items = []
    page_token = None
    while True:
        resp = (
            service.files()
            .list(
                q=query,
                spaces="drive",
                fields=f"nextPageToken, files({fields})",
                pageToken=page_token,
                pageSize=1000,
            )
            .execute()
        )
        items.extend(resp.get("files", []))
        page_token = resp.get("nextPageToken")
        if not page_token:
            break
    return items


def fetch_tree(service):
    """Trae todas las carpetas y PDFs visibles y reconstruye la jerarquía:
    cualquier elemento cuyo padre no esté en nuestro propio conjunto se
    trata como raíz (esto cubre 'Mi unidad', unidades compartidas conmigo, etc.)."""
    query = f"trashed=false and (mimeType='{FOLDER_MIME}' or mimeType='{PDF_MIME}')"
    fields = "id,name,mimeType,parents,size,modifiedTime"
    items = _list_all(service, query, fields)

    by_id = {item["id"]: item for item in items}
    children = {}
    roots = []

    for item in items:
        parents = item.get("parents") or []
        parent_id = parents[0] if parents else None
        if parent_id and parent_id in by_id:
            children.setdefault(parent_id, []).append(item)
        else:
            roots.append(item)

    def build_node(item):
        node = {
            "id": item["id"],
            "name": item["name"],
            "type": "folder" if item["mimeType"] == FOLDER_MIME else "pdf",
        }
        if node["type"] == "pdf":
            node["size"] = int(item.get("size", 0) or 0)
            node["modifiedTime"] = item.get("modifiedTime")
        else:
            kids = children.get(item["id"], [])
            kids.sort(key=lambda x: (x["mimeType"] != FOLDER_MIME, x["name"].lower()))
            node["children"] = [build_node(k) for k in kids]
        return node

    roots.sort(key=lambda x: (x["mimeType"] != FOLDER_MIME, x["name"].lower()))
    return [build_node(r) for r in roots]


def get_metadata(service, file_id):
    return service.files().get(fileId=file_id, fields="id,name,mimeType").execute()


def download_file_bytes(service, file_id):
    req = service.files().get_media(fileId=file_id)
    buf = io.BytesIO()
    downloader = MediaIoBaseDownload(buf, req)
    done = False
    while not done:
        _, done = downloader.next_chunk()
    buf.seek(0)
    return buf.read()


def list_folder_recursive(service, folder_id, path_prefix=""):
    """Devuelve una lista de dicts para cada archivo (no carpeta) anidado
    bajo folder_id, recursivamente, con su ruta relativa."""
    query = f"'{folder_id}' in parents and trashed=false"
    fields = "id,name,mimeType"
    items = _list_all(service, query, fields)
    results = []
    for item in items:
        rel_path = f"{path_prefix}{item['name']}"
        if item["mimeType"] == FOLDER_MIME:
            results.extend(list_folder_recursive(service, item["id"], rel_path + "/"))
        else:
            results.append(
                {
                    "id": item["id"],
                    "name": item["name"],
                    "mimeType": item["mimeType"],
                    "rel_path": rel_path,
                }
            )
    return results


def _download_to(service, file_id, name, workdir, subdir=""):
    target_dir = os.path.join(workdir, subdir) if subdir else workdir
    os.makedirs(target_dir, exist_ok=True)
    safe_name = name.replace("/", "_")
    path = os.path.join(target_dir, safe_name)
    data = download_file_bytes(service, file_id)
    with open(path, "wb") as fh:
        fh.write(data)
    return path


def expand_selection_to_pdf_files(service, ids, workdir):
    """Dada una mezcla de ids de archivo y de carpeta, descarga y devuelve
    las rutas locales de todos los PDFs (expandiendo carpetas recursivamente
    y filtrando solo PDFs)."""
    pdf_paths = []
    seen = set()
    for item_id in ids:
        meta = get_metadata(service, item_id)
        if meta["mimeType"] == FOLDER_MIME:
            for f in list_folder_recursive(service, item_id):
                if f["mimeType"] == PDF_MIME and f["id"] not in seen:
                    seen.add(f["id"])
                    pdf_paths.append(_download_to(service, f["id"], f["name"], workdir))
        elif meta["mimeType"] == PDF_MIME:
            if item_id not in seen:
                seen.add(item_id)
                pdf_paths.append(_download_to(service, item_id, meta["name"], workdir))
    return pdf_paths


def expand_selection_to_all_files(service, ids, workdir):
    """Dada una mezcla de ids de archivo y de carpeta, descarga TODO el
    contenido (cualquier tipo de archivo), preservando la ruta relativa de
    carpetas para armar el comprimido."""
    results = []
    seen = set()
    for item_id in ids:
        meta = get_metadata(service, item_id)
        if meta["mimeType"] == FOLDER_MIME:
            base = meta["name"]
            for f in list_folder_recursive(service, item_id, path_prefix=f"{base}/"):
                if f["id"] not in seen:
                    seen.add(f["id"])
                    subdir = os.path.dirname(f["rel_path"])
                    local_path = _download_to(
                        service, f["id"], os.path.basename(f["rel_path"]), workdir, subdir=subdir
                    )
                    results.append({"local_path": local_path, "arcname": f["rel_path"]})
        else:
            if item_id not in seen:
                seen.add(item_id)
                local_path = _download_to(service, item_id, meta["name"], workdir)
                results.append({"local_path": local_path, "arcname": meta["name"]})
    return results
