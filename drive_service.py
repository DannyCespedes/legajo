"""Todo lo que habla con la API de Google Drive: listar, construir el árbol
de carpetas/PDFs visible para el usuario, y descargar contenido a disco.

Las funciones de "resolver" (resolve_*) solo listan metadatos (rápido) y las
de "descargar" (download_*) traen los bytes a disco y aceptan un callback de
progreso opcional, para que quien llame pueda reportar avance real en una
barra de progreso en vez de un spinner indeterminado.
"""
import io
import os

from google.auth.transport.requests import Request
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload

from auth import credentials_from_dict, credentials_to_dict

FOLDER_MIME = "application/vnd.google-apps.folder"
PDF_MIME = "application/pdf"


def get_drive_service(session):
    """Construye el servicio de Drive a partir de la sesión Flask del hilo
    principal (dentro de una petición HTTP). Si el token estaba vencido, la
    sesión queda actualizada con el token refrescado."""
    creds = credentials_from_dict(session["credentials"])
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
        session["credentials"] = credentials_to_dict(creds)
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def build_drive_service_from_dict(creds_dict):
    """Igual que get_drive_service, pero a partir de un dict de credenciales
    ya extraído (no de la sesión Flask). Pensado para usarse dentro de un
    hilo en segundo plano, donde la sesión de la petición ya no está
    disponible. El refresco del token, si ocurre, no se guarda de vuelta en
    ningún lado (vive solo mientras dura el hilo)."""
    creds = credentials_from_dict(creds_dict)
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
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
    return service.files().get(fileId=file_id, fields="id,name,mimeType,size").execute()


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
    fields = "id,name,mimeType,size"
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
                    "size": int(item.get("size", 0) or 0),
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


# ---------- PDFs solamente (usado por unir y comprimir/optimizar) ----------

def resolve_pdf_entries(service, ids):
    """Dada una mezcla de ids de archivo y de carpeta, resuelve (sin
    descargar) la lista plana de PDFs, expandiendo carpetas recursivamente.
    Respeta el orden de 'ids' para los archivos sueltos, lo cual importa
    para el orden de unión."""
    entries = []
    seen = set()
    for item_id in ids:
        meta = get_metadata(service, item_id)
        if meta["mimeType"] == FOLDER_MIME:
            for f in list_folder_recursive(service, item_id):
                if f["mimeType"] == PDF_MIME and f["id"] not in seen:
                    seen.add(f["id"])
                    entries.append({"id": f["id"], "name": f["name"]})
        elif meta["mimeType"] == PDF_MIME:
            if item_id not in seen:
                seen.add(item_id)
                entries.append({"id": item_id, "name": meta["name"]})
    return entries


def download_pdf_entries(service, entries, workdir, progress_cb=None):
    """Descarga cada entry (de resolve_pdf_entries) a workdir. progress_cb,
    si se pasa, se llama como progress_cb(completados, total) tras cada
    descarga, para poder reportar avance real."""
    paths = []
    total = len(entries)
    for i, entry in enumerate(entries, start=1):
        paths.append(_download_to(service, entry["id"], entry["name"], workdir))
        if progress_cb:
            progress_cb(i, total)
    return paths


def expand_selection_to_pdf_files(service, ids, workdir):
    """Atajo síncrono (sin progreso) que combina resolve + download.
    Se mantiene por compatibilidad/uso simple."""
    entries = resolve_pdf_entries(service, ids)
    return download_pdf_entries(service, entries, workdir)


# ---------- cualquier archivo (usado por comprimir/descargar sin unir) ----------

def resolve_all_entries(service, ids):
    """Como resolve_pdf_entries, pero para cualquier tipo de archivo (no
    solo PDFs) y preservando la ruta relativa dentro de carpetas."""
    entries = []
    seen = set()
    for item_id in ids:
        meta = get_metadata(service, item_id)
        if meta["mimeType"] == FOLDER_MIME:
            base = meta["name"]
            for f in list_folder_recursive(service, item_id, path_prefix=f"{base}/"):
                if f["id"] not in seen:
                    seen.add(f["id"])
                    entries.append(
                        {"id": f["id"], "name": f["name"], "rel_path": f["rel_path"]}
                    )
        else:
            if item_id not in seen:
                seen.add(item_id)
                entries.append(
                    {"id": item_id, "name": meta["name"], "rel_path": meta["name"]}
                )
    return entries


def download_all_entries(service, entries, workdir, progress_cb=None):
    results = []
    total = len(entries)
    for i, entry in enumerate(entries, start=1):
        subdir = os.path.dirname(entry["rel_path"])
        local_path = _download_to(
            service, entry["id"], os.path.basename(entry["rel_path"]), workdir, subdir=subdir
        )
        results.append({"local_path": local_path, "arcname": entry["rel_path"]})
        if progress_cb:
            progress_cb(i, total)
    return results


def expand_selection_to_all_files(service, ids, workdir):
    """Atajo síncrono (sin progreso) que combina resolve + download."""
    entries = resolve_all_entries(service, ids)
    return download_all_entries(service, entries, workdir)


def download_single_file(service, file_id, name, workdir):
    """Descarga un único archivo (por ejemplo, para extraer páginas de un
    solo PDF) directamente en workdir."""
    return _download_to(service, file_id, name, workdir)
