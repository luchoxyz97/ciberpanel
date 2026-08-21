import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true
  },
  build: {
    /**
     * Mapas de fuente en producción.
     *
     * No es para depurar cómodo: es lo que **la LGPL pide** por el cliente de
     * consola vendorizado (`src/vendor/spice-html5`). La licencia obliga a que
     * quien recibe el programa pueda reemplazar la biblioteca por otra versión
     * suya, y para eso tiene que poder ver qué hay adentro del trozo servido.
     * Con el mapa, el código empaquetado se vuelve a leer tal como está en el
     * repositorio.
     */
    sourcemap: true,
    rollupOptions: {
      output: {
        /**
         * El cliente de consola va en SU PROPIO trozo, por el mismo motivo: la
         * biblioteca queda separada del resto del panel y se puede sustituir sin
         * tocar nada más.
         *
         * Es la excepción a la nota de abajo, y es segura por una razón
         * concreta: `vendor/spice-html5` es una HOJA del grafo de dependencias
         * -- no importa nada del panel ni de MUI --, así que separarla no puede
         * arrastrar a nadie con ella. Lo que salió mal aquella vez fue agrupar
         * paquetes COMPARTIDOS.
         */
        manualChunks (id: string) {
          if (id.includes('/vendor/spice-html5/')) return 'consola-cliente'
          return undefined
        }
      }
    }
  },
  /**
   * Sin `manualChunks` para el resto, a propósito.
   *
   * Agrupar las dependencias a mano (react / mui / grilla) parecía la jugada
   * obvia para el caché del navegador, y salió al revés: rolldown metió el MUI
   * compartido dentro del trozo de la grilla, así que el arranque terminaba
   * importando de forma estática los 768 KB de `@mui/x-data-grid` que
   * justamente se querían diferir. El corte automático por ruta, con
   * `React.lazy` en `App.tsx`, hace bien el trabajo solo.
   */
})
