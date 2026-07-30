# Legajo — gestor de certificados en Google Drive

Aplicación web en Python (Flask) para:
- Ver los PDFs de tu Google Drive organizados por carpetas, en **vista de lista o de cuadrícula con miniaturas** de la primera página.
- Abrir una **vista previa rápida** de cualquier PDF sin descargarlo, en una ventana emergente.
- **Seleccionar todo** de un solo clic (todos los PDFs de la carpeta actual, o de "Todos los PDFs").
- Seleccionar varios PDFs (de una o varias carpetas) y **unirlos en un solo PDF**.
- Seleccionar PDFs o carpetas completas y **descargarlos comprimidos** sin unir, en **ZIP**, **TAR.GZ** o **RAR** (best-effort, ver nota abajo).
- Elegir el nombre del archivo final o dejar que se genere uno automático con fecha y hora.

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
cual es justo lo que necesita el flujo de login de Google (callback OAuth).

1. Sube este proyecto a un repositorio de GitHub.
2. En [Render](https://render.com), **New > Web Service**, conecta el repo.
   Render detectará `render.yaml` automáticamente (Blueprint).
3. Cuando te lo pida, completa las variables de entorno `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET` y `GOOGLE_REDIRECT_URI` (esta última con tu URL
   real de Render, ej. `https://legajo-pdf-manager.onrender.com/oauth2callback`).
4. Vuelve a Google Cloud Console y agrega esa misma URL a "Authorized redirect URIs".
5. Deploy. Render instalará `requirements.txt` y arrancará con `gunicorn app:app`.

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
| `app.py`             | Rutas Flask: login, callback OAuth, `/api/tree`, `/api/merge`, `/api/archive`, `/api/preview/<id>`, `/api/thumbnail/<id>` |
| `auth.py`            | Construye el flujo OAuth2 y serializa/deserializa credenciales   |
| `drive_service.py`   | Llamadas a la API de Google Drive: listar árbol, descargar bytes |
| `pdf_tools.py`       | Une PDFs con `pypdf` y genera miniaturas (primera página) con `PyMuPDF` |
| `archive_tools.py`   | Genera ZIP/TAR.GZ (estándar) o RAR (si el binario existe)        |
| `templates/`         | HTML de login y de la app principal                              |
| `static/`            | CSS y JS: árbol de carpetas, vista lista/cuadrícula, vista previa, selección y descargas |

Las miniaturas se generan la primera vez que se piden y se guardan en caché
en disco (carpeta temporal del servidor), así que la próxima vez que abras
la vista de cuadrícula cargan al instante sin volver a descargar el PDF.

El acceso solicitado es de **solo lectura** (`drive.readonly`): la app puede
listar y descargar tus archivos, nunca modificarlos ni borrarlos.

Las credenciales de cada usuario se guardan únicamente en su sesión de
servidor (Flask-Session, backend de sistema de archivos), no en una base de
datos ni se comparten entre usuarios.

## 6. Limitaciones conocidas

- Pensada para **un solo usuario a la vez** por instancia (uso personal). Para
  múltiples usuarios simultáneos con más tráfico, cambia `SESSION_TYPE` a un
  backend como Redis.
- Los PDFs protegidos con contraseña no vacía se omiten al unir (se avisa
  cuál se saltó).
- Al descargar una carpeta completa se incluyen **todos los archivos que
  contenga** (no solo PDFs), preservando la estructura de subcarpetas dentro
  del comprimido.
