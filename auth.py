"""Manejo del flujo OAuth2 de Google (login, tokens de sesión)."""
import os
os.environ.setdefault("OAUTHLIB_RELAX_TOKEN_SCOPE", "1")
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow


def _client_config():
    """Arma la config del cliente OAuth a partir de variables de entorno,
    en vez de requerir subir el archivo client_secret.json al repo."""
    return {
        "web": {
            "client_id": os.environ["GOOGLE_CLIENT_ID"],
            "client_secret": os.environ["GOOGLE_CLIENT_SECRET"],
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [os.environ["GOOGLE_REDIRECT_URI"]],
        }
    }


def build_flow(scopes, state=None):
    flow = Flow.from_client_config(
        _client_config(),
        scopes=scopes,
        state=state,
    )
    flow.redirect_uri = os.environ["GOOGLE_REDIRECT_URI"]
    return flow


def credentials_to_dict(credentials):
    return {
        "token": credentials.token,
        "refresh_token": credentials.refresh_token,
        "token_uri": credentials.token_uri,
        "client_id": credentials.client_id,
        "client_secret": credentials.client_secret,
        "scopes": credentials.scopes,
    }


def credentials_from_dict(data):
    return Credentials(
        token=data.get("token"),
        refresh_token=data.get("refresh_token"),
        token_uri=data.get("token_uri"),
        client_id=data.get("client_id"),
        client_secret=data.get("client_secret"),
        scopes=data.get("scopes"),
    )
