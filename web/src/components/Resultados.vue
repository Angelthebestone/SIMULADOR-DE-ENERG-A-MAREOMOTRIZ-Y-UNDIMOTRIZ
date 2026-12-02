<template>
  <aside class="resultados" aria-labelledby="titulo-resultados">
    <header class="cabeza">
      <h2 id="titulo-resultados">Resultado</h2>
      <span v-if="cargando" class="calculando">
        <Icono icono="calculando" tamano="sm" />
        <span>calculando…</span>
      </span>
    </header>

    <slot />

    <div class="lectura" role="status" aria-live="polite" data-testid="barra-kpis">
      <div
        v-for="k in kpis"
        :key="k.id"
        class="kpi"
        :data-testid="'kpi-' + k.id"
        :data-estado="k.pendiente ? 'pendiente' : 'ok'"
      >
        <span class="kpi-etiqueta">{{ k.etiqueta }}</span>
        <span v-if="cargando && !resultado" class="kpi-esqueleto" aria-hidden="true"></span>
        <span v-else-if="k.pendiente" class="kpi-pendiente semaforo semaforo--pendiente">
          <Icono icono="pendiente" tamano="sm" />
          <span>pendiente</span>
        </span>
        <span v-else class="kpi-valor">{{ k.valor }} <small class="kpi-unidad">{{ k.unidad }}</small></span>
      </div>
    </div>

    <p v-if="mediaTexto" class="media" data-testid="potencia-media">{{ mediaTexto }}</p>

    <!-- La conclusión del simulador: el recurso del punto frente al umbral de
         granja comercial y frente a la única medición revisada de la carta. -->
    <section v-if="umbral" class="umbral" aria-labelledby="titulo-umbral" data-testid="umbral-granja">
      <h3 id="titulo-umbral" class="rotulo">¿Da para una granja?</h3>
      <div class="umbral-escala" aria-hidden="true">
        <span class="umbral-relleno" :style="{ inlineSize: umbral.ancho }"></span>
        <span class="umbral-marca umbral-marca--isla" :style="{ insetInlineStart: posicionEscala(8.9) }"></span>
        <span class="umbral-marca umbral-marca--granja" :style="{ insetInlineStart: posicionEscala(UMBRAL_GRANJA_KW_M) }"></span>
      </div>
      <div class="umbral-topes" aria-hidden="true">
        <span>0</span>
        <span :style="{ insetInlineStart: posicionEscala(8.9) }">8,9</span>
        <span :style="{ insetInlineStart: posicionEscala(UMBRAL_GRANJA_KW_M) }">40</span>
        <span>{{ ESCALA_MAX_KW_M }} kW/m</span>
      </div>
      <p class="umbral-texto">
        Este punto: <strong>{{ umbral.valor }} kW/m</strong>, {{ umbral.veredicto }}.
        El umbral de una granja comercial está en <strong>40 kW/m</strong> (Osorio et al. 2016;
        Handbook cap. 1). Isla Fuerte, la única medición revisada de la carta, da 8,9 kW/m
        (Ortega et al. 2013).
      </p>
    </section>

    <p v-if="error" class="aviso aviso--error" data-testid="aviso-error">
      <Icono icono="error" tamano="sm" />
      <span>{{ error }}</span>
    </p>

    <section v-if="cadena.length" class="cadena" aria-labelledby="titulo-cadena">
      <h3 id="titulo-cadena" class="rotulo">Qué se queda en el camino</h3>
      <ol class="cadena-lista">
        <li v-for="e in cadena" :key="e.nombre" class="eslabon">
          <span class="eslabon-nombre">{{ e.nombre }}</span>
          <span class="eslabon-barra" aria-hidden="true">
            <span class="eslabon-relleno" :data-rol="e.rol" :style="{ inlineSize: e.ancho }"></span>
          </span>
          <span class="eslabon-cifra">{{ e.potencia }}</span>
          <span class="eslabon-pct">{{ e.pct }}</span>
        </li>
      </ol>
    </section>

    <section v-if="avisos.llanos.length || avisos.tecnicos.length" class="avisos" aria-label="Notas del modelo">
      <ul v-if="avisos.llanos.length">
        <li v-for="a in avisos.llanos" :key="a">
          <Icono icono="error" tamano="sm" />
          <span>{{ a }}</span>
        </li>
      </ul>
      <details v-if="avisos.tecnicos.length" class="avisos-tecnicos">
        <summary>Detalle técnico del modelo</summary>
        <ul>
          <li v-for="a in avisos.tecnicos" :key="a">{{ a }}</li>
        </ul>
      </details>
    </section>

    <article v-if="viviendas !== null || cargando || kwhDia !== null" class="viviendas" data-testid="tarjeta-viviendas" aria-live="polite">
      <Icono icono="vivienda" tamano="sm" />
      <span v-if="viviendas !== null">Alcanza para <strong>{{ formatearNumero(viviendas, 0) }} viviendas</strong></span>
      <span v-else-if="cargando">integrando la cadena…</span>
      <span v-else-if="kwhDia !== null">
        Produce <strong>{{ textoDia }} al día</strong> de media. Cuántos hogares son depende del consumo de
        cada país.
      </span>
    </article>

    <ComparaPlantas
      v-if="resultado"
      :dispositivo="params.dispositivo"
      :potencia-w="num(resultado.potencia_nominal_w)"
      :aep-mwh="num(resultado.produccion_anual_mwh)"
      :factor-planta="num(resultado.factor_planta)"
    />
  </aside>
</template>

<script setup lang="ts">
import { computed } from "vue";
import Icono from "./Icono.vue";
import ComparaPlantas from "./ComparaPlantas.vue";
import type { Params } from "../api";
import { formatearNumero, partesEnergiaAnual, partesPotencia, textoPotencia } from "../utils/formato";

const props = defineProps<{
  params: Params;
  resultado: Record<string, any> | null;
  viviendas: number | null;
  cargando?: boolean;
  error?: string;
}>();

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** El recurso se mide distinto en cada obra: la ola en kW por metro de frente,
 *  la corriente en m/s y la marea del dique en metros de rango. */
const recurso = computed(() => {
  const r = props.resultado;
  const d = props.params.dispositivo;
  if (d === "turbina_corriente") return { valor: num(r?.recurso?.velocidad_ms), unidad: "m/s", dec: 1, etiqueta: "Corriente de pico" };
  if (d === "embalse") return { valor: num(r?.recurso?.rango_m), unidad: "m", dec: 1, etiqueta: "Rango de marea" };
  return { valor: num(r?.eslabones?.[0]?.detalle?.j_w_m) / 1000, unidad: "kW/m", dec: 1, etiqueta: "Potencia del oleaje" };
});

/** Umbral de granja comercial (app/tesis.py: Osorio et al. 2016) y tope de la
 *  escala: la misma de la leyenda de la carta (80+ kW/m). */
const UMBRAL_GRANJA_KW_M = 40;
const ESCALA_MAX_KW_M = 80;

function posicionEscala(kwm: number): string {
  return `${(Math.min(kwm, ESCALA_MAX_KW_M) / ESCALA_MAX_KW_M) * 100}%`;
}

const umbral = computed(() => {
  if (props.params.dispositivo !== "absorbedor_puntual") return null;
  const v = recurso.value.valor;
  if (!Number.isFinite(v)) return null;
  const veredicto =
    v >= UMBRAL_GRANJA_KW_M
      ? "por encima del umbral"
      : `el ${formatearNumero((v / UMBRAL_GRANJA_KW_M) * 100, 0)} % del umbral`;
  return { valor: formatearNumero(v, 1), veredicto, ancho: posicionEscala(v) };
});

const kpis = computed(() => {
  const r = props.resultado;
  const pot = partesPotencia(num(r?.potencia_nominal_w));
  const aep = partesEnergiaAnual(num(r?.produccion_anual_mwh));
  const fp = num(r?.factor_planta) * 100;
  const rec = recurso.value;
  return [
    { id: "recurso", etiqueta: rec.etiqueta, valor: Number.isFinite(rec.valor) ? formatearNumero(rec.valor, rec.dec) : "", unidad: rec.unidad, pendiente: !Number.isFinite(rec.valor) },
    { id: "potencia", etiqueta: "Potencia nominal", valor: pot.valor, unidad: pot.unidad, pendiente: !pot.valor },
    { id: "anual", etiqueta: "Producción anual", valor: aep.valor, unidad: aep.unidad, pendiente: !aep.valor },
    { id: "factor", etiqueta: "Factor de planta", valor: Number.isFinite(fp) ? formatearNumero(fp, 1) : "", unidad: "%", pendiente: !Number.isFinite(fp) },
  ];
});

/** La potencia nominal es el techo; lo que entrega de media a lo largo del año
 *  es la producción anual repartida en 8 760 h. Decirlo evita leer un factor
 *  de planta bajo como un error. */
const mediaTexto = computed(() => {
  const r = props.resultado;
  const nominal = num(r?.potencia_nominal_w);
  const media = (num(r?.produccion_anual_mwh) * 1e6) / 8760;
  if (!(nominal > 0) || !Number.isFinite(media)) return "";
  return `De media entrega ${textoPotencia(media)} de sus ${textoPotencia(nominal)} nominales a lo largo del año.`;
});

const NOMBRES: Record<string, string> = {
  recurso: "Llega del mar",
  captura: "Captura",
  pto: "Toma de fuerza",
  generador: "Generador",
  electrico: "Generador",
};

/** Potencia que sobrevive a cada eslabón, como fracción de lo que trae el mar. */
const cadena = computed(() => {
  const es = (props.resultado?.eslabones ?? []) as Array<Record<string, any>>;
  if (!es.length) return [];
  const base = num(es[0].potencia_entrada_w);
  if (!(base > 0)) return [];
  const filas = [{ nombre: NOMBRES.recurso, w: base, rol: "recurso" }];
  for (const e of es) {
    if (e.nombre === "recurso") continue;
    filas.push({ nombre: NOMBRES[e.nombre] ?? e.nombre, w: num(e.potencia_salida_w), rol: "captado" });
  }
  return filas.map((f) => ({
    nombre: f.nombre,
    rol: f.rol,
    potencia: textoPotencia(f.w),
    pct: `${formatearNumero((f.w / base) * 100, f.w / base < 0.1 ? 1 : 0)} %`,
    ancho: `${Math.max(0.5, (f.w / base) * 100)}%`,
  }));
});

/** Los avisos del motor están escritos para quien lo programa. Cada regla los
 *  traduce a una frase para el estudiante; el texto original queda en el detalle. */
const TRADUCCION: [RegExp, string][] = [
  [/^Coeficientes de literatura/, "La boya usa coeficientes publicados para un cilindro de 10 m: con otros tamaños el resultado es aproximado."],
  [/^serie marea: sintetica/, "La marea es una curva ideal con mareas vivas y muertas, no una medición del lugar."],
  [/^cota teorica/, "El embalse no aprovecha toda la energía teórica de la marea: la turbina solo trabaja con salto suficiente."],
  [/ancho captura .*acotado/, "La boya no puede captar más ola que el ancho que le corresponde por física: se ha limitado a ese máximo."],
  [/supera cota Falnes|> incidente/, "La captura se ha limitado al máximo físico posible."],
  [/> Betz/, "El rendimiento de la turbina supera el límite de Betz (59 %): solo es posible en canales muy estrechos."],
  [/^Por encima de/, ""],
];

const avisos = computed(() => {
  const a = props.resultado?.avisos;
  const crudos = Array.isArray(a) ? a.map(String).filter((s) => s.length > 0) : [];
  const llanos = new Set<string>();
  const tecnicos: string[] = [];
  for (const c of crudos) {
    const regla = TRADUCCION.find(([re]) => re.test(c));
    if (regla) llanos.add(regla[1] || c);
    else tecnicos.push(c);
  }
  return { llanos: [...llanos], tecnicos };
});

const kwhDia = computed(() => {
  const mwh = num(props.resultado?.produccion_anual_mwh);
  return mwh > 0 ? (mwh * 1000) / 365 : null;
});

const textoDia = computed(() => {
  const k = kwhDia.value ?? 0;
  if (k >= 10_000) return `${formatearNumero(k / 1000, 0)} MWh`;
  return `${formatearNumero(k, k < 100 ? 1 : 0)} kWh`;
});
</script>

<style scoped>
.resultados {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  min-block-size: 0;
  padding: var(--s-4);
  overflow-y: auto;
  background: var(--panel);
  border-inline-start: 1px solid var(--borde-suave);
}

.resultados > * {
  flex: none;
}

.cabeza {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
}

.cabeza h2 {
  margin: 0;
  font-size: var(--text-seccion);
  font-weight: 700;
}

.calculando {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-meta);
  color: var(--tenue);
}

.lectura {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  overflow: hidden;
  border-radius: var(--radio-caja);
  background: var(--marco-linea);
}

.kpi {
  display: grid;
  align-content: start;
  gap: 2px;
  min-inline-size: 0;
  padding: var(--s-3);
  background: var(--marco);
  color: var(--marco-tinta);
}

.kpi-etiqueta {
  font-size: var(--text-meta);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--marco-tenue);
}

.kpi-valor {
  font-family: var(--font-display);
  font-size: var(--text-kpi);
  font-weight: 600;
  line-height: 1.05;
  letter-spacing: -0.02em;
  white-space: nowrap;
}

.kpi-unidad {
  font-family: var(--font-sans);
  font-size: 0.42em;
  font-weight: 600;
  letter-spacing: 0;
  color: var(--marco-tenue);
}

[data-testid="kpi-recurso"] .kpi-valor {
  color: var(--marco-recurso);
}

[data-testid="kpi-anual"] .kpi-valor {
  color: var(--marco-captado);
}

.kpi-pendiente {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-meta);
  font-style: italic;
  color: var(--marco-tenue);
}

.kpi-esqueleto {
  display: block;
  inline-size: 5rem;
  block-size: calc(var(--text-kpi) * 1.05);
  border-radius: var(--radio);
  background: var(--marco-linea);
  animation: latido 1.4s linear infinite alternate;
}

@keyframes latido {
  from { opacity: 0.45; }
  to { opacity: 0.9; }
}

.media {
  margin: calc(var(--s-2) * -1) 0 0;
  font-size: var(--text-meta);
  color: var(--tenue);
}

.umbral {
  display: grid;
  gap: 6px;
}

.umbral .rotulo {
  margin: 0;
}

/* Contenedor: el degradado del relleno se mide sobre la escala entera, así
   el color de cada tramo es el de la leyenda de la carta. */
.umbral-escala {
  container-type: inline-size;
  position: relative;
  block-size: 10px;
  border-radius: 5px;
  background: var(--superficie);
}

.umbral-relleno {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  border-radius: 5px;
  background: linear-gradient(to right, var(--rampa-0), var(--rampa-1), var(--rampa-2), var(--rampa-3));
  background-size: 100cqi 100%;
  transition: inline-size var(--dur-media) var(--ease-salida);
}

/* Marcas: 8,9 (Isla Fuerte) fina y 40 (umbral) gruesa, que es la que decide. */
.umbral-marca {
  position: absolute;
  inset-block: -3px;
  inline-size: 2px;
  translate: -50% 0;
  background: var(--tenue);
}

.umbral-marca--granja {
  inline-size: 3px;
  background: var(--tinta);
}

.umbral-topes {
  position: relative;
  block-size: 1.1em;
  font-size: 11px;
  color: var(--tenue);
}

.umbral-topes span {
  position: absolute;
  translate: -50% 0;
}

.umbral-topes span:first-child {
  inset-inline-start: 0;
  translate: 0 0;
}

.umbral-topes span:last-child {
  inset-inline-end: 0;
  translate: 0 0;
}

.umbral-texto {
  margin: 0;
  font-size: var(--text-meta);
  line-height: 1.45;
  color: var(--tinta);
}

.aviso {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--aviso-error-borde);
  border-radius: var(--radio);
  background: var(--aviso-error-fondo);
  font-size: var(--text-meta);
  font-weight: 600;
}

.rotulo {
  margin: 0 0 var(--s-2);
  font-family: var(--font-sans);
  font-size: var(--text-meta);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--tenue);
}

.cadena-lista {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.eslabon {
  display: grid;
  grid-template-columns: 7.5rem minmax(0, 1fr) 4.6rem 3.2rem;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--text-meta);
}

.eslabon-nombre {
  color: var(--tinta);
  white-space: nowrap;
}

.eslabon-barra {
  block-size: 10px;
  border-radius: 5px;
  background: var(--superficie);
  overflow: hidden;
}

.eslabon-relleno {
  display: block;
  block-size: 100%;
  border-radius: 5px;
  background: var(--rol-captado);
  transition: inline-size var(--dur-media) var(--ease-salida);
}

.eslabon-relleno[data-rol="recurso"] {
  background: var(--rol-mar-medio);
}

.eslabon-cifra {
  text-align: end;
  white-space: nowrap;
  color: var(--tenue);
}

.eslabon-pct {
  text-align: end;
  font-weight: 700;
}

.avisos {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: var(--s-2) var(--s-3);
  border-inline-start: 3px solid var(--aviso-borde);
  border-radius: var(--radio);
  background: var(--aviso-fondo);
  list-style: none;
  font-size: var(--text-meta);
  line-height: 1.45;
}

.avisos ul {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.avisos-tecnicos summary {
  cursor: pointer;
  font-weight: 600;
}

.avisos-tecnicos ul {
  margin-block-start: 4px;
  color: var(--tenue);
}

.avisos li {
  display: flex;
  gap: 6px;
  align-items: flex-start;
}

.viviendas {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: var(--text-meta);
  color: var(--tinta);
}

</style>
