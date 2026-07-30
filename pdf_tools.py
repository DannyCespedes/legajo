"""Unión de varios PDFs, extracción de páginas, optimización/compresión de
tamaño, y generación de miniaturas."""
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


def get_page_count(pdf_path):
    """Número de páginas de un PDF en disco. Devuelve 0 si no se puede leer
    (protegido con contraseña no vacía, dañado, etc.)."""
    try:
        reader = PdfReader(pdf_path)
        if reader.is_encrypted:
            reader.decrypt("")
        return len(reader.pages)
    except Exception:
        return 0


def parse_page_ranges(spec, total_pages):
    """Convierte una cadena como '1-3,5,8-9' en una lista de índices de
    página 0-based, en el orden pedido y sin duplicados. Lanza ValueError
    con un mensaje entendible si el formato o el rango no son válidos."""
    spec = (spec or "").strip()
    if not spec:
        raise ValueError("Especifica al menos una página (ej: 1-3,5).")

    indices = []
    seen = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            bounds = part.split("-")
            if len(bounds) != 2 or not bounds[0].strip().isdigit() or not bounds[1].strip().isdigit():
                raise ValueError(f"Rango de página inválido: '{part}'.")
            a, b = int(bounds[0].strip()), int(bounds[1].strip())
            if a > b:
                a, b = b, a
            page_range = range(a, b + 1)
        else:
            if not part.isdigit():
                raise ValueError(f"Número de página inválido: '{part}'.")
            page_range = [int(part)]

        for n in page_range:
            if n < 1 or n > total_pages:
                raise ValueError(f"La página {n} está fuera de rango (el PDF tiene {total_pages}).")
            if n not in seen:
                seen.add(n)
                indices.append(n - 1)

    if not indices:
        raise ValueError("No se especificaron páginas válidas.")
    return indices


def extract_pages(input_path, page_spec, output_path):
    """Extrae las páginas indicadas en page_spec (ej: '1-3,5,8-9') de
    input_path y escribe un nuevo PDF en output_path. Devuelve la cantidad
    de páginas extraídas."""
    reader = PdfReader(input_path)
    if reader.is_encrypted:
        reader.decrypt("")
    total_pages = len(reader.pages)
    indices = parse_page_ranges(page_spec, total_pages)

    writer = PdfWriter()
    for i in indices:
        writer.add_page(reader.pages[i])

    with open(output_path, "wb") as fh:
        writer.write(fh)

    return len(indices)


# Ajustes de las dos intensidades de optimización que se ofrecen en la UI.
_OPTIMIZE_PRESETS = {
    "standard": {"recompress_images": False, "jpg_quality": None, "max_dimension": None},
    "high": {"recompress_images": True, "jpg_quality": 55, "max_dimension": 1600},
}


def optimize_pdf(input_path, output_path, level="standard"):
    """Reduce el tamaño de un PDF.

    - 'standard': limpieza sin pérdida (quita objetos no usados, comprime
      los flujos de contenido). Siempre seguro, la reducción suele ser
      modesta.
    - 'high': además recomprime y reescala las imágenes incrustadas
      (con pérdida de calidad de imagen, no de texto/vectores). Es donde
      se nota la reducción de tamaño en PDFs con fotos o escaneos.

    Devuelve la cantidad de imágenes recomprimidas (0 en modo 'standard').
    """
    import fitz  # PyMuPDF

    preset = _OPTIMIZE_PRESETS.get(level, _OPTIMIZE_PRESETS["standard"])
    doc = fitz.open(input_path)
    images_recompressed = 0
    try:
        if doc.needs_pass:
            if not doc.authenticate(""):
                raise ValueError("El PDF está protegido con contraseña y no se pudo abrir.")

        if preset["recompress_images"]:
            quality = preset["jpg_quality"]
            max_dim = preset["max_dimension"]
            for page in doc:
                for img in page.get_images(full=True):
                    xref = img[0]
                    try:
                        pix = fitz.Pixmap(doc, xref)
                        if pix.n - pix.alpha >= 4:  # CMYK u otros espacios -> RGB
                            pix = fitz.Pixmap(fitz.csRGB, pix)
                        if pix.alpha:
                            pix = fitz.Pixmap(pix, 0)  # quitar canal alfa para poder guardar como JPG
                        if max(pix.width, pix.height) > max_dim:
                            scale = max_dim / max(pix.width, pix.height)
                            pix = fitz.Pixmap(pix, int(pix.width * scale), int(pix.height * scale))
                        img_bytes = pix.tobytes("jpg", jpg_quality=quality)
                        page.replace_image(xref, stream=img_bytes)
                        images_recompressed += 1
                    except Exception:
                        # Si una imagen puntual no se puede recomprimir (formato
                        # raro, imagen de máscara, etc.), se deja como estaba.
                        continue

        doc.save(output_path, garbage=4, deflate=True, clean=True)
    finally:
        doc.close()

    return images_recompressed
