import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true
  },
  /**
   * Sin `manualChunks` a propósito.
   *
   * Agrupar las dependencias a mano (react / mui / grilla) parecía la jugada
   * obvia para el caché del navegador, y salió al revés: rolldown metió el MUI
   * compartido dentro del trozo de la grilla, así que el arranque terminaba
   * importando de forma estática los 768 KB de `@mui/x-data-grid` que
   * justamente se querían diferir. El corte automático por ruta, con
   * `React.lazy` en `App.tsx`, hace bien el trabajo solo.
   */
})
