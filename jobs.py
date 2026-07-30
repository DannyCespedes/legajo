"""Sistema simple de trabajos en segundo plano con progreso.

Las operaciones largas (unir, comprimir/archivar, optimizar, extraer
páginas) descargan archivos de Google Drive y los procesan, lo cual puede
tardar varios segundos. En vez de bloquear la petición HTTP y mostrar un
spinner falso, cada operación se lanza en un hilo en segundo plano que va
actualizando su progreso en este diccionario en memoria; el navegador
consulta ese progreso cada cierto tiempo (polling) y muestra una barra real.

Pensado para un solo proceso (ver limitaciones del README): si se corre con
varios workers de gunicorn, cada uno tendría su propio diccionario en
memoria y el polling fallaría con 404 si cae en otro worker.
"""
import shutil
import threading
import time
import uuid

_JOBS = {}
_LOCK = threading.Lock()
_MAX_AGE_SECONDS = 60 * 60  # los trabajos (y sus carpetas temporales) se purgan tras 1 hora


def create_job():
    job_id = uuid.uuid4().hex
    with _LOCK:
        _JOBS[job_id] = {
            "status": "running",  # running | done | error
            "progress": 0,  # 0-100
            "stage": "Iniciando…",
            "result_path": None,
            "download_name": None,
            "workdir": None,
            "error": None,
            "extra": {},
            "created": time.time(),
        }
    _purge_old_jobs()
    return job_id


def update_job(job_id, **fields):
    with _LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(fields)


def get_job(job_id):
    with _LOCK:
        job = _JOBS.get(job_id)
        return dict(job) if job else None


def finish_job(job_id, result_path, download_name, stage="Listo.", extra=None):
    update_job(
        job_id,
        status="done",
        progress=100,
        stage=stage,
        result_path=result_path,
        download_name=download_name,
        extra=extra or {},
    )


def fail_job(job_id, message):
    update_job(job_id, status="error", error=message)


def delete_job(job_id):
    with _LOCK:
        _JOBS.pop(job_id, None)


def cleanup_job_workdir(job_id):
    """Borra la carpeta temporal asociada al job, si existe."""
    job = get_job(job_id)
    if job and job.get("workdir"):
        shutil.rmtree(job["workdir"], ignore_errors=True)


def _purge_old_jobs():
    now = time.time()
    stale = []
    with _LOCK:
        for job_id, job in _JOBS.items():
            if now - job["created"] > _MAX_AGE_SECONDS:
                stale.append(job_id)
    for job_id in stale:
        cleanup_job_workdir(job_id)
        delete_job(job_id)


def run_in_background(target, *args, **kwargs):
    thread = threading.Thread(target=target, args=args, kwargs=kwargs, daemon=True)
    thread.start()
    return thread
