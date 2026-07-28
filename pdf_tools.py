"""Unión de varios PDFs en un solo archivo."""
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
