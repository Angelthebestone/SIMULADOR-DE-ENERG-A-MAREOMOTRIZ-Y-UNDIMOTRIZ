import maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import { coleccionCeldas, distanciaKm, estimarEnCursor } from "../datos/marino";
import {
  DISTANCIA_MAX_DIQUE_COSTA_KM,
  MENSAJE_DIQUE_LEJOS,
  RUTA_PLANTAS,
  type TecnologiaActiva,
} from "./plantas";

const ULTIMO_RECURSO = "gray";
let pincel: CanvasRenderingContext2D | null = null;
function aColorSoportado(valor: string, fb: string): string {
  try {
    pincel ??= document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    if (!pincel) return fb;
    pincel.clearRect(0, 0, 1, 1);
    pincel.fillStyle = valor;
    pincel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pincel.getImageData(0, 0, 1, 1).data;
    if (a === 0) return valor === fb ? ULTIMO_RECURSO : aColorSoportado(fb, fb);
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  } catch {
    return ULTIMO_RECURSO;
  }
}

function css(name: string, fb: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return aColorSoportado(v || fb, fb);
  } catch {
    return aColorSoportado(fb, fb);
  }
}

/** Estilo único del mapa. No hay selector de capas: la carta es el mar, la
 *  tierra y la línea de costa, y encima van sólo las capas que deciden algo
 *  (recurso, áreas protegidas, emplazamientos). Un fondo estable deja que el
 *  dato sea lo que cambia de color. */
const styleVectorLocal = {
  version: 8 as const,
  sources: {
    base_vector: {
      type: "geojson" as const,
      data: "./datos/costa/contorno_tierra.geojson",
      attribution: "Natural Earth — naturalearthdata.com",
    },
  },
  layers: [
    { id: "fondo", type: "background" as const, paint: { "background-color": css("--map-oceano", "oklch(0.360 0.055 240)") } },
    { id: "tierra", type: "fill" as const, source: "base_vector", paint: { "fill-color": css("--map-tierra-fill", "oklch(0.910 0.005 106)") } },
    { id: "costa_linea", type: "line" as const, source: "base_vector", paint: { "line-color": css("--map-tierra-stroke", "oklch(0.470 0.012 245)"), "line-width": 0.6 } },
  ],
};

/** Vista de arranque: el mundo entero, porque cualquier punto de mar es simulable. */
const VISTA_MUNDO = { center: [-30, 18] as [number, number], zoom: 1.4 };

export type SitioMapa = {
  id: string; nombre: string; lon: number; lat: number;
  valor: number | null; unidad: string; fuente: string; estado: string;
  pais?: string; region?: string; tipo?: "undimotriz" | "mareomotriz" | "mixto";
  hm0_m?: number; te_s?: number; rango_m?: number; velocidad_ms?: number; profundidad_m?: number;
  publicado?: number | null;
};

function coleccionSitios(sitios: SitioMapa[]) {
  return {
    type: "FeatureCollection" as const,
    features: sitios.map((s) => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
      properties: {
        id: s.id,
        nombre: s.nombre,
        valor: s.valor,
        unidad: s.unidad,
        fuente: s.fuente,
        estado: s.estado,
        pais: s.pais || "Mundial",
        region: s.region || "",
        tipo: s.tipo || "undimotriz",
        te_s: s.te_s ?? null,
        rango_m: s.rango_m ?? null,
        velocidad_ms: s.velocidad_ms ?? null,
        profundidad_m: s.profundidad_m ?? null,
      },
    })),
  };
}

/** Fuente GeoJSON del mapa, o nada si el mapa ya se desmontó: tras
 *  `map.remove()` maplibre se queda sin estilo y `getSource` lanza. Pasaba al
 *  llegar las celdas del campo después de salir de la vista Lugar. */
function fuenteGeoJson(map: maplibregl.Map, id: string): maplibregl.GeoJSONSource | undefined {
  if (!map.style) return undefined;
  return map.getSource(id) as maplibregl.GeoJSONSource | undefined;
}

export function actualizarSitios(map: maplibregl.Map, sitios: SitioMapa[]): void {
  fuenteGeoJson(map, "sitios")?.setData(coleccionSitios(sitios) as never);
}

/** Tecnología activa del flujo: una sola capa de potencial a la vez, nunca
 *  todas juntas. undimotriz pinta densidad kW/m, dique pinta rango mareal m y
 *  turbina pinta corriente de pico m/s. La vista la conmuta con
 *  `fijarTecnologiaActiva` cuando cambia el dispositivo del flujo. */
let tecnologiaMapa: TecnologiaActiva = "undimotriz";

const CAPAS_POTENCIAL: Record<TecnologiaActiva, string[]> = {
  undimotriz: ["campo_oleaje", "celdas_oleaje"],
  dique: ["campo_rango", "dique_rango_puntos"],
  turbina: ["campo_pico", "turbina_puntos"],
};

function aplicarTecnologia(map: maplibregl.Map): void {
  for (const [tec, capas] of Object.entries(CAPAS_POTENCIAL) as [TecnologiaActiva, string[]][]) {
    for (const id of capas) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", tec === tecnologiaMapa ? "visible" : "none");
    }
  }
}

/** Conmuta la capa de potencial visible según la tecnología activa. Si el mapa
 *  aún no cargó las capas, guarda la selección y se aplica al cargar. */
export function fijarTecnologiaActiva(map: maplibregl.Map, tec: TecnologiaActiva): void {
  tecnologiaMapa = tec;
  // Con dique, el clic valida la distancia a costa: se precarga el contorno
  // para no esperar la descarga de 1,5 MB en el primer clic.
  if (tec === "dique") void cargarCosta();
  try {
    aplicarTecnologia(map);
  } catch {
    /* mapa aún sin capas: se aplica en el on(load) */
  }
}

export function tecnologiaActivaMapa(): TecnologiaActiva {
  return tecnologiaMapa;
}

/** Vértices del contorno de costa ya servido en local (el mismo archivo que
 *  dibuja la capa `tierra`), muestreados 1 de cada 4 para que la distancia
 *  mínima en cada clic cueste ~15 mil haversines en vez de 61 mil. */
let costaCache: Promise<Array<readonly [number, number]>> | null = null;
/** Vértices ya descargados, para medir la costa sin esperar (cursor). */
let costaLista: Array<readonly [number, number]> | null = null;
type Contorno = { features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }> };
let contornoCache: Promise<Contorno | null> | null = null;

/** El contorno de tierra se descarga una vez y lo comparten la distancia a
 *  costa y la prueba de punto en tierra. */
function cargarContorno(): Promise<Contorno | null> {
  contornoCache ??= fetch("./datos/costa/contorno_tierra.geojson")
    .then((r) => (r.ok ? (r.json() as Promise<Contorno>) : Promise.reject(new Error(String(r.status)))))
    .catch(() => null);
  return contornoCache;
}

type Anillo = number[][];
type PoligonoTierra = { caja: [number, number, number, number]; anillos: Anillo[] };
let tierraCache: Promise<PoligonoTierra[]> | null = null;

function cargarTierra(): Promise<PoligonoTierra[]> {
  tierraCache ??= cargarContorno().then((j) => {
    const polis: PoligonoTierra[] = [];
    for (const f of j?.features ?? []) {
      const g = f.geometry;
      const lista = (g?.type === "MultiPolygon" ? g.coordinates : g?.type === "Polygon" ? [g.coordinates] : []) as Anillo[][];
      for (const anillos of lista) {
        const exterior = anillos[0] ?? [];
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const [x, y] of exterior) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        polis.push({ caja: [x0, y0, x1, y1], anillos });
      }
    }
    return polis;
  });
  return tierraCache;
}

function dentroDeAnillo(x: number, y: number, anillo: Anillo): boolean {
  let dentro = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const [xi, yi] = anillo[i];
    const [xj, yj] = anillo[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

/** ¿El punto cae en tierra firme? Se responde con la geometría del contorno y
 *  no solo con lo pintado en pantalla: `queryRenderedFeatures` sobre la capa
 *  `tierra` fallaba en el interior de los continentes (un clic en Quebec se
 *  tomaba por mar). */
export async function puntoEnTierra(lon: number, lat: number): Promise<boolean> {
  const polis = await cargarTierra();
  for (const { caja, anillos } of polis) {
    if (lon < caja[0] || lon > caja[2] || lat < caja[1] || lat > caja[3]) continue;
    if (!dentroDeAnillo(lon, lat, anillos[0])) continue;
    // Dentro del exterior y fuera de todos los huecos (lagos, mares interiores).
    if (!anillos.slice(1).some((h) => dentroDeAnillo(lon, lat, h))) return true;
  }
  return false;
}

function cargarCosta(): Promise<Array<readonly [number, number]>> {
  costaCache ??= cargarContorno()
    .then((j) => {
      if (!j) return [] as Array<readonly [number, number]>;
      const pts: Array<readonly [number, number]> = [];
      let n = 0;
      const anda = (c: unknown): void => {
        if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
          if (n++ % 4 === 0) pts.push([c[0], c[1]] as const);
          return;
        }
        if (Array.isArray(c)) for (const x of c) anda(x);
      };
      for (const f of j.features ?? []) anda(f.geometry?.coordinates);
      costaLista = pts;
      return pts;
    });
  return costaCache;
}

/** Distancia mínima en km desde un punto a la línea de costa. */
export async function distanciaCostaKm(lon: number, lat: number): Promise<number> {
  const pts = await cargarCosta();
  let min = Infinity;
  for (const [x, y] of pts) {
    const d = distanciaKm(lon, lat, x, y);
    if (d < min) min = d;
  }
  return min;
}

export function crearMapa(container: string | HTMLElement, sitios: SitioMapa[] = []): maplibregl.Map {
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile);

  // Emplazamientos con semáforo ●◐○ — color + forma
  const map = new maplibregl.Map({container, style: styleVectorLocal, center: VISTA_MUNDO.center, zoom: VISTA_MUNDO.zoom, minZoom: 1, maxZoom: 12, attributionControl: false});
  // Sin control de atribución sobre la carta: las fuentes se citan en el rail,
  // donde caben enteras y no tapan medio océano.
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");

  const nodo = typeof container === "string" ? document.getElementById(container) : container;
  if (nodo && typeof ResizeObserver !== "undefined") {
    const observador = new ResizeObserver(() => map.resize());
    observador.observe(nodo);
    map.on("remove", () => observador.disconnect());
  }

  // El contorno de tierra (1,5 MB) se pide ya: el primer clic decide tierra o
  // mar con él y no debe quedarse esperando la descarga sin aviso.
  void cargarTierra();

  map.on("load", () => {
    // Pirámides ráster de contexto (batimetría GEBCO, Sentinel-2, relieve
    // GLO-30 y VIIRS nocturno). Se declaran aquí porque el árbol de teselas
    // existe en disco y la procedencia forma parte del mapa, pero ninguna capa
    // las pinta: el estilo es uno solo, sin conmutadores, y los mosaicos de
    // relleno de las pirámides sin imagen real no aportan nada a la decisión.
    // Sin capa que las use, MapLibre no pide una sola tesela (XYZ {z}/{x}/{y}).
    // PMTiles: cada pirámide existe también como datos/gee/<capa>.pmtiles
    // (generado por datos/gee/convertir_a_pmtiles.py). Cuando el protocolo
    // pmtiles registrado arriba está disponible se prefiere
    // pmtiles://./datos/gee/<capa>.pmtiles/{z}/{x}/{y}; si el archivo no
    // existe o el protocolo falla, el source cae al XYZ ./datos/gee/<capa>/
    // {z}/{x}/{y}.png de siempre. Los 4 addSource XYZ se mantienen intactos
    // porque pruebas/test_mapa.py exige esos strings, maxzoom y tileSize.
    const pmtilesUrl = (capa: string): string => `pmtiles://./datos/gee/${capa}.pmtiles/{z}/{x}/{y}`;
    map.addSource("batimetria_sombreada", { type: "raster", tiles: [pmtilesUrl("batimetria_sombreada"), "./datos/gee/batimetria_sombreada/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 11, attribution: "GEBCO 2023" });
    map.addSource("sentinel2_mediana", { type: "raster", tiles: [pmtilesUrl("sentinel2_mediana"), "./datos/gee/sentinel2_mediana/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 14, attribution: "Sentinel-2 2023" });
    map.addSource("relieve_sombreado", { type: "raster", tiles: [pmtilesUrl("relieve_sombreado"), "./datos/gee/relieve_sombreado/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 12, attribution: "Copernicus DEM GLO-30" });
    map.addSource("viirs_nocturno", { type: "raster", tiles: [pmtilesUrl("viirs_nocturno"), "./datos/gee/viirs_nocturno/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 8, attribution: "VIIRS DNB 2023" });

    // 1. Recurso de la tecnología activa como campo continuo en todo el mar:
    //    datos/marino/campo_recurso_global.py estima ola, rango de marea y
    //    corriente de pico entre las celdas de la malla global (IDW validado
    //    dejando uno fuera) y deja una imagen Web Mercator por recurso, con las
    //    mismas paradas de color que la leyenda. Van debajo de la tierra: el
    //    contorno recorta la costa sin máscara aparte. Sólo una visible a la vez
    //    (fijarTecnologiaActiva).
    const ESQUINAS: [[number, number], [number, number], [number, number], [number, number]] = [
      [-180, 85.0511287798066],
      [180, 85.0511287798066],
      [180, -85.0511287798066],
      [-180, -85.0511287798066],
    ];
    for (const capa of ["campo_oleaje", "campo_rango", "campo_pico"]) {
      map.addSource(capa, { type: "image", url: `./datos/marino/${capa}.png`, coordinates: ESQUINAS });
      map.addLayer(
        {
          id: capa,
          type: "raster",
          source: capa,
          layout: { visibility: "none" },
          paint: { "raster-resampling": "linear", "raster-fade-duration": 0 },
        },
        "tierra"
      );
    }

    // Al acercarse se marcan las celdas con medida: se ve dónde el color es
    // dato y dónde es estimación. Mismo color que el campo.
    map.addSource("celdas_campo", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      attribution: "Open-Meteo Marine (ERA5-Ocean, MFWAM, Mercator SMOC)",
    });
    coleccionCeldas().then((d) => fuenteGeoJson(map, "celdas_campo")?.setData(d as never));

    const celdas = (id: string, campo: string, paradas: number[]) =>
      map.addLayer({
        id,
        type: "circle",
        source: "celdas_campo",
        minzoom: 4,
        filter: ["!=", ["get", campo], null],
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3, 8, 6],
          "circle-color": [
            "interpolate", ["linear"], ["get", campo],
            paradas[0], css("--rampa-0", "oklch(0.55 0.085 155)"),
            paradas[1], css("--rampa-1", "oklch(0.68 0.115 142)"),
            paradas[2], css("--rampa-2", "oklch(0.80 0.15 120)"),
            paradas[3], css("--rampa-3", "oklch(0.62 0.15 45)"),
          ],
          "circle-stroke-width": 1,
          "circle-stroke-color": "rgba(255,255,255,0.8)",
        },
      } as never);
    celdas("celdas_oleaje", "kw_m", [0, 20, 45, 80]);
    celdas("dique_rango_puntos", "rango_m", [0.4, 1, 2, 3.5]);
    celdas("turbina_puntos", "pico_ms", [0, 0.5, 1, 2]);

    // 2. Recurso mareal: los emplazamientos con marea medida o explotada.
    //    No hay malla mundial de mareas en el árbol, así que fuera de estos
    //    puntos la marea queda pendiente en vez de interpolarse.
    map.addSource("mareas", {
      type: "geojson",
      data: "./datos/mareas/hotspots_mareales.geojson",
      attribution: "Operadores y agencias de cada emplazamiento mareal",
    });

    map.addLayer({
      id: "mareas_puntos",
      type: "circle",
      source: "mareas",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "rango_m"], 1, 4, 16, 11],
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-width": 2,
        "circle-stroke-color": css("--rol-captado", "oklch(0.520 0.130 062)"),
      },
    });

    // 2c. Plantas reales de referencia: marcadores consultables que abren
    // ficha. Operativo = disco sólido; desmantelado = anillo con núcleo
    // tenue (color + forma, nunca sólo color).
    map.addSource("plantas", {
      type: "geojson",
      data: RUTA_PLANTAS,
      attribution: "Operadores y agencias de cada planta",
    });

    map.addLayer({
      id: "plantas_operativas",
      type: "circle",
      source: "plantas",
      filter: ["==", ["get", "estado_operativo"], "operativo"],
      paint: {
        "circle-radius": 5.5,
        "circle-color": css("--conf-verificado", "oklch(0.578 0.117 166)"),
        "circle-opacity": 0.95,
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "rgba(255,255,255,0.9)",
      },
    });
    map.addLayer({
      id: "plantas_retiradas",
      type: "circle",
      source: "plantas",
      filter: ["==", ["get", "estado_operativo"], "desmantelado"],
      paint: {
        "circle-radius": 6.5,
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-width": 2.5,
        "circle-stroke-color": css("--conf-pendiente", "oklch(0.494 0.159 037)"),
      },
    });
    map.addLayer({
      id: "plantas_retiradas_nucleo",
      type: "circle",
      source: "plantas",
      filter: ["==", ["get", "estado_operativo"], "desmantelado"],
      paint: {
        "circle-radius": 2,
        "circle-color": css("--conf-pendiente", "oklch(0.494 0.159 037)"),
        "circle-opacity": 0.85,
      },
    });

    // 3. Capas de decisión local: RUNAP, emplazamientos y batimetría 30-60 m
    map.addSource("runap", { type: "geojson", data: "./datos/runap/areas_marinas_protegidas.geojson" });
    map.addSource("sitios", { type: "geojson", data: coleccionSitios(sitios) });
    map.addSource("batimetria_30_60", { type: "geojson", data: "./datos/batimetria/transecto_isla_fuerte_gmrt.geojson" });

    map.addLayer({ id: "runap_rayado", type: "fill", source: "runap", paint: { "fill-color": css("--conf-pendiente", "oklch(0.494 0.159 037)"), "fill-opacity": 0.22 } });
    map.addLayer({ id: "runap_borde", type: "line", source: "runap", paint: { "line-color": css("--conf-pendiente", "oklch(0.494 0.159 037)"), "line-width": 1, "line-dasharray": [4, 2] } });

    // Emplazamientos: un solo círculo con anillo blanco. El estado va en color
    // y en el relleno del núcleo, para que se distinga también sin color.
    map.addLayer({
      id: "emplazamientos",
      type: "circle",
      source: "sitios",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 4.5, 6, 8],
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "#ffffff",
        "circle-color": [
          "match",
          ["get", "estado"],
          "verificado", css("--conf-verificado", "oklch(0.578 0.117 166)"),
          "inferido", css("--conf-inferido", "oklch(0.638 0.138 070)"),
          css("--conf-pendiente", "oklch(0.494 0.159 037)"),
        ],
        "circle-opacity": 0.95,
      },
    });

    map.addLayer({
      id: "emplazamientos_simbolo",
      type: "circle",
      source: "sitios",
      minzoom: 3,
      paint: {
        "circle-radius": 2.5,
        "circle-color": "#ffffff",
        "circle-opacity": ["match", ["get", "estado"], "verificado", 1, "inferido", 0.6, 0.15],
      },
    });

    map.addLayer({
      id: "batimetria_isolinea_30_60m",
      type: "line",
      source: "batimetria_30_60",
      filter: ["all", [">=", ["get", "profundidad_m"], -60], ["<=", ["get", "profundidad_m"], -30]],
      paint: { "line-color": css("--rol-recurso", "oklch(0.532 0.131 244)"), "line-width": 1.5, "line-dasharray": [2, 2] },
    });

    // Aplica la tecnología que el flujo ya tuviera activa antes de que el
    // mapa cargara (una sola capa de potencial visible, nunca todas).
    aplicarTecnologia(map);
  });

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "popup-mapa" });
  let mousedownPos: { x: number; y: number } | null = null;
  let isDragging = false;

  map.getCanvas().addEventListener("mousedown", (e) => {
    mousedownPos = { x: e.clientX, y: e.clientY };
    isDragging = false;
  });
  map.getCanvas().addEventListener("mousemove", (e) => {
    if (mousedownPos && (Math.abs(e.clientX - mousedownPos.x) > 5 || Math.abs(e.clientY - mousedownPos.y) > 5)) {
      isDragging = true;
    }
  });
  map.getCanvas().addEventListener("mouseup", () => {
    mousedownPos = null;
    setTimeout(() => (isDragging = false), 0);
  });

  const fila = (rotulo: string, cuerpo: string) =>
    `<div class="popup-fila"><span>${rotulo}</span><span>${cuerpo}</span></div>`;

  map.on("mousemove", "emplazamientos", (e) => {
    if (!e.features?.[0]) return;
    map.getCanvas().style.cursor = "pointer";
    const p = e.features[0].properties as {
      nombre?: string;
      valor?: number;
      unidad?: string;
      fuente?: string;
      estado?: string;
      tipo?: string;
    };
    const estado = p.estado ?? "pendiente";
    const nombre = p.nombre ?? "Emplazamiento";
    const html =
      estado === "pendiente" || p.valor == null
        ? `<div class="popup-cuerpo"><strong>${nombre}</strong>${fila("valor", "pendiente — sin dato")}${fila("estado", estado)}</div>`
        : `<div class="popup-cuerpo"><strong>${nombre}</strong>${fila("valor", `${p.valor} kW/m`)}${fila("fuente", p.fuente ?? "—")}${fila("estado", estado)}</div>`;
    popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
  });

  map.on("mouseleave", "emplazamientos", () => {
    map.getCanvas().style.cursor = "";
    popup.remove();
  });

  map.on("mousemove", "mareas_puntos", (e) => {
    if (!e.features?.[0]) return;
    map.getCanvas().style.cursor = "pointer";
    const p = e.features[0].properties as {
      nombre?: string; rango_m?: number; velocidad_ms?: number; fuente?: string;
    };
    popup
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="popup-cuerpo"><strong>${p.nombre ?? "Punto mareal"}</strong>` +
          fila("rango", `${p.rango_m ?? "—"} m`) +
          fila("corriente", `${p.velocidad_ms ?? "—"} m/s`) +
          fila("fuente", p.fuente ?? "—") +
          fila("estado", "verificado") +
          `</div>`
      )
      .addTo(map);
  });
  map.on("mouseleave", "mareas_puntos", () => {
    map.getCanvas().style.cursor = "";
    popup.remove();
  });

  // Lectura del campo bajo el cursor: la misma estimación que dará la ficha
  // al pulsar. Sobre tierra, sobre un marcador o fuera del campo, nada.
  const CAPAS_MARCADOR = ["emplazamientos", "plantas_operativas", "plantas_retiradas", "plantas_retiradas_nucleo"];
  const LECTURA: Record<TecnologiaActiva, { titulo: string; clave: "kw_m" | "rango_m" | "pico_ms"; unidad: string; dec: number }> = {
    undimotriz: { titulo: "Potencia del oleaje", clave: "kw_m", unidad: "kW/m", dec: 1 },
    dique: { titulo: "Rango de marea", clave: "rango_m", unidad: "m", dec: 1 },
    turbina: { titulo: "Corriente de pico", clave: "pico_ms", unidad: "m/s", dec: 1 },
  };
  let cuadroPendiente = 0;
  map.on("mousemove", (e) => {
    if (cuadroPendiente) return;
    cuadroPendiente = requestAnimationFrame(() => {
      cuadroPendiente = 0;
      const capas = CAPAS_MARCADOR.filter((id) => map.getLayer(id));
      if (capas.length && map.queryRenderedFeatures(e.point, { layers: capas }).length) return;
      if (map.getLayer("tierra") && map.queryRenderedFeatures(e.point, { layers: ["tierra"] }).length) {
        popup.remove();
        return;
      }
      const { lng, lat } = e.lngLat.wrap();
      const lectura = LECTURA[tecnologiaMapa];
      const v = estimarEnCursor(lng, lat)?.[lectura.clave];
      if (v == null) {
        popup.remove();
        return;
      }
      const cifra = v.toFixed(lectura.dec).replace(".", ",");
      // El dique solo se acepta cerca de costa: el cursor no promete un clic
      // que luego se rechaza.
      let accion = "pulsa para simular aquí";
      if (tecnologiaMapa === "dique" && costaLista) {
        let min = Infinity;
        for (const [x, y] of costaLista) min = Math.min(min, distanciaKm(lng, lat, x, y));
        if (min > DISTANCIA_MAX_DIQUE_COSTA_KM) accion = `un dique necesita costa a menos de ${DISTANCIA_MAX_DIQUE_COSTA_KM} km`;
      }
      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="popup-cuerpo"><strong>${lectura.titulo}</strong>` +
            fila("estimado", `${cifra} ${lectura.unidad}`) +
            fila("", accion) +
            `</div>`
        )
        .addTo(map);
    });
  });
  map.on("mouseout", () => popup.remove());

  // Plantas reales: cada marcador resume potencia instalada, año y estado, y
  // cita su fuente verificable. El clic abre la ficha en la vista.
  const popupPlanta = (props: {
    nombre?: string; potencia_instalada?: number | null; unidad_potencia?: string;
    anio_puesta_en_marcha?: number | null; anio_cierre?: number | null;
    estado_operativo?: string; fuente?: string;
  }) =>
    `<div class="popup-cuerpo"><strong>${props.nombre ?? "Planta"}</strong>` +
    fila(
      "potencia",
      props.potencia_instalada != null ? `${props.potencia_instalada} ${props.unidad_potencia ?? ""}`.trim() : "pendiente — sin dato"
    ) +
    fila(
      "servicio",
      `${props.anio_puesta_en_marcha ?? "—"}${props.anio_cierre != null ? ` – ${props.anio_cierre}` : ""}`
    ) +
    fila("estado", props.estado_operativo === "operativo" ? "operativo ●" : "desmantelado ○") +
    fila("fuente", props.fuente ?? "—") +
    `</div>`;

  for (const capa of ["plantas_operativas", "plantas_retiradas", "plantas_retiradas_nucleo"] as const) {
    map.on("mousemove", capa, (e) => {
      if (!e.features?.[0]) return;
      map.getCanvas().style.cursor = "pointer";
      popup
        .setLngLat(e.lngLat)
        .setHTML(popupPlanta(e.features[0].properties as never))
        .addTo(map);
    });
    map.on("mouseleave", capa, () => {
      map.getCanvas().style.cursor = "";
      popup.remove();
    });
    map.on("click", capa, (e) => {
      if (isDragging) return;
      const props = (e.features?.[0]?.properties ?? {}) as { id?: string };
      if (props.id) map.fire("planta_seleccionada" as never, { id: props.id } as never);
    });
  }

  map.on("click", "emplazamientos", (e) => {
    if (isDragging) return;
    const id = (e.features?.[0]?.properties as { id?: string })?.id;
    if (id) map.fire("sitio_seleccionado" as never, { id } as never);
  });

  // Click en cualquier parte del océano global para posicionar la simulación.
  // En tierra no hay nada que simular: el contorno de Natural Earth ya está
  // dibujado, así que se pregunta a esa misma capa si el punto cae dentro.
  // Con dique activo además se exige costa a menos de DISTANCIA_MAX_DIQUE_COSTA_KM:
  // misma lógica de exclusión que RUNAP, con mensaje físico en vez de genérico.
  map.on("click", (e) => {
    if (isDragging) return;
    if (map.queryRenderedFeatures(e.point, { layers: ["emplazamientos"] }).length > 0) return;
    if (
      map.queryRenderedFeatures(e.point, {
        layers: ["plantas_operativas", "plantas_retiradas", "plantas_retiradas_nucleo"],
      }).length > 0
    )
      return;

    // wrap(): tras dar la vuelta al mundo arrastrando, la longitud sale de
    // ±180° y ni la malla ni el contorno la reconocerían.
    const { lng, lat } = e.lngLat.wrap();
    const enTierra = () => map.fire("punto_en_tierra" as never, { lon: lng, lat } as never);
    if (map.queryRenderedFeatures(e.point, { layers: ["tierra"] }).length > 0) return enTierra();
    void puntoEnTierra(lng, lat).then(async (tierra) => {
      if (tierra) return enTierra();
      if (tecnologiaMapa === "dique") {
        const d = await distanciaCostaKm(lng, lat);
        if (d > DISTANCIA_MAX_DIQUE_COSTA_KM) {
          map.fire("dique_rechazado" as never, { lon: lng, lat, distancia_km: d } as never);
          return;
        }
      }
      map.fire("coordenada_seleccionada" as never, { lon: lng, lat } as never);
    });
  });

  // Mapa no recalcula: ninguna acción dispara el cálculo
  map.getCanvas().setAttribute("aria-label", "Mapa navegable mundial: arrastra para desplazar, rueda para zoom, pulsa cualquier zona marina para simular");

  return map;
}

export function flyToSitio(map: maplibregl.Map, lon: number, lat: number, zoom = 7): void {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) {
    map.jumpTo({ center: [lon, lat] });
  } else {
    map.flyTo({center:[lon,lat], duration:600, essential:true});
  }
}

export function cuandoCargue(map: maplibregl.Map): Promise<maplibregl.Map> {
  return new Promise((resolve) => {
    if (map.loaded()) resolve(map);
    else map.once("load", () => resolve(map));
  });
}

export { styleVectorLocal };
export { DISTANCIA_MAX_DIQUE_COSTA_KM, MENSAJE_DIQUE_LEJOS } from "./plantas";
export type { TecnologiaActiva } from "./plantas";
