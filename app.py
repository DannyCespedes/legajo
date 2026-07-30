import io
import os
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

from archive_tools import create_archive, rar_available
from auth import build_flow
from drive_service import (
    download_file_bytes,
    expand_selection_to_all_files,
    expand_selection_to_pdf_files,
    fetch_tree,
    get_drive_service,
)
from pdf_tools import merge_pdfs, render_first_page_png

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


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if "credentials" not in session:
            return jsonify({"error": "not_authenticated"}), 401
        return view(*args, **kwargs)

    return wrapped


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


@app.route("/api/merge", methods=["POST"])
@login_required
def api_merge():
    data = request.get_json(force=True) or {}
    ids = data.get("ids", [])
    if not ids:
        return jsonify({"error": "Selecciona al menos un PDF."}), 400

    filename = (data.get("filename") or "").strip()
    if not filename:
        filename = f"documento_unido_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    if not filename.lower().endswith(".pdf"):
        filename += ".pdf"

    service = get_drive_service(session)
    workdir = tempfile.mkdtemp(prefix="merge_")
    try:
        pdf_paths = expand_selection_to_pdf_files(service, ids, workdir)
    except Exception as exc:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error": f"Error al leer Google Drive: {exc}"}), 502

    if not pdf_paths:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error": "No se encontraron PDFs en la selección."}), 400

    output_path = os.path.join(workdir, filename)
    merge_pdfs(pdf_paths, output_path)

    @after_this_request
    def cleanup(response):
        shutil.rmtree(workdir, ignore_errors=True)
        return response

    return send_file(output_path, as_attachment=True, download_name=filename)


@app.route("/api/archive", methods=["POST"])
@login_required
def api_archive():
    data = request.get_json(force=True) or {}
    ids = data.get("ids", [])
    fmt = (data.get("format") or "zip").lower()
    filename = (data.get("filename") or "").strip()

    if not ids:
        return jsonify({"error": "Selecciona al menos un archivo o carpeta."}), 400
    if fmt not in ("zip", "tar", "rar"):
        return jsonify({"error": "Formato no soportado."}), 400
    if not filename:
        filename = f"certificados_{datetime.now().strftime('%Y%m%d_%H%M%S')}"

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

    service = get_drive_service(session)
    workdir = tempfile.mkdtemp(prefix="archive_")
    try:
        files_info = expand_selection_to_all_files(service, ids, workdir)
    except Exception as exc:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error": f"Error al leer Google Drive: {exc}"}), 502

    if not files_info:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error": "No se encontraron archivos en la selección."}), 400

    try:
        archive_path, out_name = create_archive(workdir, files_info, filename, fmt)
    except RuntimeError as exc:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error": "rar_unavailable", "message": str(exc)}), 501

    @after_this_request
    def cleanup(response):
        shutil.rmtree(workdir, ignore_errors=True)
        return response

    return send_file(archive_path, as_attachment=True, download_name=out_name)


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
