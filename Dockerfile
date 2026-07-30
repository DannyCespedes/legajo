# Dockerfile OPCIONAL: solo lo necesitas si quieres que la app pueda generar
# archivos .rar además de .zip/.tar.gz. Sin este Dockerfile (usando el
# despliegue nativo de Render/Railway con render.yaml/Procfile) la app
# funciona igual, simplemente sin la opción RAR.
#
# 'rar' es una herramienta propietaria de RARLAB (shareware). Instalarla
# aquí es un intento "best effort": revisa la licencia de RARLAB antes de
# usar esto en un despliegue que no sea personal.
FROM python:3.12-slim

RUN apt-get update && \
    (sed -i 's/main$/main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true) && \
    apt-get update && \
    (apt-get install -y --no-install-recommends rar unrar || \
     echo "Aviso: no se pudo instalar 'rar' en esta imagen base; ZIP y TAR.GZ seguirán funcionando.") && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .

ENV PORT=10000
EXPOSE 10000
CMD ["gunicorn", "--workers", "1", "-b", "0.0.0.0:10000", "app:app"]
