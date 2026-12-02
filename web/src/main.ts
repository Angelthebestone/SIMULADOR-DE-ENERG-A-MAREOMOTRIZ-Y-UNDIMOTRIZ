import { createApp, defineAsyncComponent } from 'vue'
import './styles/tokens.css'
import './styles/fuentes.css'
import './styles/semaforo.css'
import './styles/app.css'
import './flujo/flujo.css'
import Ver from './views/Ver.vue'
import Portada from './views/Portada.vue'
import Tecnologia from './views/Tecnologia.vue'
import OrigenDatos from './views/OrigenDatos.vue'
// MapLibre + PMTiles (~800 kB) solo se usan en el paso «Lugar»: se cargan
// aparte para que la portada y la simulación no los esperen.
const MapaView = defineAsyncComponent(() => import('./components/MapaView.vue'))
import Icono from './components/Icono.vue'
import DialogoFuentes from './components/DialogoFuentes.vue'
import Resultados from './components/Resultados.vue'
import type { SitioMapa } from './map/mapa'
import { simular, cancelar, type Params } from './api'
import {
  PARAMS_INICIALES,
  dispositivoPorDefecto,
  familiaDeDispositivo,
  type Familia,
  type Origen,
  type Paso,
  PASOS,
  SITIO_INICIAL,
} from './flujo/estado'

// Cada deploy cambia el nombre de los chunks diferidos (Three, el mapa, el
// mar). Una pestaña abierta antes del deploy pide los nombres viejos, que ya
// dan 404: el 3D se quedaba en 2D y el mapa no aparecía, sin aviso. Vite lo
// señala con `vite:preloadError`; se recarga una vez para traer el index
// nuevo. La marca evita un bucle si el chunk faltara de verdad.
window.addEventListener('vite:preloadError', () => {
  const MARCA = 'recarga-por-chunk-viejo'
  try {
    if (Date.now() - Number(sessionStorage.getItem(MARCA) || 0) < 30_000) return
    sessionStorage.setItem(MARCA, String(Date.now()))
  } catch {
    return
  }
  location.reload()
})

const CITA = `SIMULADOR DE ENERGÍA MARINA — RECURSO, CAPTURA Y COSTES
Recurso de oleaje: ERA5-Ocean vía Open-Meteo Marine (MFWAM) · Marea y corriente: Mercator SMOC vía Open-Meteo, FES2014 (Esri) y estaciones IOC
Plantas reales: Wikipedia, EMEC, Tethys (PNNL) y K-water · Captura: Falnes (2002), Babarit et al. (2012)
Medición revisada por pares de uno de los puntos de la carta: Ortega et al. (2013), Renewable Energy 57, 8,9 kW/m
Batimetría: GEBCO 2023 y GMRT Lamont-Doherty · Contorno de tierra: Natural Earth
Repositorio público con datos reproducibles.`

// La portada es la puerta de entrada: mar realista a pantalla completa, sin
// barra de pasos ni cadena de lectura. Al elegir familia se entra al flujo.
// Los pasos siguientes también van a pantalla completa: sin barra superior.
const PLANTILLA = `
  <div
    id="app"
    :class="claseModo"
    :data-sustentacion="sustentacion ? '' : null"
    style="--escala:1"
  >
    <header v-if="paso !== 1" class="barra-flujo">
      <ol class="pasos" aria-label="Pasos">
        <li v-for="p in PASOS" :key="p.id">
          <button
            type="button"
            class="paso"
            :class="{ hecho: p.id < paso || (p.id > paso && p.id <= pasoMaximo), actual: p.id === paso }"
            :aria-current="p.id === paso ? 'step' : undefined"
            :disabled="p.id > pasoMaximo"
            @click="irA(p.id)"
          >
            <span class="paso-num">{{ p.id }}</span>
            <span class="paso-nombre">{{ p.nombre }}</span>
          </button>
        </li>
      </ol>

      <p v-if="paso === 4" class="sitio-chip" data-testid="sitio-actual">
        <Icono icono="marca" tamano="sm" />
        <span>{{ origen === 'personalizado' ? 'Valores libres (sin punto en el mapa)' : nombreSitio }}</span>
      </p>

      <p v-if="offline" class="aviso-red" data-testid="aviso-offline">
        <Icono icono="offline" tamano="sm" />
        <span>sin conexión — datos locales</span>
      </p>

      <div class="acciones-barra">
        <button class="btn-barra" data-testid="abrir-fuentes" @click="abrirFuentes">
          <Icono icono="fuentes" />
          <span>Fuentes</span>
        </button>
        <button class="btn-barra" data-testid="sustentacion" @click="toggleSustentacion" :aria-pressed="sustentacion ? 'true':'false'" title="Modo presentación (Ctrl+E, ESC para salir)">
          <Icono icono="proyector" />
          <span>{{ sustentacion ? 'Proyectando 2,1×' : 'Proyectar' }}</span>
        </button>
      </div>
    </header>

    <main class="tablero flujo">
      <div class="etapa">
        <Portada v-if="paso === 1" @elegir-familia="alElegirFamilia" />

        <Tecnologia
          v-else-if="paso === 2"
          :familia="familia"
          :dispositivo="params.dispositivo"
          @elegir-tecnologia="alElegirTecnologia"
          @continuar="irA(3)"
          @volver="irA(1)"
        />

        <OrigenDatos
          v-else-if="paso === 3"
          :origen="origen"
          :params="params"
          :sitio-id="params.sitio_id"
          :sitio-nombre="nombreSitio"
          :sitio-fuente="fuenteSitio"
          :sitio-extra="sitioLibre"
          :dispositivo="params.dispositivo"
          @elegir-origen="alElegirOrigen"
          @update:params="aplicarParams"
          @seleccionar-sitio="alSeleccionarSitioMapa"
          @ir-a-simulador="alIrASimulador"
          @continuar="irA(4)"
          @volver="irA(2)"
        />

        <div v-else class="panel-simulacion">
          <div class="simulacion-escena">
            <Ver
              ref="ver"
              :params="params" :resultado="resultado" :viviendas="viviendas" :cargando="cargando" :error="error"
              @update:params="aplicarParams" @cambiar-tecnologia="irA(2)" />

            <!-- Mapa flotante: el estudiante cambia de punto sin salir de la escena. -->
            <aside class="mapa-flotante" :class="{ replegado: mapaReplegado }" aria-label="Emplazamiento">
              <div class="mapa-flotante-barra">
                <span class="mapa-flotante-titulo">Emplazamiento</span>
                <button
                  type="button"
                  class="mapa-flotante-toggle"
                  :aria-expanded="mapaReplegado ? 'false' : 'true'"
                  data-testid="alternar-mapa-mini"
                  @click="mapaReplegado = !mapaReplegado"
                >
                  <Icono :icono="mapaReplegado ? 'mapa' : 'cerrar'" tamano="sm" />
                  <span>{{ mapaReplegado ? 'Ver mapa' : 'Ocultar' }}</span>
                </button>
              </div>
              <div v-if="!mapaReplegado" class="mapa-flotante-caja">
                <MapaView
                  compacto
                  :centro="centroSitio"
                  :sitio-activo="params.sitio_id"
                  :sitio-extra="sitioLibre"
                  :dispositivo="params.dispositivo"
                  @seleccionar-sitio="alSeleccionarSitioMapa"
                  @ir-a-simulador="alSeleccionarSitioMapa" />
              </div>
            </aside>
          </div>

          <Resultados
            :params="params" :resultado="resultado" :viviendas="viviendas" :cargando="cargando" :error="error">
            <p v-if="origen === 'personalizado'" class="nota-hipotetico" data-testid="nota-hipotetico">
              Resultado hipotético: estos números se escribieron a mano y no pertenecen a ningún punto del mapa.
            </p>
          </Resultados>
        </div>
      </div>
    </main>

    <DialogoFuentes ref="dialogoFuentes" :cita="citaLarga" />
  </div>
`

const app = createApp({
  template: PLANTILLA,
  components: { Ver, Portada, Tecnologia, OrigenDatos, MapaView, Icono, DialogoFuentes, Resultados },
  data() {
    return {
      PASOS,
      sustentacion: false,
      offline: false,
      mapaReplegado: window.innerWidth < 768,
      centroSitio: null as [number, number] | null,
      paso: 1 as Paso,
      // Hasta dónde se ha llegado: la barra deja volver a cualquier paso ya
      // visitado sin obligar a recorrer otra vez los intermedios.
      pasoMaximo: 1 as Paso,
      familia: 'undimotriz' as Familia,
      origen: 'lugar' as Origen,
      resultado: null as Record<string, any> | null,
      viviendas: null as number | null,
      error: '' as string,
      cargando: false,
      // Valores del mar del último punto real: al volver de «Valores libres» a
      // «Lugar real» se recuperan, para que el nombre y las cifras coincidan.
      paramsSitio: { ...SITIO_INICIAL.absorbedor_puntual.params } as Partial<Params>,
      // Punto libre elegido en la carta: cada mapa nuevo lo vuelve a pintar.
      sitioLibre: null as SitioMapa | null,
      nombreSitio: SITIO_INICIAL.absorbedor_puntual.nombre,
      fuenteSitio: SITIO_INICIAL.absorbedor_puntual.fuente,
      params: { ...PARAMS_INICIALES } as Params,
      citaLarga: CITA,
      temporizador: 0 as unknown as ReturnType<typeof setTimeout>,
      peticion: 0,
    }
  },
  computed: {
    claseModo(): string {
      if (this.paso === 1) return 'modo-portada'
      if (this.paso === 2) return 'modo-tecnologia'
      if (this.paso === 3) return 'modo-origen'
      return 'modo-simulacion'
    },
  },
  methods: {
    irA(p: Paso) {
      this.paso = p
      if (p > this.pasoMaximo) this.pasoMaximo = p
    },
    alElegirFamilia(f: Familia) {
      this.familia = f
      this.alElegirTecnologia(dispositivoPorDefecto(f))
      this.irA(2)
    },
    alElegirTecnologia(id: string) {
      this.familia = familiaDeDispositivo(id)
      const inicio = SITIO_INICIAL[id]
      if (inicio) {
        this.centroSitio = null
        this.sitioLibre = null
        this.nombreSitio = inicio.nombre
        this.fuenteSitio = inicio.fuente
        this.paramsSitio = { ...inicio.params }
      }
      this.aplicarParams({ ...inicio?.params, dispositivo: id })
    },
    alElegirOrigen(o: Origen) {
      if (o === 'lugar' && this.origen === 'personalizado') this.aplicarParams({ ...this.paramsSitio })
      this.origen = o
    },
    aplicarParams(cambios: Partial<Params>) {
      Object.assign(this.params, cambios)
      if (cambios.dispositivo) this.familia = familiaDeDispositivo(cambios.dispositivo)
    },
    abrirFuentes() {
      ;(this.$refs.dialogoFuentes as { abrir: () => void } | undefined)?.abrir()
    },
    alSeleccionarSitioMapa(s: SitioMapa) {
      const cambios: Partial<Params> = { sitio_id: s.id }
      if (s.hm0_m) cambios.hm0_m = s.hm0_m
      if (s.te_s) cambios.te_s = s.te_s
      if (s.profundidad_m) cambios.profundidad_m = s.profundidad_m
      cambios.rango_m = s.rango_m ?? undefined
      cambios.velocidad_ms = s.velocidad_ms ?? undefined
      this.paramsSitio = { ...cambios }
      if (s.id.startsWith('punto_')) this.sitioLibre = s
      this.origen = 'lugar'
      this.centroSitio = Number.isFinite(s.lon) && Number.isFinite(s.lat) ? [s.lon, s.lat] : null
      this.nombreSitio = s.nombre || this.nombreSitio
      this.fuenteSitio = s.fuente || this.fuenteSitio
      this.aplicarParams(cambios)
    },
    alIrASimulador(s: SitioMapa) {
      this.alSeleccionarSitioMapa(s)
      this.irA(4)
      // La escena no existe hasta que Vue pinta el paso 4.
      this.$nextTick(() => (this.$refs.ver as { enfocar?: () => void } | undefined)?.enfocar?.())
    },
    async ejecutar() {
      // La boya tarda más que la turbina: una respuesta vieja no debe pisar a la nueva.
      const peticion = ++this.peticion
      this.cargando = true
      this.error = ''
      try {
        const respuesta = (await simular({ ...this.params })) as Record<string, any>
        if (peticion !== this.peticion) return
        if (respuesta?.error) this.error = String(respuesta.error)
        this.resultado = respuesta?.resultado ?? null
        const v = respuesta?.extras?.viviendas
        this.viviendas = typeof v === 'number' ? v : (v?.viviendas ?? null)
      } catch (e) {
        if (peticion === this.peticion) this.error = e instanceof Error ? e.message : 'no se pudo calcular'
      } finally {
        if (peticion === this.peticion) this.cargando = false
      }
    },
    programar() {
      clearTimeout(this.temporizador)
      this.temporizador = setTimeout(() => this.ejecutar(), 120)
    },
    toggleSustentacion() {
      this.sustentacion = !this.sustentacion
      const root = document.documentElement
      if (this.sustentacion) {
        this.mapaReplegado = true
        root.setAttribute('data-sustentacion', '')
        root.style.setProperty('--escala', '2.1')
        root.style.fontSize = 'calc(16px * 2.1)'
        window.dispatchEvent(new CustomEvent('sustentacion', { detail: { escala: 2.1 } }))
      } else {
        root.removeAttribute('data-sustentacion')
        root.style.setProperty('--escala', '1')
        root.style.fontSize = ''
        window.dispatchEvent(new CustomEvent('sustentacion', { detail: { escala: 1 } }))
      }
    },
    onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open]')) return
        if (this.sustentacion) this.toggleSustentacion()
        cancelar()
        window.dispatchEvent(new CustomEvent('cancelar'))
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        this.toggleSustentacion()
      }
    }
  },
  watch: {
    params: { handler() { this.programar() }, deep: true },
  },
  mounted() {
    this.offline = !navigator.onLine
    window.addEventListener('online', ()=> { this.offline = false })
    window.addEventListener('offline', ()=> { this.offline = true })
    window.addEventListener('keydown', this.onKey as EventListener)
    window.addEventListener('sustentacion', (e: Event)=>{
      const escala = (e as CustomEvent).detail?.escala ?? 1
      document.documentElement.style.setProperty('--map-text-size', String(12 * escala))
    })
    this.ejecutar()
  },
  beforeUnmount() {
    clearTimeout(this.temporizador)
    window.removeEventListener('keydown', this.onKey as EventListener)
  }
})

app.mount('#app')
export {}
