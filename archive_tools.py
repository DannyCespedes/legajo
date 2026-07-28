"""Compresión de archivos/carpetas seleccionadas en ZIP, TAR.GZ o RAR.

ZIP y TAR.GZ se generan con la librería estándar de Python (siempre
disponibles). RAR es un formato propietario: solo se genera si el binario
`rar` está instalado en el servidor; si no, quien llame a create_archive
debe manejar el RuntimeError y ofrecer ZIP/TAR.GZ en su lugar.
"""
import os
import shutil
import subprocess
import tarfile
import zipfile

EXTENSIONS = {"zip": ".zip", "tar": ".tar.gz", "rar": ".rar"}


def rar_available():
    return shutil.which("rar") is not None


def create_archive(workdir, files_info, filename, fmt):
    """files_info: lista de {'local_path': ruta_en_disco, 'arcname': ruta_dentro_del_comprimido}"""
    if fmt not in EXTENSIONS:
        raise ValueError(f"Formato no soportado: {fmt}")

    ext = EXTENSIONS[fmt]
    if not filename.lower().endswith(ext):
        filename = filename + ext

    out_path = os.path.join(workdir, "__output__" + ext)

    if fmt == "zip":
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for info in files_info:
                zf.write(info["local_path"], arcname=info["arcname"])

    elif fmt == "tar":
        with tarfile.open(out_path, "w:gz") as tf:
            for info in files_info:
                tf.add(info["local_path"], arcname=info["arcname"])

    elif fmt == "rar":
        if not rar_available():
            raise RuntimeError(
                "El servidor no tiene instalado el binario 'rar' "
                "(herramienta propietaria de RARLAB). Usa ZIP o TAR.GZ, "
                "o instala 'rar' en el servidor (ver README)."
            )
        # rar necesita archivos reales en disco con el nombre relativo
        # correcto, así que los preparamos en un árbol temporal.
        stage_dir = os.path.join(workdir, "__rar_stage__")
        os.makedirs(stage_dir, exist_ok=True)
        for info in files_info:
            dest = os.path.join(stage_dir, info["arcname"])
            os.makedirs(os.path.dirname(dest) or stage_dir, exist_ok=True)
            shutil.copy2(info["local_path"], dest)
        subprocess.run(
            ["rar", "a", "-ep1", "-r", out_path, "."],
            cwd=stage_dir,
            check=True,
            capture_output=True,
        )

    return out_path, filename
