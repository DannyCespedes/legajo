import io
import os
import re
import shutil
import tempfile
from datetime import datetime
from functools import wraps

from dotenv import load_dotenv
from flask import (
    Flask,
    after_this_request,
    jsonify,
    redirect,
    render_template,
    request,
    send_file,
    session,
    url_for,
)
from flask_session import Session

import jobs
from archive_tools import create_archive, rar_available
from auth import build_flow
from drive_service import (
    PDF_MIME,
    build_drive_service_from_dict,
    download_all_entries,
    download_file_bytes,
    download_pdf_entries,
    download_single_file,
    fetch_tree,
    get_drive_service,
    get_metadata,
    resolve_all_entries,
    resolve_pdf_entries,
)
from pdf_tools import extract_pages, merge_pdfs, optimize_pdf, render_first_page_png

load_dotenv()

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "dev-secret-change-me")
app.config["SESSION_TYPE"] = "filesystem"
app.config["SESSION_FILE_DIR"] = os.path.join(tempfile.gettempdir(), "drive_pdf_sessions")
app.config["SESSION_PERMANENT"] = False
Session(app)

SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]

# Caché en disco de miniaturas ya generadas, para no volver a descargar y
# renderizar el mismo PDF cada vez que se pinta la vista de cuadrícula.
THUMB_CACHE_DIR = os.path.join(tempfile.gettempdir(), "drive_pdf_thumbs")
os.makedirs(THUMB_CACHE_DIR, exist_ok=True)

_INVALID_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\r\n\t]')
_KNOWN_EXTENSIONS = [".tar.gz", ".pdf", ".zip", ".rar"]


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if "credentials" not in session:
            return jsonify({"error": "not_authenticated"}), 401
        return view(*args, **kwargs)

    return wrapped


def _sanitize_stem(raw):
    """Limpia un nombre de archivo propuesto por el usuario: quita
    caracteres inválidos en un sistema de archivos y cualquier extensión ya
    conocida (la extensión final la decide cada operación). Devuelve ''
    si no queda nada útil, para que quien llame use un nombre por defecto."""
    name = (raw or "").strip()
    if not name:
        return ""
    name = _INVALID_FILENAME_CHARS.sub("_", name)
    lower = name.lower()
    for ext in _KNOWN_EXTENSIONS:
        if lower.endswith(ext):
            name = name[: -len(ext)]
            break
    name = name.strip(" .")
    return name


def _timestamp():
    return datetime.now().strftime("%Y%m%d_%H%M%S")


@app.route("/")
def index():
    if "credentials" not in session:
        return render_template("login.html")
    return render_template("index.html", rar_available=rar_available())


@app.route("/login")
def login():
    flow = build_flow(SCOPES)
    auth_url, state = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
    )
    session["state"] = state
    session["code_verifier"] = flow.code_verifier
    return redirect(auth_url)


@app.route("/oauth2callback")
def oauth2callback():
    state = session.get("state")
    flow = build_flow(SCOPES, state=state)
    flow.code_verifier = session.get("code_verifier")
    flow.fetch_token(authorization_response=request.url)
    from auth import credentials_to_dict

    session["credentials"] = credentials_to_dict(flow.credentials)
    return redirect(url_for("index"))


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("index"))


@app.route("/api/tree")
@login_required
def api_tree():
    service = get_drive_service(session)
    tree = fetch_tree(service)
    return jsonify(tree)


@app.route("/api/preview/<file_id>")
@login_required
def api_preview(file_id):
    """Sirve el PDF original para mostrarlo en el visor embebido del modal
    de vista previa (sin forzar descarga)."""
    service = get_drive_service(session)
    try:
        data = download_file_bytes(service, file_id)
    except Exception as exc:
        return jsonify({"error": f"No se pudo abrir el PDF: {exc}"}), 502

    return send_file(
        io.BytesIO(data),
        mimetype="application/pdf",
        as_attachment=False,
        download_name="vista_previa.pdf",
    )


@app.route("/api/thumbnail/<file_id>")
@login_required
def api_thumbnail(file_id):
    """Devuelve una miniatura PNG de la primera página del PDF, usada en la
    vista de cuadrícula. Se cachea en disco por id de archivo."""
    cache_path = os.path.join(THUMB_CACHE_DIR, f"{file_id}.png")
    if os.path.exists(cache_path):
        return send_file(cache_path, mimetype="image/png")

    service = get_drive_service(session)
    try:
        data = download_file_bytes(service, file_id)
    except Exception:
        return jsonify({"error": "No se pudo descargar el archivo."}), 502

    png_bytes = render_first_page_png(data)
    if not png_bytes:
        return jsonify({"error": "No se pudo generar la miniatura."}), 422

    with open(cache_path, "wb") as fh:
        fh.write(png_bytes)
    return send_file(cache_path, mimetype="image/png")


# ---------------------------------------------------------------------------
# Trabajos en segundo plano: cada operación larga (unir, comprimir, optimizar,
# extraer) se lanza en un hilo y reporta progreso real en jobs.py, que el
# frontend consulta por polling en /api/jobs/<id> hasta que termina, y ahí
# descarga el resultado en /api/jobs/<id>/download.
# ---------------------------------------------------------------------------


def _start_job(worker, *args):
    job_id = jobs.create_job()
    jobs.run_in_background(worker, job_id, *args)
    return job_id


@app.route("/api/jobs/<job_id>")
@login_required
def api_job_status(job_id):
    job = jobs.get_job(job_id)
    if not job:
        return jsonify({"error": "not_found"}), 404
    return jsonify(
        {
            "status": job["status"],
            "progress": job["progress"],
            "stage": job["stage"],
            "error": job["error"],
            "extra": job["extra"],
        }
    )


@app.route("/api/jobs/<job_id>/download")
@login_required
def api_job_download(job_id):
    job = jobs.get_job(job_id)
    if not job:
        return jsonify({"error": "not_found"}), 404
    if job["status"] == "error":
        return jsonify({"error": job["error"] or "Ocurrió un error."}), 500
    if job["status"] != "done":
        return jsonify({"error": "not_ready"}), 409

    @after_this_request
    def cleanup(response):
        jobs.cleanup_job_workdir(job_id)
        jobs.delete_job(job_id)
        return response

    return send_file(job["result_path"], as_attachment=True, download_name=job["download_name"])


# ---------- unir PDFs ----------


@app.route("/api/merge", methods=["POST"])
@login_required
def api_merge():
    data = request.get_json(force=True) or {}
    ids = data.get("ids", [])
    if not ids:
        return jsonify({"error": "Selecciona al menos un PDF."}), 400

    stem = _sanitize_stem(data.get("filename")) or f"documento_unido_{_timestamp()}"
    filename = stem + ".pdf"

    service = get_drive_service(session)  # valida sesión y refresca token si hace falta
    creds_dict = session["credentials"]

    job_id = _start_job(_run_merge_job, creds_dict, ids, filename)
    return jsonify({"job_id": job_id}), 202


def _run_merge_job(job_id, creds_dict, ids, filename):
    workdir = tempfile.mkdtemp(prefix="merge_")
    jobs.update_job(job_id, workdir=workdir)
    try:
        service = build_drive_service_from_dict(creds_dict)
        jobs.update_job(job_id, progress=3, stage="Buscando PDFs en Drive…")
        entries = resolve_pdf_entries(service, ids)
        if not entries:
            jobs.fail_job(job_id, "No se encontraron PDFs en la selección.")
            return

        def on_download(done, total):
            pct = 5 + int((done / total) * 65)
            plural = "s" if total != 1 else ""
            jobs.update_job(job_id, progress=pct, stage=f"Descargando {done} de {total} PDF{plural}…")

        pdf_paths = download_pdf_entries(service, entries, workdir, progress_cb=on_download)

        jobs.update_job(job_id, progress=85, stage="Uniendo páginas…")
        output_path = os.path.join(workdir, filename)
        errors = merge_pdfs(pdf_paths, output_path)

        stage = "Listo."
        if errors:
            stage = f"Listo (se omitieron {len(errors)} PDF con contraseña)."
        jobs.finish_job(job_id, output_path, filename, stage=stage)
    except Exception as exc:
        jobs.fail_job(job_id, f"Error al unir: {exc}")


# ---------- descargar comprimido (sin unir) ----------


@app.route("/api/archive", methods=["POST"])
@login_required
def api_archive():
    data = request.get_json(force=True) or {}
    ids = data.get("ids", [])
    fmt = (data.get("format") or "zip").lower()

    if not ids:
        return jsonify({"error": "Selecciona al menos un archivo o carpeta."}), 400
    if fmt not in ("zip", "tar", "rar"):
        return jsonify({"error": "Formato no soportado."}), 400
    if fmt == "rar" and not rar_available():
        return (
            jsonify(
                {
                    "error": "rar_unavailable",
                    "message": (
                        "El servidor no tiene instalado el binario 'rar' "
                        "(herramienta propietaria). Usa ZIP o TAR.GZ."
                    ),
                }
            ),
            501,
        )

    stem = _sanitize_stem(data.get("filename")) or f"certificados_{_timestamp()}"

    service = get_drive_service(session)
    creds_dict = session["credentials"]

    job_id = _start_job(_run_archive_job, creds_dict, ids, fmt, stem)
    return jsonify({"job_id": job_id}), 202


def _run_archive_job(job_id, creds_dict, ids, fmt, filename_stem):
    workdir = tempfile.mkdtemp(prefix="archive_")
    jobs.update_job(job_id, workdir=workdir)
    try:
        service = build_drive_service_from_dict(creds_dict)
        jobs.update_job(job_id, progress=3, stage="Buscando archivos en Drive…")
        entries = resolve_all_entries(service, ids)
        if not entries:
            jobs.fail_job(job_id, "No se encontraron archivos en la selección.")
            return

        def on_download(done, total):
            pct = 5 + int((done / total) * 55)
            plural = "s" if total != 1 else ""
            jobs.update_job(job_id, progress=pct, stage=f"Descargando {done} de {total} archivo{plural}…")

        files_info = download_all_entries(service, entries, workdir, progress_cb=on_download)

        def on_archive(done, total):
            pct = 62 + int((done / total) * 33)
            jobs.update_job(job_id, progress=pct, stage=f"Comprimiendo {done} de {total}…")

        archive_path, out_name = create_archive(
            workdir, files_info, filename_stem, fmt, progress_cb=on_archive
        )
        jobs.finish_job(job_id, archive_path, out_name)
    except RuntimeError as exc:
        jobs.fail_job(job_id, str(exc))
    except Exception as exc:
        jobs.fail_job(job_id, f"Error al comprimir: {exc}")


# ---------- comprimir / optimizar tamaño de PDFs ----------


@app.route("/api/compress", methods=["POST"])
@login_required
def api_compress():
    data = request.get_json(force=True) or {}
    ids = data.get("ids", [])
    level = (data.get("level") or "standard").lower()

    if not ids:
        return jsonify({"error": "Selecciona al menos un PDF."}), 400
    if level not in ("standard", "high"):
        return jsonify({"error": "Nivel de optimización no soportado."}), 400

    stem = _sanitize_stem(data.get("filename"))  # puede quedar vacío: el default depende de si es 1 o varios PDFs

    service = get_drive_service(session)
    creds_dict = session["credentials"]

    job_id = _start_job(_run_compress_job, creds_dict, ids, level, stem)
    return jsonify({"job_id": job_id}), 202


def _run_compress_job(job_id, creds_dict, ids, level, filename_stem):
    workdir = tempfile.mkdtemp(prefix="compress_")
    jobs.update_job(job_id, workdir=workdir)
    try:
        service = build_drive_service_from_dict(creds_dict)
        jobs.update_job(job_id, progress=3, stage="Buscando PDFs en Drive…")
        entries = resolve_pdf_entries(service, ids)
        if not entries:
            jobs.fail_job(job_id, "No se encontraron PDFs en la selección.")
            return

        def on_download(done, total):
            pct = 5 + int((done / total) * 40)
            plural = "s" if total != 1 else ""
            jobs.update_job(job_id, progress=pct, stage=f"Descargando {done} de {total} PDF{plural}…")

        pdf_paths = download_pdf_entries(service, entries, workdir, progress_cb=on_download)
        original_size = sum(os.path.getsize(p) for p in pdf_paths)

        optimized_dir = os.path.join(workdir, "optimizados")
        os.makedirs(optimized_dir, exist_ok=True)
        optimized_paths = []
        total = len(pdf_paths)
        for i, path in enumerate(pdf_paths, start=1):
            out_path = os.path.join(optimized_dir, os.path.basename(path))
            try:
                optimize_pdf(path, out_path, level=level)
            except Exception:
                shutil.copy2(path, out_path)  # si falla, se conserva el original tal cual
            optimized_paths.append(out_path)
            pct = 47 + int((i / total) * 40)
            jobs.update_job(job_id, progress=pct, stage=f"Optimizando {i} de {total}…")

        compressed_size = sum(os.path.getsize(p) for p in optimized_paths)
        extra = {"original_size": original_size, "compressed_size": compressed_size}

        if len(optimized_paths) == 1:
            original_stem = os.path.splitext(os.path.basename(pdf_paths[0]))[0]
            stem = filename_stem or f"{_sanitize_stem(original_stem) or 'documento'}_optimizado"
            filename = stem + ".pdf"
            output_path = os.path.join(workdir, filename)
            shutil.move(optimized_paths[0], output_path)
            jobs.finish_job(job_id, output_path, filename, extra=extra)
        else:
            stem = filename_stem or f"comprimidos_{_timestamp()}"
            files_info = [{"local_path": p, "arcname": os.path.basename(p)} for p in optimized_paths]
            jobs.update_job(job_id, progress=92, stage="Empaquetando en ZIP…")
            archive_path, out_name = create_archive(workdir, files_info, stem, "zip")
            jobs.finish_job(job_id, archive_path, out_name, extra=extra)
    except Exception as exc:
        jobs.fail_job(job_id, f"Error al optimizar: {exc}")


# ---------- extraer páginas de un PDF ----------


@app.route("/api/extract", methods=["POST"])
@login_required
def api_extract():
    data = request.get_json(force=True) or {}
    file_id = (data.get("id") or "").strip()
    pages = (data.get("pages") or "").strip()

    if not file_id:
        return jsonify({"error": "Selecciona un PDF."}), 400
    if not pages:
        return jsonify({"error": "Indica qué páginas extraer (ej: 1-3,5)."}), 400

    stem = _sanitize_stem(data.get("filename"))

    service = get_drive_service(session)
    creds_dict = session["credentials"]

    job_id = _start_job(_run_extract_job, creds_dict, file_id, pages, stem)
    return jsonify({"job_id": job_id}), 202


def _run_extract_job(job_id, creds_dict, file_id, page_spec, filename_stem):
    workdir = tempfile.mkdtemp(prefix="extract_")
    jobs.update_job(job_id, workdir=workdir)
    try:
        service = build_drive_service_from_dict(creds_dict)
        jobs.update_job(job_id, progress=10, stage="Descargando PDF…")
        meta = get_metadata(service, file_id)
        if meta.get("mimeType") != PDF_MIME:
            jobs.fail_job(job_id, "El elemento seleccionado no es un PDF.")
            return

        local_path = download_single_file(service, file_id, meta["name"], workdir)

        jobs.update_job(job_id, progress=55, stage="Extrayendo páginas…")
        stem = filename_stem or (_sanitize_stem(meta["name"]) or "documento") + "_extraido"
        filename = stem + ".pdf"
        output_path = os.path.join(workdir, filename)

        try:
            count = extract_pages(local_path, page_spec, output_path)
        except ValueError as exc:
            jobs.fail_job(job_id, str(exc))
            return

        plural = "s" if count != 1 else ""
        jobs.finish_job(job_id, output_path, filename, stage=f"Listo ({count} página{plural}).")
    except Exception as exc:
        jobs.fail_job(job_id, f"Error al extraer páginas: {exc}")


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
