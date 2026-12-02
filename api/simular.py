"""Función serverless de Vercel: POST /api/simular.

Envuelve `app.carcasa.api_simular`, que ya ejecuta `app.servicio.simular(...)` y
devuelve el contrato serializado por `app.contrato.serializar_contrato` — la misma
forma que el frontend consume desde `window.pywebview.api` en la carcasa nativa
(`web/src/api.ts`).

En producción no hay pywebview ni hilo de progreso: cada petición es un cálculo
de una sola condición de mar (~0,3 s), sin barridos ni matriz. Las rutas
`/api/comparar` y `/api/matriz` no existen en esta rama (escenario único).
"""

from __future__ import annotations

import json
import os
import sys
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler
from pathlib import Path

# La función se empaqueta en la raíz del despliegue (/var/task). Anclamos el
# import y el cwd ahí para que `import app.*` y las lecturas relativas
# (`datos/sitios/*.json`, `datos/zni/*.csv`) resuelvan igual que en local.
RAIZ = Path(__file__).resolve().parent.parent
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))
try:
    os.chdir(RAIZ)
except OSError:
    pass

from app.carcasa import api_simular  # noqa: E402
from app.contrato import texto_json_lista  # noqa: E402

# El cálculo es determinista: los mismos parámetros dan el mismo contrato. Una
# instancia caliente de la función guarda los últimos cuerpos ya codificados y
# los devuelve sin volver a integrar ni serializar (mover un mando y volver,
# o varios alumnos con el mismo sitio de arranque).
_CACHE: OrderedDict[str, bytes] = OrderedDict()
_CACHE_MAX = 256


def _clave(params: dict) -> str:
    return json.dumps(params, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


_LISTA_LARGA = 64


def _a_json(payload: object) -> bytes:
    # `allow_nan=False`: NaN/Infinity no son JSON válido y JSON.parse los rechaza.
    # Si el contrato trae alguno es un fallo del cálculo, no algo que ocultar.
    #
    # Las series van dos veces en el contrato (`series` y `resultado.series`
    # son la misma lista): cada lista larga se codifica una vez y se inserta en
    # su sitio. El texto es idéntico al de `json.dumps` del contrato entero.
    trozos: dict[str, str] = {}

    def sustituir(valor: object) -> object:
        if isinstance(valor, dict):
            return {k: sustituir(v) for k, v in valor.items()}
        if isinstance(valor, list) and len(valor) >= _LISTA_LARGA:
            marca = f"\u0000serie{id(valor)}\u0000"
            if marca not in trozos:
                # Casi siempre ya la codificó `app.contrato` al medir el payload.
                texto, finito = texto_json_lista(valor)
                if not finito:
                    raise ValueError("Out of range float values are not JSON compliant")
                trozos[marca] = texto
            return marca
        return valor

    texto = json.dumps(sustituir(payload), ensure_ascii=False, allow_nan=False)
    for marca, serie in trozos.items():
        texto = texto.replace(json.dumps(marca, ensure_ascii=False), serie)
    return texto.encode("utf-8")


class handler(BaseHTTPRequestHandler):
    def _responder(self, codigo: int, payload: object) -> None:
        self._enviar(codigo, _a_json(payload))

    def _enviar(self, codigo: int, cuerpo: bytes, cache: str = "MISS") -> None:
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Cache", cache)
        self.end_headers()
        self.wfile.write(cuerpo)

    def do_GET(self) -> None:  # noqa: N802
        self._responder(200, {"ok": True, "servicio": "simular", "metodo": "POST"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            n = int(self.headers.get("Content-Length") or 0)
            crudo = self.rfile.read(n) if n > 0 else b"{}"
            params = json.loads(crudo or b"{}")
        except (ValueError, json.JSONDecodeError):
            self._responder(400, {"error": "cuerpo JSON inválido"})
            return

        params = params if isinstance(params, dict) else {}
        clave = _clave(params)
        cuerpo = _CACHE.get(clave)
        if cuerpo is not None:
            _CACHE.move_to_end(clave)
            self._enviar(200, cuerpo, cache="HIT")
            return

        try:
            contrato = api_simular(params)
        except Exception as exc:  # noqa: BLE001
            self._responder(500, {"error": f"fallo al calcular: {exc}"})
            return

        try:
            cuerpo = _a_json(contrato)
        except ValueError as exc:  # allow_nan=False
            self._responder(500, {"error": f"contrato con valores no finitos: {exc}"})
            return
        if not contrato.get("error") and not contrato.get("cancelado"):
            _CACHE[clave] = cuerpo
            if len(_CACHE) > _CACHE_MAX:
                _CACHE.popitem(last=False)
        self._enviar(200, cuerpo)
