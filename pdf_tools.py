"""Unión de varios PDFs en un solo archivo, y generación de miniaturas."""
from pypdf import PdfReader, PdfWriter


def merge_pdfs(pdf_paths, output_path):
    """Une los PDFs en pdf_paths (en ese orden) y escribe el resultado en
    output_path. Devuelve la lista de rutas que no se pudieron leer
    (por ejemplo, PDFs protegidos con contraseña que no es vacía)."""
    writer = PdfWriter()
    errors = []
    for path in pdf_paths:
        try:
            reader = PdfReader(path)
            if reader.is_encrypted:
                try:
                    reader.decrypt("")
                except Exception:
                    errors.append(path)
                    continue
            for page in reader.pages:
                writer.add_page(page)
        except Exception:
            errors.append(path)

    with open(output_path, "wb") as fh:
        writer.write(fh)

    return errors


def render_first_page_png(pdf_bytes, max_width=260):
    """Renderiza la primera página de un PDF (bytes en memoria) como una
    imagen PNG escalada a max_width de ancho. Devuelve None si el PDF no
    se pudo abrir/renderizar (dañado, protegido, sin páginas, etc.)."""
    try:
        import fitz  # PyMuPDF
    except ImportError:
        return None

    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        try:
            if doc.page_count == 0:
                return None
            page = doc.load_page(0)
            zoom = max_width / page.rect.width if page.rect.width else 1
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom))
            return pix.tobytes("png")
        finally:
            doc.close()
    except Exception:
        return None
