// El mar WebGL de la portada, Tecnología y Lugar usa Three.js (~600 kB). Se
// carga aparte: la vista pinta al instante su degradado CSS de respaldo y el
// mar aparece encima en cuanto llega el chunk, sin bloquear el arranque.
import type { MarRealista } from "./MarRealista";

let modulo: Promise<typeof import("./MarRealista")> | null = null;

/** Monta el mar en `contenedor` cuando Three está listo. Devuelve la función
 *  que lo desmonta (también si se llama antes de que termine la carga). */
export function montarMar(contenedor: HTMLElement): () => void {
  let mar: MarRealista | null = null;
  let vivo = true;
  modulo ??= import("./MarRealista");
  modulo
    .then(({ MarRealista: Mar }) => {
      if (!vivo || !contenedor.isConnected) return;
      try {
        mar = new Mar(contenedor);
        mar.arrancar();
      } catch {
        // Sin WebGL queda el degradado CSS del contenedor.
        mar = null;
      }
    })
    .catch(() => {
      modulo = null;
    });
  return () => {
    vivo = false;
    mar?.detener();
    mar = null;
  };
}
