"""Campo continuo del recurso marino para la carta: ola, rango de marea y corriente.

La malla `recurso_global.json` es un conjunto de celdas sueltas: una cada ~150 km
de costa y una rejilla de 6 grados en mar abierto. Pintada tal cual, la carta es
una nube de puntos. Este script estima el valor en todo el mar con un modelo
espacial y deja una imagen por recurso, lista para la capa ráster de la carta.

Modelo
------
Interpolación por distancia inversa (Shepard) sobre la esfera:

    v(x) = sum_i w_i v_i / sum_i w_i,   w_i = 1 / max(d_i, 1 km)^P

con las K celdas más próximas y d_i la distancia de círculo máximo. Se eligió
frente al vecino más próximo y a una regresión de núcleo gaussiano adaptativo por
validación cruzada dejando uno fuera (la tabla queda en el JSON de salida): es
la mejor o casi la mejor en las cuatro variables, nunca inventa valores fuera
del rango medido (es una media ponderada) y en una celda medida devuelve su
propia medida. `web/src/datos/marino.ts` aplica la misma fórmula al pulsar un
punto, así que la cifra de la ficha es la del color de la carta.

Lejos de toda celda el modelo no sabe nada: a más de MAX_KM del dato más próximo
el píxel queda transparente (sin dato), igual que la ficha.

La corriente de pico depende de estrechos y fondos que la malla no resuelve: su
validación cruzada da R² ~0,25. Se pinta, pero el JSON y la ficha lo declaran.

Salida (la consume web/src/map/mapa.ts):
    datos/marino/campo_oleaje.png  kW/m, J = 0,49 Hm0² Te con Hm0 y Te interpolados
    datos/marino/campo_rango.png   m
    datos/marino/campo_pico.png    m/s
    datos/marino/campo_recurso_global.json  modelo, parámetros, validación y paradas

Las imágenes van en proyección Web Mercator (la de la carta) entre ±85,0511°, y
los colores son las paradas --rampa-0..3 de web/src/styles/tokens.css, las mismas
de la leyenda.

    python datos/marino/campo_recurso_global.py
"""

from __future__ import annotations

import json
import math
import pathlib
import re
import struct
import zlib

import numpy as np
from scipy.spatial import cKDTree

AQUI = pathlib.Path(__file__).resolve().parent
MALLA = AQUI / "recurso_global.json"
RELLENO_OLEAJE = AQUI.parent / "oleaje" / "potencial_oleaje_global.geojson"
TOKENS = AQUI.parent.parent / "web" / "src" / "styles" / "tokens.css"

R_TIERRA_KM = 6371.0
P = 2.0  # exponente de la distancia
K = 12  # celdas que entran en cada estimación
# Más lejos del dato más próximo: sin dato. La ola de mar abierto cambia a escala
# de miles de km (la ingesta ya rellena celdas a 400 km de una medida); la marea
# y la corriente cambian de una ensenada a otra.
MAX_KM = {"hm0_m": 1000.0, "te_s": 1000.0, "rango_m": 500.0, "pico_ms": 500.0}
LADO_PX = 1024  # imagen cuadrada: el mundo Web Mercator entero
LAT_MERCATOR = 85.0511287798066
OPACIDAD = 0.88

# Paradas de color de cada capa: las mismas que la leyenda de MapaView.vue.
PARADAS = {
    "oleaje": [0.0, 20.0, 45.0, 80.0],
    "rango": [0.4, 1.0, 2.0, 3.5],
    "pico": [0.0, 0.5, 1.0, 2.0],
}
COLUMNAS = {"hm0_m": 2, "te_s": 3, "rango_m": 5, "pico_ms": 6}
# La malla principal no tiene ola entre 135° E y 175° E (la fase estacional de la
# ingesta no llegó) y es escasa en el Atlántico Sur. Ahí se completa con la malla
# de 8° de datos/oleaje/ (misma fuente y mismas cuatro estaciones de 2023), solo
# donde no hay ola medida a menos de esta distancia.
RELLENO_KM = 300.0


def a_esfera(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    lo, la = np.radians(lon), np.radians(lat)
    return np.c_[np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)]


def cuerda_a_km(c: np.ndarray) -> np.ndarray:
    return 2 * R_TIERRA_KM * np.arcsin(np.clip(c / 2, 0, 1))


class Campo:
    """IDW de una variable: celdas válidas y su árbol de búsqueda."""

    def __init__(self, lon: np.ndarray, lat: np.ndarray, valor: np.ndarray):
        ok = ~np.isnan(valor)
        self.valor = valor[ok]
        self.arbol = cKDTree(a_esfera(lon[ok], lat[ok]))

    def estimar(self, xyz: np.ndarray, excluir_propio: bool = False) -> tuple[np.ndarray, np.ndarray]:
        k = K + 1 if excluir_propio else K
        cuerda, idx = self.arbol.query(xyz, k=k)
        if excluir_propio:
            cuerda, idx = cuerda[:, 1:], idx[:, 1:]
        km = cuerda_a_km(cuerda)
        w = 1.0 / np.maximum(km, 1.0) ** P
        v = (w * self.valor[idx]).sum(1) / w.sum(1)
        return v, km[:, 0]


def validar(nombre: str, campo: Campo, lon: np.ndarray, lat: np.ndarray, valor: np.ndarray) -> dict:
    """Dejando uno fuera: cada celda se estima con las demás."""
    ok = ~np.isnan(valor)
    pred, _ = campo.estimar(a_esfera(lon[ok], lat[ok]), excluir_propio=True)
    y = valor[ok]
    err = pred - y
    r2 = 1 - float((err**2).sum() / ((y - y.mean()) ** 2).sum())
    return {"variable": nombre, "celdas": int(ok.sum()), "mae": round(float(np.abs(err).mean()), 3), "r2": round(r2, 3)}


def rampa_srgb() -> list[tuple[float, float, float]]:
    """--rampa-0..3 de tokens.css (oklch) a sRGB 0-1."""
    css = TOKENS.read_text(encoding="utf-8")
    colores = []
    for i in range(4):
        m = re.search(rf"--rampa-{i}:\s*oklch\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\)", css)
        if not m:
            raise SystemExit(f"falta --rampa-{i} en {TOKENS}")
        L, C, h = (float(g) for g in m.groups())
        a, b = C * math.cos(math.radians(h)), C * math.sin(math.radians(h))
        l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
        m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
        s_ = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
        lin = (
            4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
            -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
            -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_,
        )
        gamma = [12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055 for c in lin]
        colores.append(tuple(min(1.0, max(0.0, c)) for c in gamma))
    return colores


def colorear(v: np.ndarray, paradas: list[float], colores) -> np.ndarray:
    """Valor a RGBA 8 bits con interpolación lineal entre paradas; NaN transparente."""
    rgba = np.zeros(v.shape + (4,), np.uint8)
    ok = ~np.isnan(v)
    x = np.clip(v[ok], paradas[0], paradas[-1])
    canales = np.array(colores)  # 4 x 3
    for c in range(3):
        rgba[..., c][ok] = np.round(np.interp(x, paradas, canales[:, c]) * 255)
    rgba[..., 3][ok] = round(OPACIDAD * 255)
    return rgba


def escribir_png(ruta: pathlib.Path, rgba: np.ndarray) -> None:
    alto, ancho, _ = rgba.shape
    filas = b"".join(b"\x00" + rgba[j].tobytes() for j in range(alto))

    def trozo(tipo: bytes, datos: bytes) -> bytes:
        return struct.pack(">I", len(datos)) + tipo + datos + struct.pack(">I", zlib.crc32(tipo + datos) & 0xFFFFFFFF)

    cabecera = struct.pack(">IIBBBBB", ancho, alto, 8, 6, 0, 0, 0)
    ruta.write_bytes(b"\x89PNG\r\n\x1a\n" + trozo(b"IHDR", cabecera) + trozo(b"IDAT", zlib.compress(filas, 9)) + trozo(b"IEND", b""))


def rejilla_mercator() -> tuple[np.ndarray, np.ndarray]:
    """Centro de cada píxel de la imagen, en lon/lat, filas de norte a sur."""
    i = (np.arange(LADO_PX) + 0.5) / LADO_PX
    lon = -180.0 + 360.0 * i
    lat = np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * i))))
    return np.meshgrid(lon, lat)


def rellenar_oleaje(pts: np.ndarray) -> tuple[np.ndarray, int]:
    """Añade celdas de ola de la malla de 8° donde la principal no llega."""
    geo = json.loads(RELLENO_OLEAJE.read_text(encoding="utf-8"))
    extra = np.array(
        [
            [*f["geometry"]["coordinates"][:2], f["properties"]["hm0_m"], f["properties"]["te_s"]]
            for f in geo["features"]
            if f["properties"].get("hm0_m") and f["properties"].get("te_s")
        ],
        float,
    )
    ok = ~np.isnan(pts[:, 2])
    cuerda, _ = cKDTree(a_esfera(pts[ok, 0], pts[ok, 1])).query(a_esfera(extra[:, 0], extra[:, 1]))
    nuevas = extra[cuerda_a_km(cuerda) > RELLENO_KM]
    filas = np.full((len(nuevas), pts.shape[1]), np.nan)
    filas[:, :4] = nuevas
    return np.vstack([pts, filas]), len(nuevas)


def main() -> None:
    malla = json.loads(MALLA.read_text(encoding="utf-8"))
    pts = np.array([[np.nan if v is None else v for v in p] for p in malla["puntos"]], float)
    pts, n_relleno = rellenar_oleaje(pts)
    lon, lat = pts[:, 0], pts[:, 1]
    campos = {k: Campo(lon, lat, pts[:, c]) for k, c in COLUMNAS.items()}
    validacion = [validar(k, campos[k], lon, lat, pts[:, c]) for k, c in COLUMNAS.items()]

    glon, glat = rejilla_mercator()
    xyz = a_esfera(glon.ravel(), glat.ravel())
    est = {}
    for k, campo in campos.items():
        v, d = campo.estimar(xyz)
        v[d > MAX_KM[k]] = np.nan
        est[k] = v.reshape(glon.shape)

    capas = {
        "oleaje": 0.49 * est["hm0_m"] ** 2 * est["te_s"],
        "rango": est["rango_m"],
        "pico": est["pico_ms"],
    }
    colores = rampa_srgb()
    for nombre, v in capas.items():
        escribir_png(AQUI / f"campo_{nombre}.png", colorear(v, PARADAS[nombre], colores))

    meta = {
        "fuente": malla["fuente"],
        "periodo": malla["periodo"],
        "estado": "inferido",
        "modelo": "IDW (Shepard) sobre la esfera",
        "exponente": P,
        "vecinos": K,
        "max_km": MAX_KM,
        "proyeccion": "Web Mercator",
        "esquinas": [[-180, LAT_MERCATOR], [180, LAT_MERCATOR], [180, -LAT_MERCATOR], [-180, -LAT_MERCATOR]],
        "lado_px": LADO_PX,
        "paradas": PARADAS,
        "validacion_dejando_uno_fuera": validacion,
        "relleno_oleaje": {
            "fuente": "datos/oleaje/potencial_oleaje_global.geojson (malla de 8°, misma fuente y estaciones)",
            "celdas": n_relleno,
            "solo_si_no_hay_ola_a_menos_de_km": RELLENO_KM,
        },
        "nota": (
            "Campo estimado entre celdas de la malla; la corriente de pico depende de estrechos y fondos "
            "que la malla no resuelve y su validación cruzada es baja (ver r2)."
        ),
    }
    # Las celdas con las que se entrena el campo: web/src/datos/marino.ts estima
    # con ellas el valor del punto pulsado, el mismo que pinta la imagen.
    meta["campos"] = ["lon", "lat", "hm0_m", "te_s", "rango_m", "pico_ms"]
    puntos = [
        [None if math.isnan(x) else round(float(x), 3) for x in (f[0], f[1], f[2], f[3], f[5], f[6])] for f in pts
    ]
    cuerpo = json.dumps(meta, ensure_ascii=False, indent=2)
    # Una celda por línea: el archivo se lee y se compara bien en un diff.
    lineas = ",\n    ".join(json.dumps(p) for p in puntos)
    texto = cuerpo[:-2] + ',\n  "puntos": [\n    ' + lineas + "\n  ]\n}\n"
    (AQUI / "campo_recurso_global.json").write_text(texto, encoding="utf-8")
    print(f"relleno de ola: {n_relleno} celdas de la malla de 8°")
    for v in validacion:
        print(f"{v['variable']:8s} celdas {v['celdas']:5d}  MAE {v['mae']:.3f}  R² {v['r2']:.3f}")
    for nombre in capas:
        print(f"campo_{nombre}.png  {(AQUI / f'campo_{nombre}.png').stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
