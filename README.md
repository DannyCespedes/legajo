# Legajo — gestor de certificados en Google Drive

Aplicación web en Python (Flask) para:

- Ver los PDFs de tu Google Drive organizados por carpetas, en **vista de
  lista o de cuadrícula con miniaturas** de la primera página.
- **Buscar** por nombre en todo tu Drive (sin acentos: "cafe" encuentra "café").
- **Ordenar** las listas por nombre, fecha de modificación o tamaño.
- Abrir una **vista previa rápida** de cualquier PDF sin descargarlo.
- **Seleccionar todo** de un solo clic (todos los PDFs de la carpeta actual,
  de "Todos los PDFs", o de los resultados de una búsqueda).
- Seleccionar varios PDFs (de una o varias carpetas), **reordenarlos** (con
  flechas ▲▼ o arrastrando) y **unirlos en un solo PDF** en ese orden.
- **Extraer páginas** específicas de un PDF (ej. `1-3,5,8-9`) y descargarlas
  como un nuevo archivo.
- **Comprimir/optimizar** el tamaño de uno o varios PDFs, con dos niveles
  (estándar, sin pérdida; o alto, recomprimiendo imágenes).
- Seleccionar PDFs o carpetas completas y **descargarlos comprimidos** sin
  unir, en **ZIP**, **TAR.GZ** o **RAR** (best-effort, ver nota abajo).
- Elegir el nombre del archivo final o dejar que se genere uno automático.
- Ver una **barra de progreso real** (no un spinner falso) mientras el
  servidor descarga y procesa los archivos.
- Consultar un **historial** local de tus últimas operaciones.
- Usar **atajos de teclado** para las acciones más comunes.

## 1. Crear las credenciales de Google Cloud

1. Ve a [Google Cloud Console](https://console.cloud.google.com/) y crea un proyecto (o usa uno existente).
2. En **APIs & Services > Library**, busca **Google Drive API** y actívala.
3. En **APIs & Services > OAuth consent screen**:
   - Tipo de usuario: **External** (o Internal si usas Google Workspace).
   - Completa nombre de la app, correo de soporte, etc.
   - En "Scopes" agrega `.../auth/drive.readonly`.
   - Agrega tu propio correo como **Test user** (mientras la app no esté verificada por Google, solo los correos de prueba pueden usarla).
4. En **APIs & Services > Credentials > Create Credentials > OAuth client ID**:
   - Application type: **Web application**.
   - Authorized redirect URIs: agrega la URL de callback, por ejemplo:
     - Local: `http://localhost:5000/oauth2callback`
     - Producción: `https://tu-app.onrender.com/oauth2callback`
5. Copia el **Client ID** y **Client secret** generados.

## 2. Configurar variables de entorno

Copia `.env.example` a `.env` y completa los valores:

```bash
cp .env.example .env
```

```
SECRET_KEY=una-clave-aleatoria-larga
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:5000/oauth2callback
```

## 3. Ejecutar en local

```bash
python3 -m venv .venv
source .venv/bin/activate        # En Windows: .venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Abre `http://localhost:5000` y conecta tu cuenta de Google.

## 4. Desplegar en Render (recomendado, capa gratuita)

Render es la opción recomendada porque, a diferencia de plataformas *serverless*
(Vercel, Netlify), mantiene un proceso Python corriendo de forma continua, lo
cual es justo lo que necesita el flujo de login de Google (callback OAuth) y,
ahora, los trabajos en segundo plano que alimentan la barra de progreso (ver
sección 6).

1. Sube este proyecto a un repositorio de GitHub.
2. En [Render](https://render.com), **New > Web Service**, conecta el repo.
   Render detectará `render.yaml` automáticamente (Blueprint).
3. Cuando te lo pida, completa las variables de entorno `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET` y `GOOGLE_REDIRECT_URI` (esta última con tu URL
   real de Render, ej. `https://legajo-pdf-manager.onrender.com/oauth2callback`).
4. Vuelve a Google Cloud Console y agrega esa misma URL a "Authorized redirect URIs".
5. Deploy. Render instalará `requirements.txt` y arrancará con `gunicorn app:app`.

**Importante:** arranca gunicorn con un solo worker (`--workers 1`), como ya
viene configurado en `Procfile`/`render.yaml`. El progreso de los trabajos en
segundo plano vive en memoria (ver sección 6); con más de un worker, el
navegador podría consultar el progreso en un proceso distinto al que lo
generó y recibir un 404.

**Alternativas**: Railway y Heroku funcionan igual usando el `Procfile` incluido.

### Con soporte para RAR

Por defecto Render usa su entorno nativo de Python (sin `rar`). Si quieres
que la app también pueda generar `.rar`, cambia el tipo de servicio a
**Docker** en Render (usará el `Dockerfile` incluido, que intenta instalar
el binario `rar`). Ten en cuenta:

- `rar` es una herramienta **propietaria** de RARLAB (shareware), no una
  librería de Python. La instalación es "best effort": puede no estar
  disponible según la imagen base o la región.
- Si no está disponible, la app simplemente deshabilita la opción RAR en el
  menú y te avisa; ZIP y TAR.GZ siempre funcionan porque usan solo la
  librería estándar de Python.

## 5. Cómo funciona (resumen técnico)

| Archivo              | Rol                                                              |
|-----------------------|-------------------------------------------------------------------|
| `app.py`             | Rutas Flask: login, callback OAuth, `/api/tree`, `/api/preview/<id>`, `/api/thumbnail/<id>`, y los endpoints de trabajos (`/api/merge`, `/api/archive`, `/api/compress`, `/api/extract`, `/api/jobs/<id>`, `/api/jobs/<id>/download`) |
| `jobs.py`            | Registro en memoria de trabajos en segundo plano (estado, progreso, resultado) |
| `auth.py`            | Construye el flujo OAuth2 y serializa/deserializa credenciales   |
| `drive_service.py`   | Llamadas a la API de Google Drive: listar árbol, resolver y descargar archivos (con progreso) |
| `pdf_tools.py`       | Unir PDFs, extraer páginas, optimizar/comprimir tamaño (`pypdf` + `PyMuPDF`), miniaturas |
| `archive_tools.py`   | Genera ZIP/TAR.GZ (estándar) o RAR (si el binario existe), con progreso |
| `templates/`         | HTML de login y de la app principal                              |
| `static/`            | CSS y JS: árbol de carpetas, buscador, orden, vista lista/cuadrícula, vista previa, selección reordenable, historial, atajos y descargas |

Las miniaturas se generan la primera vez que se piden y se guardan en caché
en disco (carpeta temporal del servidor), así que la próxima vez que abras
la vista de cuadrícula cargan al instante sin volver a descargar el PDF.

El acceso solicitado es de **solo lectura** (`drive.readonly`): la app puede
listar y descargar tus archivos, nunca modificarlos ni borrarlos.

Las credenciales de cada usuario se guardan únicamente en su sesión de
servidor (Flask-Session, backend de sistema de archivos), no en una base de
datos ni se comparten entre usuarios.

### Trabajos en segundo plano y progreso real

Unir, comprimir, optimizar y extraer páginas pueden tardar (hay que descargar
los archivos de Drive y procesarlos), así que cada una de esas acciones:

1. Responde de inmediato con un `job_id` (`202 Accepted`).
2. Corre en un hilo en segundo plano que va actualizando su progreso real
   (qué está haciendo, qué porcentaje lleva) en `jobs.py`.
3. El navegador consulta `GET /api/jobs/<id>` cada ~600ms y actualiza la
   barra de progreso con esos datos, hasta que el estado es `done` (y
   descarga el resultado desde `GET /api/jobs/<id>/download`) o `error`.

Los trabajos y sus carpetas temporales se limpian automáticamente al
descargarse, y cualquier trabajo abandonado se purga pasada una hora.

### Extraer páginas

Desde la vista previa de cualquier PDF (icono 👁, en lista o en cuadrícula)
podés indicar qué páginas extraer con una lista tipo `1-3,5,8-9` (rangos y
páginas sueltas, separados por comas) y descargarlas como un PDF nuevo.

### Comprimir / optimizar tamaño

Se aplica sobre la selección actual (uno o varios PDFs, o carpetas enteras).
Hay dos niveles:

- **Estándar**: limpieza sin pérdida (quita objetos no usados del PDF,
  comprime los flujos de contenido). Siempre seguro; la reducción suele ser
  modesta.
- **Alta**: además recomprime y reescala las imágenes incrustadas (con
  pérdida de calidad de imagen, nunca de texto ni vectores). Es donde se
  nota la reducción en PDFs escaneados o con fotos.

Si seleccionás un solo PDF, se descarga el PDF optimizado directamente; si
son varios, se empaquetan en un ZIP. El resultado muestra cuánto se redujo
el tamaño total.

### Historial

Un botón "🕘 Historial" en la barra superior muestra tus últimas 50
operaciones (unir, comprimir, optimizar, extraer), con nombre de archivo y
fecha. Se guarda **solo en tu navegador** (`localStorage`), no en el
servidor, así que es distinto por dispositivo/navegador y se pierde si
limpiás los datos del sitio. Es informativo: no vuelve a descargar el
archivo (los resultados no se conservan en el servidor una vez descargados).

### Atajos de teclado

| Atajo | Acción |
|-------|--------|
| `/` | Enfocar el buscador |
| `Ctrl/⌘ + A` | Seleccionar / deseleccionar todo lo visible |
| `Ctrl/⌘ + Enter` | Unir los PDFs seleccionados |
| `V` | Alternar vista lista / cuadrícula |
| `H` | Abrir el historial |
| `Esc` | Cerrar la ventana emergente abierta, o limpiar la búsqueda |
| `?` | Mostrar esta ayuda dentro de la app |

## 6. Limitaciones conocidas

- Pensada para **un solo usuario a la vez** por instancia (uso personal). Para
  múltiples usuarios simultáneos con más tráfico, cambia `SESSION_TYPE` a un
  backend como Redis.
- El progreso de los trabajos en segundo plano se guarda **en memoria del
  proceso** (no en una base de datos): correr la app con más de un worker de
  gunicorn (o reiniciar el proceso a mitad de un trabajo) puede hacer que el
  navegador reciba un 404 al consultar el progreso. Por eso se recomienda un
  solo worker (ver sección 4).
- Los PDFs protegidos con contraseña no vacía se omiten al unir (se avisa
  cuál se saltó) y no se pueden optimizar ni extraer.
- Al descargar una carpeta completa se incluyen **todos los archivos que
  contenga** (no solo PDFs), preservando la estructura de subcarpetas dentro
  del comprimido. Comprimir/optimizar, en cambio, solo toma los PDFs.
- El historial es local al navegador (`localStorage`): no sincroniza entre
  dispositivos ni queda registrado en el servidor.
