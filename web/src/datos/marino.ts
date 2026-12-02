// Consulta del recurso marino en un punto cualquiera del océano.
//
// Vía única: malla local `datos/oleaje/potencial_oleaje_global.geojson`,
// compuesta por `datos/oleaje/descargar_potencial_global.py` desde el
// reanálisis. Es la vía sin conexión: el simulador NUNCA consulta red en
// ejecución (documentacion/aislamiento_red.md, CSP default-src 'self').
//
// Si la malla no cubre ese punto, queda `pendiente`: el simulador no inventa
// una cifra de recurso para pintar algo.

const MALLA_LOCAL = "./datos/oleaje/potencial_oleaje_global.geojson";
const MAREAS_LOCAL = "./datos/mareas/hotspots_mareales.geojson";
// Rango mareal verificado por tesela FES2014/AVISO (fase 1, local, sin red).
const RANGO_MAREAL_LOCAL = "./datos/mareas/rango_mareal_esri.json";
// GLORYS12 1/12° (fase 1, local, sin red). Pendiente de ingesta real.
const CORRIENTES_GLORYS_LOCAL = "./datos/cmems/resumen_corrientes_glorys.json";

/** J = ρ g² Hm0² Te / (64π) — W por metro de frente de ola en aguas profundas.
 *  Constantes internas del cálculo offline que compuso la malla; se conserva
 *  la fórmula aquí para documentar de dónde salen los kW/m de la malla. */
export function densidadPotenciaWm(hm0: number, te: number): number {
  const RHO = 1025;
  const G = 9.81;
  return (RHO * G * G * hm0 * hm0 * te) / (64 * Math.PI);
}

export type RecursoOleaje = {
  hm0_m: number;
  te_s: number;
  kw_m: number;
  fuente: string;
  estado: "verificado" | "inferido" | "pendiente";
};

export type RecursoMarea = {
  rango_m: number;
  velocidad_ms: number;
  nombre: string;
  fuente: string;
  distancia_km: number;
};

/** Rango mareal verificado de un sitio de fase 1 (FES2014/AVISO, local).
 *  Dique pinta con estos valores; fuera de los 5 sitios no hay dato. */
export type RecursoRangoMareal = {
  rango_m: number;
  nombre: string;
  fuente: string;
  estado: "verificado" | "pendiente";
  distancia_km: number;
};

type PuntoRangoMareal = { id: string; lon: number; lat: number; rango_m: number; nombre: string };

/** Velocidad media de corriente GLORYS12 en un sitio de fase 1.
 *  Hoy la ingesta está pendiente (registros 0): se declara así, sin inventar. */
export type RecursoCorriente = {
  velocidad_ms: number | null;
  fuente: string;
  estado: "verificado" | "pendiente";
  distancia_km: number;
};

type PuntoMalla = { lon: number; lat: number; kw_m: number; hm0_m: number; te_s: number };

let mallaCache: Promise<PuntoMalla[]> | null = null;
let mareasCache: Promise<RecursoMarea[]> | null = null;
let rangoMarealCache: Promise<PuntoRangoMareal[]> | null = null;
let corrientesCache: Promise<{ velocidad_ms: number | null; estado: "verificado" | "pendiente"; lon: number; lat: number }[]> | null = null;

async function cargarMalla(): Promise<PuntoMalla[]> {
  mallaCache ??= fetch(MALLA_LOCAL)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) =>
      (j.features ?? []).map((f: any) => ({
        lon: f.geometry.coordinates[0],
        lat: f.geometry.coordinates[1],
        kw_m: f.properties.oleaje_kw_m,
        hm0_m: f.properties.hm0_m,
        te_s: f.properties.te_s,
      }))
    )
    .catch(() => [] as PuntoMalla[]);
  return mallaCache;
}

async function cargarMareas(): Promise<RecursoMarea[]> {
  mareasCache ??= fetch(MAREAS_LOCAL)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) =>
      (j.features ?? []).map((f: any) => ({
        rango_m: f.properties.rango_m,
        velocidad_ms: f.properties.velocidad_ms,
        nombre: f.properties.nombre,
        fuente: f.properties.fuente,
        distancia_km: 0,
        lon: f.geometry.coordinates[0],
        lat: f.geometry.coordinates[1],
      }))
    )
    .catch(() => []);
  return mareasCache as Promise<RecursoMarea[]>;
}

/** Distancia en km por la fórmula del haversine — sirve para decidir cuál es la
 *  celda más próxima y para declarar a qué distancia está el dato. */
export function distanciaKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Recurso undimotriz en un punto: la malla local de reanálisis. Devuelve
 *  `estado: "pendiente"` sin cifras cuando la malla no cubre ese punto. */
export async function consultarOleaje(lon: number, lat: number): Promise<RecursoOleaje> {
  const malla = await cargarMalla();
  let mejor: PuntoMalla | null = null;
  let mejorKm = Infinity;
  for (const p of malla) {
    const d = distanciaKm(lon, lat, p.lon, p.lat);
    if (d < mejorKm) {
      mejorKm = d;
      mejor = p;
    }
  }
  // La malla es de 8°: más allá de ~600 km la celda ya no describe este punto.
  if (mejor && mejorKm <= 600) {
    return {
      hm0_m: mejor.hm0_m,
      te_s: mejor.te_s,
      kw_m: mejor.kw_m,
      fuente: `malla local de reanálisis, celda a ${mejorKm.toFixed(0)} km`,
      estado: "inferido",
    };
  }

  return { hm0_m: 0, te_s: 0, kw_m: 0, fuente: "sin fuente para este punto", estado: "pendiente" };
}

/** Marea en un punto: sólo si hay un emplazamiento mareal documentado cerca.
 *  Fuera de esos puntos no hay dato y se declara así, sin interpolar. */
export async function consultarMarea(lon: number, lat: number): Promise<RecursoMarea | null> {
  const puntos = (await cargarMareas()) as (RecursoMarea & { lon: number; lat: number })[];
  let mejor: (RecursoMarea & { lon: number; lat: number }) | null = null;
  let mejorKm = Infinity;
  for (const p of puntos) {
    const d = distanciaKm(lon, lat, p.lon, p.lat);
    if (d < mejorKm) {
      mejorKm = d;
      mejor = p;
    }
  }
  if (!mejor || mejorKm > 250) return null;
  return { ...mejor, distancia_km: Number(mejorKm.toFixed(0)) };
}

/** Carga local del rango mareal verificado de fase 1 (FES2014/AVISO,
 *  2*(M2+S2+K1+O1)). Sin red: el mapa de dique nunca llama al servicio. */
async function cargarRangoMareal(): Promise<PuntoRangoMareal[]> {
  rangoMarealCache ??= fetch(RANGO_MAREAL_LOCAL)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) =>
      Object.entries(j ?? {})
        .filter(([id]) => !id.startsWith("_"))
        .map(([id, v]: [string, any]) => ({
          id,
          lon: Number(v.lon),
          lat: Number(v.lat),
          rango_m: Number(v.rango_m),
          nombre: String(v.nombre ?? id),
        }))
    )
    .catch(() => [] as PuntoRangoMareal[]);
  return rangoMarealCache;
}

/** Rango mareal en un punto (tecnología dique): sólo hay dato verificado en
 *  los 5 sitios de fase 1. Fuera de ellos se declara pendiente, sin interpolar. */
export async function consultarRangoMareal(lon: number, lat: number): Promise<RecursoRangoMareal> {
  const puntos = await cargarRangoMareal();
  let mejor: PuntoRangoMareal | null = null;
  let mejorKm = Infinity;
  for (const p of puntos) {
    const d = distanciaKm(lon, lat, p.lon, p.lat);
    if (d < mejorKm) {
      mejorKm = d;
      mejor = p;
    }
  }
  if (mejor && mejorKm <= 250) {
    return {
      rango_m: mejor.rango_m,
      nombre: mejor.nombre,
      fuente: `FES2014 vía AVISO (${mejor.nombre}, a ${mejorKm.toFixed(0)} km)`,
      estado: "verificado",
      distancia_km: Number(mejorKm.toFixed(0)),
    };
  }
  return {
    rango_m: 0,
    nombre: "",
    fuente: "sin campaña de rango mareal en este punto",
    estado: "pendiente",
    distancia_km: Number(mejorKm.toFixed(0)),
  };
}

/** Carga local del resumen GLORYS12 de corrientes (fase 1, sin red). */
async function cargarCorrientes(): Promise<
  { velocidad_ms: number | null; estado: "verificado" | "pendiente"; lon: number; lat: number }[]
> {
  corrientesCache ??= fetch(CORRIENTES_GLORYS_LOCAL)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) =>
      Object.values(j ?? {}).map((v: any) => ({
        velocidad_ms: Number(v.velocidad_media_ms) > 0 ? Number(v.velocidad_media_ms) : null,
        estado: (v.estado === "verificado" ? "verificado" : "pendiente") as "verificado" | "pendiente",
        lon: Number(v.lon_celda ?? v.lon_solicitada),
        lat: Number(v.lat_celda ?? v.lat_solicitada),
      }))
    )
    .catch(() => []);
  return corrientesCache;
}

/** Corriente media en un punto (tecnología turbina): hoy la ingesta GLORYS
 *  está pendiente (registros 0), así que se declara pendiente donde no hay
 *  dato y NO se inventa ninguna velocidad. */
export async function consultarCorriente(lon: number, lat: number): Promise<RecursoCorriente> {
  const puntos = await cargarCorrientes();
  let mejor: { velocidad_ms: number | null; estado: "verificado" | "pendiente"; lon: number; lat: number } | null = null;
  let mejorKm = Infinity;
  for (const p of puntos) {
    const d = distanciaKm(lon, lat, p.lon, p.lat);
    if (d < mejorKm) {
      mejorKm = d;
      mejor = p;
    }
  }
  if (mejor && mejorKm <= 250 && mejor.velocidad_ms != null && mejor.estado === "verificado") {
    return {
      velocidad_ms: mejor.velocidad_ms,
      fuente: `GLORYS12 1/12°, celda a ${mejorKm.toFixed(0)} km`,
      estado: "verificado",
      distancia_km: Number(mejorKm.toFixed(0)),
    };
  }
  return {
    velocidad_ms: null,
    fuente: "corriente GLORYS pendiente de ingesta en este punto",
    estado: "pendiente",
    distancia_km: Number.isFinite(mejorKm) ? Number(mejorKm.toFixed(0)) : -1,
  };
}

/** Campo continuo del recurso (datos/marino/campo_recurso_global.py): las
 *  celdas de la malla global y el modelo con el que se pintan las imágenes de la
 *  carta. Aquí se aplica la misma fórmula al punto pulsado, así que la cifra de
 *  la ficha es la del color que hay debajo del cursor. */
type VariableCampo = "hm0_m" | "te_s" | "rango_m" | "pico_ms";

type CampoGlobal = {
  fuente: string;
  periodo: string;
  modelo: string;
  exponente: number;
  vecinos: number;
  max_km: Record<VariableCampo, number>;
  puntos: (number | null)[][];
};

const CAMPO_GLOBAL = "./datos/marino/campo_recurso_global.json";
const COLUMNA: Record<VariableCampo, number> = { hm0_m: 2, te_s: 3, rango_m: 4, pico_ms: 5 };

let campoCache: Promise<CampoGlobal | null> | null = null;
let campoListo: CampoGlobal | null = null;

function cargarCampo(): Promise<CampoGlobal | null> {
  campoCache ??= fetch(CAMPO_GLOBAL)
    .then((r) => (r.ok ? (r.json() as Promise<CampoGlobal>) : null))
    .catch(() => null);
  return campoCache;
}

/** Interpolación por distancia inversa (Shepard) con las `vecinos` celdas más
 *  próximas que tienen dato: w = 1 / max(d, 1 km)^exponente. Más lejos de
 *  `max_km` de toda celda, sin dato. Mismos parámetros que el script. */
function estimar(
  campo: CampoGlobal,
  distancias: Float64Array,
  variable: VariableCampo
): { valor: number | null; distancia_km: number } {
  const col = COLUMNA[variable];
  const cerca: Array<[number, number]> = [];
  for (let i = 0; i < campo.puntos.length; i++) {
    const v = campo.puntos[i][col];
    if (v == null) continue;
    const d = distancias[i];
    if (cerca.length < campo.vecinos) {
      cerca.push([d, v]);
      cerca.sort((a, b) => a[0] - b[0]);
    } else if (d < cerca[cerca.length - 1][0]) {
      cerca[cerca.length - 1] = [d, v];
      cerca.sort((a, b) => a[0] - b[0]);
    }
  }
  if (!cerca.length) return { valor: null, distancia_km: Infinity };
  const masCerca = cerca[0][0];
  if (masCerca > campo.max_km[variable]) return { valor: null, distancia_km: masCerca };
  let suma = 0;
  let pesos = 0;
  for (const [d, v] of cerca) {
    const w = 1 / Math.max(d, 1) ** campo.exponente;
    suma += w * v;
    pesos += w;
  }
  return { valor: suma / pesos, distancia_km: masCerca };
}

function distanciasA(campo: CampoGlobal, lon: number, lat: number): Float64Array {
  const d = new Float64Array(campo.puntos.length);
  for (let i = 0; i < campo.puntos.length; i++) {
    d[i] = distanciaKm(lon, lat, campo.puntos[i][0] as number, campo.puntos[i][1] as number);
  }
  return d;
}

/** Celdas reales del campo, para marcarlas sobre la imagen al acercarse: se ve
 *  dónde hay medida y dónde el color es estimación. */
export async function coleccionCeldas() {
  const campo = await cargarCampo();
  campoListo = campo;
  return {
    type: "FeatureCollection" as const,
    features: (campo?.puntos ?? []).map((p, i) => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [p[0] as number, p[1] as number] },
      properties: {
        id: `celda_${i}`,
        kw_m: p[2] != null && p[3] != null ? Math.round(0.49 * p[2] * p[2] * p[3] * 10) / 10 : null,
        rango_m: p[4],
        pico_ms: p[5],
      },
    })),
  };
}

/** Recurso global del punto libre: ola, rango de marea y pico de corriente
 *  estimados por el campo continuo en ese punto. */
export type RecursoGlobal = {
  hm0_m: number | null;
  te_s: number | null;
  rango_m: number | null;
  pico_ms: number | null;
  distancia_km: number;
  fuente: string;
};

export async function consultarRecursoGlobal(lon: number, lat: number): Promise<RecursoGlobal | null> {
  const campo = await cargarCampo();
  if (!campo) return null;
  const d = distanciasA(campo, lon, lat);
  const hm0 = estimar(campo, d, "hm0_m");
  const te = estimar(campo, d, "te_s");
  const rango = estimar(campo, d, "rango_m");
  const pico = estimar(campo, d, "pico_ms");
  const km = Math.round(Math.min(hm0.distancia_km, rango.distancia_km));
  return {
    // Sin redondear: la ficha calcula 0,49·Hm0²·Te con estos valores y debe dar
    // la misma cifra que la lectura del cursor; el formato redondea al mostrar.
    hm0_m: hm0.valor != null && te.valor != null ? hm0.valor : null,
    te_s: hm0.valor != null && te.valor != null ? te.valor : null,
    rango_m: rango.valor,
    pico_ms: pico.valor,
    distancia_km: km,
    fuente: `${campo.fuente}, ${campo.periodo}; estimado entre las ${campo.vecinos} celdas más próximas (la primera a ${km} km)`,
  };
}

/** Estimación síncrona para el cursor sobre la carta: undefined mientras el
 *  campo no ha cargado (la primera llamada lo pide). */

export function estimarEnCursor(lon: number, lat: number): { kw_m: number | null; rango_m: number | null; pico_ms: number | null } | undefined {
  if (!campoListo) {
    void cargarCampo().then((c) => (campoListo = c));
    return undefined;
  }
  const d = distanciasA(campoListo, lon, lat);
  const hm0 = estimar(campoListo, d, "hm0_m").valor;
  const te = estimar(campoListo, d, "te_s").valor;
  return {
    kw_m: hm0 != null && te != null ? 0.49 * hm0 * hm0 * te : null,
    rango_m: estimar(campoListo, d, "rango_m").valor,
    pico_ms: estimar(campoListo, d, "pico_ms").valor,
  };
}
