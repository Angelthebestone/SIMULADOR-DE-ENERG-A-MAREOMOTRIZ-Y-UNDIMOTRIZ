<template>
  <section class="origen" aria-labelledby="titulo-origen" data-testid="vista-origen">
    <!-- El mismo mar de la portada y del paso 2: el flujo no cambia de mundo. -->
    <div ref="marRef" class="mar-realista" aria-hidden="true"></div>
    <div class="velo" aria-hidden="true"></div>

    <header class="origen-cabecera">
      <div class="origen-texto">
        <p class="marca">Origen de datos</p>
        <h1 id="titulo-origen">Elige el origen de los datos</h1>
        <p class="bajada">
          Solo un camino sigue: un punto con datos medidos o unos valores libres para jugar.
        </p>
      </div>

      <div class="caminos" role="group" aria-label="Caminos de datos">
        <button
          type="button"
          class="camino"
          :class="{ activo: origen === 'lugar' }"
          :aria-pressed="origen === 'lugar' ? 'true' : 'false'"
          data-testid="origen-lugar"
          @click="emit('elegir-origen', 'lugar')"
        >
          <span class="camino-nombre">Lugar real</span>
          <span class="camino-detalle">Punto en el mapa con datos del mar</span>
        </button>
        <button
          type="button"
          class="camino"
          :class="{ activo: origen === 'personalizado' }"
          :aria-pressed="origen === 'personalizado' ? 'true' : 'false'"
          data-testid="origen-personalizado"
          @click="emit('elegir-origen', 'personalizado')"
        >
          <span class="camino-nombre">Valores libres</span>
          <span class="camino-detalle">Números a mano sin punto en el mapa</span>
        </button>
      </div>

      <div class="navegacion">
        <button type="button" class="btn-atras" data-testid="volver-tecnologia" @click="emit('volver')">
          Volver a tecnología
        </button>
        <button type="button" class="btn-seguir" data-testid="seguir-simulacion" @click="emit('continuar')">
          Seguir a la simulación
        </button>
      </div>
    </header>

    <div v-if="origen === 'lugar'" class="panel-lugar">
      <p class="fuente-linea" data-testid="origen-fuente">
        <template v-if="sitioNombre">
          Punto: {{ sitioNombre }} · Fuente: {{ sitioFuente || 'ver ficha del mapa' }}
        </template>
        <template v-else>
          Elige un punto en el mapa; la ficha muestra de dónde sale cada cifra.
        </template>
      </p>
      <div class="mapa-caja">
        <MapaView
          :sitio-activo="sitioId"
          :sitio-extra="sitioExtra"
          :dispositivo="dispositivo"
          @seleccionar-sitio="alSeleccionarSitio"
          @ir-a-simulador="alIrASimulador"
        />
      </div>
    </div>

    <div v-else class="panel-libre">
      <div class="tarjeta-libre">
        <h2>Escribe tu propio mar</h2>
        <p class="explica">
          Útil para preguntarse «¿y si…?»: prueba un oleaje o una marea que no está en el mapa y
          mira cómo responde el dispositivo.
        </p>
        <div class="campos">
          <label v-for="c in camposLibres" :key="c.clave" class="campo" :class="{ invalido: invalidos[c.clave] }">
            <span class="campo-nombre">{{ c.nombre }}</span>
            <span class="campo-caja">
              <input
                type="number"
                inputmode="decimal"
                :value="valorDe(c.clave)"
                :min="c.min"
                :max="c.max"
                :step="c.paso"
                :aria-label="c.nombre + ' en ' + c.unidad"
                :aria-invalid="invalidos[c.clave] ? 'true' : 'false'"
                :aria-describedby="'rango-' + c.clave"
                :data-testid="c.testid"
                @input="alCambiarNumero(c, $event)"
                @change="alConfirmarNumero(c, $event)"
              />
              <span class="campo-unidad">{{ c.unidad }}</span>
            </span>
            <span :id="'rango-' + c.clave" class="campo-rango" :role="invalidos[c.clave] ? 'alert' : undefined">
              <template v-if="invalidos[c.clave]">Fuera de rango: </template>entre {{ formatearNumero(c.min, c.dec) }} y {{ formatearNumero(c.max, c.dec) }} {{ c.unidad }}
            </span>
          </label>
        </div>
        <p class="aviso-hipotetico" data-testid="aviso-hipotetico" role="note">
          El resultado será hipotético: al no venir de un punto del mapa no tiene fuente ni fecha
          y no representa ningún lugar.
        </p>
        <button type="button" class="btn-simular-libre" @click="emit('continuar')">
          Simular con estos valores
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
// El mapa (MapLibre) va en su propio chunk; ver main.ts.
const MapaView = defineAsyncComponent(() => import('../components/MapaView.vue'))
import { montarMar } from '../components/marDiferido'
import { formatearNumero } from '../utils/formato'
import type { Params } from '../api'
import type { SitioMapa } from '../map/mapa'
import type { Origen } from '../flujo/estado'

const props = defineProps<{
  origen: Origen
  params: Params
  sitioId: string
  sitioNombre: string
  sitioFuente: string
  dispositivo?: string
  /** Punto libre elegido antes en el mapa: la carta nueva lo vuelve a mostrar. */
  sitioExtra?: SitioMapa | null
}>()

const emit = defineEmits<{
  (e: 'elegir-origen', o: Origen): void
  (e: 'update:params', v: Partial<Params>): void
  (e: 'seleccionar-sitio', s: SitioMapa): void
  (e: 'ir-a-simulador', s: SitioMapa): void
  (e: 'continuar'): void
  (e: 'volver'): void
}>()

type ClaveLibre = 'hm0_m' | 'te_s' | 'profundidad_m' | 'velocidad_ms' | 'rango_m'
type CampoLibre = { clave: ClaveLibre; nombre: string; unidad: string; min: number; max: number; paso: number; dec: number; testid: string }

// Cada obra pide solo las variables del mar que la mueven: la boya el oleaje,
// la turbina la corriente y el dique el rango de marea.
const CAMPOS: Record<ClaveLibre, CampoLibre> = {
  hm0_m: { clave: 'hm0_m', nombre: 'Altura de ola Hm0', unidad: 'm', min: 0.5, max: 4, paso: 0.1, dec: 1, testid: 'libre-hm0' },
  te_s: { clave: 'te_s', nombre: 'Periodo Te', unidad: 's', min: 4, max: 12, paso: 0.1, dec: 0, testid: 'libre-te' },
  velocidad_ms: { clave: 'velocidad_ms', nombre: 'Velocidad de corriente', unidad: 'm/s', min: 0, max: 5, paso: 0.1, dec: 0, testid: 'libre-velocidad' },
  rango_m: { clave: 'rango_m', nombre: 'Rango de marea', unidad: 'm', min: 0, max: 15, paso: 0.1, dec: 0, testid: 'libre-rango' },
  profundidad_m: { clave: 'profundidad_m', nombre: 'Profundidad', unidad: 'm', min: 10, max: 80, paso: 1, dec: 0, testid: 'libre-profundidad' },
}

// La turbina y el dique no usan la profundidad en el cálculo (ver
// ControlesFisicos): pedirla sería un campo muerto.
const POR_DISPOSITIVO: Record<string, ClaveLibre[]> = {
  absorbedor_puntual: ['hm0_m', 'te_s', 'profundidad_m'],
  turbina_corriente: ['velocidad_ms'],
  embalse: ['rango_m'],
}

const camposLibres = computed(() => (POR_DISPOSITIVO[props.dispositivo ?? ''] ?? POR_DISPOSITIVO.absorbedor_puntual).map((k: ClaveLibre) => CAMPOS[k]))

function valorDe(clave: ClaveLibre): number | undefined {
  return props.params[clave]
}

/** Campos con un número que no vale todavía (vacío o fuera de rango). */
const invalidos = reactive<Partial<Record<ClaveLibre, boolean>>>({})

function leer(el: HTMLInputElement): number {
  // Un campo vacío no es 0: `Number('')` lo sería y lanzaría una simulación
  // con ola nula mientras el estudiante aún escribe.
  const texto = String(el.value).trim().replace(',', '.')
  return texto === '' ? NaN : Number(texto)
}

/** Mientras se escribe solo se calcula con valores dentro del rango. */
function alCambiarNumero(c: CampoLibre, evento: Event) {
  const el = evento.target as HTMLInputElement | null
  if (!el) return
  const v = leer(el)
  const valido = Number.isFinite(v) && v >= c.min && v <= c.max
  invalidos[c.clave] = !valido
  if (valido) emit('update:params', { [c.clave]: v } as Partial<Params>)
}

/** Al salir del campo, lo que no vale se lleva al tope más cercano. */
function alConfirmarNumero(c: CampoLibre, evento: Event) {
  const el = evento.target as HTMLInputElement | null
  if (!el) return
  const v = leer(el)
  const actual = props.params[c.clave]
  const corregido = Number.isFinite(v) ? Math.min(c.max, Math.max(c.min, v)) : (actual ?? c.min)
  invalidos[c.clave] = false
  el.value = String(corregido)
  if (corregido !== actual) emit('update:params', { [c.clave]: corregido } as Partial<Params>)
}

const marRef = ref<HTMLElement | null>(null)
let desmontarMar: (() => void) | null = null

onMounted(() => {
  // Sin WebGL queda el degradado de respaldo de la sección.
  if (marRef.value) desmontarMar = montarMar(marRef.value)
})

onBeforeUnmount(() => {
  desmontarMar?.()
  desmontarMar = null
})

function alSeleccionarSitio(s: SitioMapa) {
  emit('seleccionar-sitio', s)
}

function alIrASimulador(s: SitioMapa) {
  emit('ir-a-simulador', s)
}
</script>

<style scoped>
.origen {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  inline-size: 100%;
  block-size: 100%;
  min-block-size: 0;
  overflow: hidden;
  /* Respaldo si WebGL no arranca: el mismo degradado de la portada. */
  background: linear-gradient(
    180deg,
    oklch(0.78 0.06 220) 0%,
    oklch(0.55 0.09 210) 28%,
    oklch(0.38 0.08 200) 52%,
    oklch(0.28 0.05 200) 100%
  );
}

.mar-realista,
.velo {
  position: absolute;
  inset: 0;
  z-index: -1;
}

.mar-realista :deep(canvas) {
  display: block;
  inline-size: 100%;
  block-size: 100%;
}

/* Más oscuro que en la portada: aquí encima hay texto pequeño y un mapa. */
.velo {
  pointer-events: none;
  background: linear-gradient(
    180deg,
    oklch(0.12 0.03 240 / 0.6) 0%,
    oklch(0.12 0.03 240 / 0.32) 45%,
    oklch(0.08 0.02 240 / 0.45) 100%
  );
}

.origen-cabecera {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--s-3) var(--s-4);
  padding: var(--s-4) var(--s-4) var(--s-3);
  color: var(--marco-tinta);
  text-shadow: 0 1px 10px oklch(0.1 0.02 240 / 0.6);
}

.origen-texto {
  display: grid;
  gap: 2px;
  min-inline-size: 14rem;
  flex: 1 1 16rem;
}

.marca {
  margin: 0;
  font-size: var(--text-meta);
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--marco-tinta);
  opacity: 0.85;
}

.origen h1 {
  margin: 0;
  font-size: clamp(1.4rem, 2.4vw, var(--text-nivel));
  letter-spacing: -0.01em;
  color: var(--marco-tinta);
}

.bajada {
  margin: 0;
  color: var(--marco-tinta);
  opacity: 0.88;
  font-size: var(--text-meta);
}

.caminos {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}

/* Mismo cristal que las tarjetas de la portada y del paso 2. */
.camino {
  display: grid;
  gap: 2px;
  justify-items: start;
  text-align: start;
  padding: var(--s-2) var(--s-3);
  border: 1px solid oklch(1 0 0 / 0.28);
  border-radius: var(--radio-caja);
  background: oklch(0.18 0.03 230 / 0.6);
  color: var(--marco-tinta);
  text-shadow: none;
  cursor: pointer;
  backdrop-filter: blur(12px) saturate(1.15);
  transition:
    background-color var(--dur-rapida) var(--ease-salida),
    border-color var(--dur-rapida) var(--ease-salida);
}

.camino:hover {
  border-color: oklch(1 0 0 / 0.55);
  background: oklch(0.2 0.035 230 / 0.78);
}

.camino.activo {
  border-color: var(--marco-captado);
  background: oklch(0.22 0.04 200 / 0.82);
  box-shadow: inset 0 0 0 1px oklch(0.85 0.17 118 / 0.55);
}

.camino-nombre {
  font-weight: 700;
  font-size: var(--text-meta);
}

.camino.activo .camino-nombre {
  color: var(--marco-captado);
}

.camino-detalle {
  font-size: 11px;
  color: var(--marco-tenue);
}

.navegacion {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
  margin-inline-start: auto;
}

.btn-atras,
.btn-seguir {
  padding: var(--s-2) var(--s-4);
  border-radius: var(--radio);
  font-weight: 600;
  font-size: var(--text-meta);
  text-shadow: none;
  cursor: pointer;
}

.btn-atras {
  border: 1px solid oklch(1 0 0 / 0.4);
  background: oklch(0.18 0.03 230 / 0.55);
  color: var(--marco-tinta);
  backdrop-filter: blur(10px);
}

.btn-atras:hover {
  border-color: oklch(1 0 0 / 0.7);
}

/* Acción principal del flujo: el lima de marca, igual que en el paso 2. */
.btn-seguir {
  border: 1px solid var(--marco-captado);
  background: var(--marco-captado);
  color: var(--marco);
}

.btn-seguir:hover {
  filter: brightness(1.08);
}

/* El mapa va enmarcado sobre el mar, como una carta sobre la mesa. */
.panel-lugar {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-block-size: 0;
  padding: 0 var(--s-4) var(--s-4);
}

.fuente-linea {
  position: absolute;
  z-index: 2;
  inset-block-start: var(--s-2);
  inset-inline-start: 50%;
  translate: -50% 0;
  margin: 0;
  max-inline-size: min(36rem, calc(100% - 9rem));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: var(--s-1) var(--s-3);
  border-radius: 999px;
  background: oklch(1 0 0 / 0.9);
  backdrop-filter: blur(6px);
  box-shadow: var(--sombra-caja);
  font-size: var(--text-meta);
  color: var(--tinta);
  pointer-events: none;
}

.mapa-caja {
  flex: 1 1 auto;
  min-block-size: 0;
  overflow: hidden;
  border: 1px solid oklch(1 0 0 / 0.22);
  border-radius: var(--radio-escena);
  background: var(--lienzo);
  box-shadow: var(--sombra-escena);
}

.panel-libre {
  flex: 1 1 auto;
  display: grid;
  place-items: safe center;
  padding: var(--s-4);
  overflow: auto;
  color: var(--tinta);
}

.tarjeta-libre {
  display: grid;
  gap: var(--s-4);
  inline-size: min(40rem, 100%);
  padding: var(--s-6);
  border: 1px solid oklch(1 0 0 / 0.4);
  border-radius: var(--radio-escena);
  background: oklch(0.988 0.003 106 / 0.94);
  backdrop-filter: blur(16px);
  box-shadow: var(--sombra-escena);
}

.tarjeta-libre h2 {
  margin: 0;
  font-size: var(--text-nivel);
}

.explica {
  margin: 0;
  color: var(--tenue);
}

.campos {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: var(--s-3);
}

.campo {
  display: grid;
  gap: 6px;
}

.campo-nombre {
  font-size: var(--text-meta);
  font-weight: 700;
  color: var(--tinta);
}

.campo-caja {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  padding-inline-end: var(--s-3);
  border: 1px solid var(--borde);
  border-radius: var(--radio);
  background: var(--lienzo);
  transition:
    border-color var(--dur-rapida) var(--ease-salida),
    box-shadow var(--dur-rapida) var(--ease-salida);
}

.campo-caja:hover {
  border-color: var(--tenue);
}

.campo-caja:focus-within {
  border-color: var(--foco);
  box-shadow: 0 0 0 3px var(--acento-suave);
}

.campo.invalido .campo-caja {
  border-color: var(--aviso-error-borde);
  box-shadow: 0 0 0 3px var(--aviso-error-fondo);
}

.campo-caja input {
  flex: 1;
  min-inline-size: 0;
  padding: var(--s-2) var(--s-3);
  border: none;
  background: transparent;
  color: var(--tinta);
  font-family: var(--font-display);
  font-size: var(--text-seccion);
  font-weight: 600;
  outline: none;
}

.campo-unidad {
  font-size: var(--text-meta);
  font-weight: 600;
  color: var(--tenue);
}

.campo-rango {
  font-size: 11px;
  color: var(--tenue);
}

.campo.invalido .campo-rango {
  color: var(--aviso-error-borde);
  font-weight: 600;
}

.aviso-hipotetico {
  margin: 0;
  padding: var(--s-2) var(--s-3);
  border-radius: var(--radio);
  border-inline-start: 3px solid var(--conf-pendiente);
  background: var(--aviso-fondo);
  font-size: var(--text-meta);
}

.btn-simular-libre {
  justify-self: start;
  padding: var(--s-2) var(--s-4);
  border: none;
  border-radius: var(--radio);
  background: var(--rol-mar-profundo);
  color: var(--marco-tinta);
  font-weight: 700;
  cursor: pointer;
  transition: background-color var(--dur-rapida) var(--ease-salida);
}

.btn-simular-libre:hover {
  background: var(--rol-mar-medio);
}

.origen :focus-visible {
  outline: 2px solid var(--foco);
  outline-offset: 2px;
  border-radius: 4px;
}

/* Sobre el mar oscuro el verde de foco no se ve: lima de marca. */
.origen-cabecera :focus-visible {
  outline-color: var(--marco-captado);
}

/* El anillo del foco lo pinta la caja (:focus-within), no el input dentro. */
.campo-caja input:focus-visible {
  outline: none;
}

@media (width <= 48rem) {
  .origen-cabecera {
    padding: var(--s-3);
  }

  /* Lado a lado: apilados se comían media pantalla y el mapa quedaba mínimo. */
  .caminos,
  .navegacion {
    display: grid;
    grid-template-columns: 1fr 1fr;
    inline-size: 100%;
  }

  .navegacion {
    margin-inline-start: 0;
  }

  .panel-lugar {
    padding: 0 var(--s-2) var(--s-2);
  }

  .tarjeta-libre {
    padding: var(--s-4);
  }
}
</style>
