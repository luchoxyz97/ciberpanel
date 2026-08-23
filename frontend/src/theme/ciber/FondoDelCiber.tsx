import { Box, GlobalStyles } from '@mui/material'
import { hexA, NEON, TINTA } from './piezas'

/**
 * La escenografía: la ciudad, los resplandores, la rejilla y el grano.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ VA EN `position: fixed` Y NO EN EL `body`
 * ------------------------------------------------------------------------
 *
 * Un `background-attachment: fixed` sobre el `body` obliga al navegador a
 * REPINTAR el fondo entero en cada cuadro del desplazamiento, porque el fondo se
 * queda quieto mientras el contenido se mueve. En un teléfono eso se siente
 * como que la página se traba al hacer scroll, y en iOS directamente no está
 * soportado —el fondo salta—.
 *
 * Con una capa aparte, fija y con `pointer-events: none`, el compositor la trata
 * como una capa quieta y no la vuelve a dibujar nunca. El desplazamiento pasa a
 * costar lo mismo que sin fondo.
 *
 * ------------------------------------------------------------------------
 * Y POR QUÉ SON ELEMENTOS DE VERDAD Y NO `body::before`
 * ------------------------------------------------------------------------
 *
 * Porque con pseudoelementos NO SE VE, y cuesta un rato entender por qué.
 *
 * `CssBaseline` de MUI le pinta al `body` un `background-color` OPACO sacado del
 * tema. Un `body::before` con `z-index: -2` queda, por definición, detrás del
 * fondo de su propio padre --- o sea, detrás de ese color --- y desaparece. Desde
 * afuera se ve como que la imagen no cargó: la página abre perfecta, la foto
 * responde 200 si se la pide a mano, y la pantalla es negra.
 *
 * Con dos `<div>` fijos y `zIndex: 0`, con el contenido por encima en `zIndex:
 * 1`, no hay z-index negativo, no depende de quién pinte el `body`, y se
 * comporta igual en todos lados.
 *
 * ------------------------------------------------------------------------
 * LAS CINCO CAPAS, DE ATRÁS PARA ADELANTE
 * ------------------------------------------------------------------------
 *
 *   1. Un color plano. Es lo que se ve mientras la foto todavía no llegó, y lo
 *      que evita el destello blanco al abrir la página.
 *   2. La ciudad, oscurecida. La foto sola tiene neones muy vivos y el texto
 *      encima no se lee; el degradé de arriba la baja a ambiente.
 *   3. Dos resplandores de color, uno arriba a la izquierda y otro abajo a la
 *      derecha. Son los que dan la sensación de luz de neón fuera de cuadro.
 *   4. La rejilla, muy tenue.
 *   5. El grano, que es lo que impide que los degradés se vean escalonados.
 */
export function FondoDelCiber () {
  return (
    <>
      <GlobalStyles
        styles={{
          // El fondo del documento, para que el rebote del scroll en iOS y
          // macOS no muestre blanco al final de la página. Va en los dos: el
          // `body` es el que pinta `CssBaseline`, y el `html` es el que se ve
          // en el rebote.
          'html, body': { background: TINTA.fondo },
          // El texto de la cara del cliente no sigue al tema del panel: la ve
          // alguien que no eligió ninguno.
          '.piel-ciber': { color: TINTA.texto, position: 'relative', zIndex: 1 },
          '.piel-ciber *::-webkit-scrollbar': { width: 10, height: 10 },
          '.piel-ciber *::-webkit-scrollbar-track': { background: 'transparent' },
          '.piel-ciber *::-webkit-scrollbar-thumb': {
            background: hexA(NEON.cian, 0.22),
            borderRadius: 8,
            border: '2px solid transparent',
            backgroundClip: 'padding-box'
          },
          '.piel-ciber *::-webkit-scrollbar-thumb:hover': { background: hexA(NEON.cian, 0.4) },

          /* ---------------------------------------------------------------
           * Los controles de MUI, dentro de la piel del ciber
           *
           * Acá y no en cada pantalla, y no en el tema, por dos motivos:
           *
           *   - EN EL TEMA no puede ir porque el tema lo elige el
           *     administrador entre siete, y estas pantallas las ve un cliente
           *     que no eligió nada. El formulario de ingreso se vería de siete
           *     maneras según quién estuviera mirando.
           *   - EN CADA PANTALLA tampoco, porque son seis pantallas públicas
           *     más las del cliente, y un campo de texto que se ve distinto en
           *     «ingresar» y en «crear cuenta» se lee como dos productos.
           *
           * Sólo alcanza a lo que está adentro de `.piel-ciber`. El panel de
           * administración no lleva esa clase y no se entera de nada de esto.
           * ------------------------------------------------------------- */

          /* Campos de texto */
          '.piel-ciber .MuiOutlinedInput-root': {
            background: 'rgba(255,255,255,.03)',
            borderRadius: 10,
            color: TINTA.texto
          },
          '.piel-ciber .MuiOutlinedInput-notchedOutline': { borderColor: TINTA.borde },
          '.piel-ciber .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': {
            borderColor: hexA(NEON.cian, 0.4)
          },
          '.piel-ciber .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': {
            borderColor: NEON.cian,
            borderWidth: 1,
            boxShadow: `0 0 0 3px ${hexA(NEON.cian, 0.16)}`
          },
          '.piel-ciber .MuiInputLabel-root': { color: TINTA.textoTenue },
          '.piel-ciber .MuiInputLabel-root.Mui-focused': { color: NEON.cian },
          '.piel-ciber .MuiFormHelperText-root': { color: TINTA.textoTenue },
          /* El autocompletado de Chrome pinta el campo de amarillo con un
             `background-color` que no se puede sobrescribir. El truco conocido
             es una sombra interior enorme del color que uno quiere. */
          '.piel-ciber input:-webkit-autofill': {
            WebkitBoxShadow: '0 0 0 1000px #0d1424 inset',
            WebkitTextFillColor: TINTA.texto,
            caretColor: TINTA.texto
          },

          /* Botones llenos. Los de las pantallas del ciber ya traen su propio
             neón por `sx`; esto alcanza a los formularios públicos, que usan
             `variant="contained"` y saldrían con el azul del tema. */
          '.piel-ciber .MuiButton-contained': {
            background: `linear-gradient(180deg, ${hexA(NEON.cian, 0.96)}, ${hexA(NEON.cian, 0.72)})`,
            color: '#04070E',
            fontWeight: 800,
            boxShadow: `0 0 24px -6px ${hexA(NEON.cian, 0.8)}, inset 0 1px 0 rgba(255,255,255,.45)`
          },
          '.piel-ciber .MuiButton-contained:hover': {
            background: `linear-gradient(180deg, ${NEON.cian}, ${hexA(NEON.cian, 0.85)})`,
            boxShadow: `0 0 34px -4px ${hexA(NEON.cian, 0.95)}`
          },
          '.piel-ciber .MuiButton-contained.Mui-disabled': {
            background: hexA(NEON.cian, 0.08),
            color: TINTA.textoTenue,
            boxShadow: 'none'
          },
          '.piel-ciber .MuiButton-outlined': { borderColor: TINTA.borde, color: TINTA.texto },
          '.piel-ciber .MuiButton-text': { color: TINTA.texto },

          /* Enlaces */
          '.piel-ciber .MuiLink-root': { color: NEON.cian, textDecorationColor: hexA(NEON.cian, 0.4) },

          /* Textos y separadores */
          '.piel-ciber .MuiTypography-root.MuiTypography-body2': { color: 'inherit' },
          '.piel-ciber .MuiDivider-root': { borderColor: TINTA.borde },
          '.piel-ciber .MuiPaper-root': { backgroundImage: 'none' },

          /* Avisos: vidrio teñido en vez del bloque opaco del tema, que sobre
             la ciudad se ve como un parche pegado. */
          '.piel-ciber .MuiAlert-root': {
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            border: '1px solid',
            color: TINTA.texto
          },
          '.piel-ciber .MuiAlert-standardInfo': { background: hexA(NEON.cian, 0.1), borderColor: hexA(NEON.cian, 0.3) },
          '.piel-ciber .MuiAlert-standardSuccess': { background: hexA(NEON.verde, 0.1), borderColor: hexA(NEON.verde, 0.3) },
          '.piel-ciber .MuiAlert-standardWarning': { background: hexA(NEON.ambar, 0.1), borderColor: hexA(NEON.ambar, 0.3) },
          '.piel-ciber .MuiAlert-standardError': { background: hexA(NEON.rojo, 0.1), borderColor: hexA(NEON.rojo, 0.32) },
          // El pulso que usan el reloj y el punto de «en vivo». Definido una vez
          // acá y no en cada componente: si cada uno declara su propio
          // `@keyframes` con el mismo nombre, gana el último que se monte.
          '@keyframes ciberPulso': {
            '0%, 100%': { opacity: 1 },
            '50%': { opacity: 0.35 }
          },
          '@keyframes ciberFlotar': {
            '0%, 100%': { transform: 'translateY(0)' },
            '50%': { transform: 'translateY(-6px)' }
          },
          // Quien pidió que no se muevan las cosas, que no se muevan. No es un
          // adorno: para algunas personas una animación en bucle produce mareo.
          '@media (prefers-reduced-motion: reduce)': {
            '*': { animationDuration: '0.001ms !important', animationIterationCount: '1 !important' }
          }
        }}
      />

      {/* La ciudad y los resplandores. */}
      <Box
        aria-hidden
        sx={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          pointerEvents: 'none',
          background: [
            // Los resplandores primero: en CSS, la PRIMERA capa de `background`
            // es la de más adelante.
            `radial-gradient(58% 46% at 12% 4%, ${hexA(NEON.violeta, 0.34)} 0%, transparent 70%)`,
            `radial-gradient(52% 44% at 92% 96%, ${hexA(NEON.cian, 0.26)} 0%, transparent 72%)`,
            `radial-gradient(40% 30% at 78% 8%, ${hexA(NEON.magenta, 0.2)} 0%, transparent 70%)`,
            // El velo que baja la foto a ambiente. Más oscuro arriba y abajo,
            // que es donde viven la barra y los botones, y más liviano en el
            // medio, que es donde se quiere ver la ciudad.
            //
            // Los valores están medidos contra el texto que va encima: con .45
            // en la banda del medio, el gris tenue de las bajadas queda en 7:1
            // de contraste sobre la parte más clara de la foto. Bajarlo más se
            // ve mejor y se lee peor, y esta pantalla existe para que se lea.
            // Y un segundo velo, HORIZONTAL. El texto de la portada vive en la
            // mitad izquierda, y la foto tiene ahí un amanecer bien claro: sobre
            // eso, el gris de la bajada se vuelve ilegible. Este degradé oscurece
            // la franja donde hay letras y deja limpia la derecha, que es donde
            // se quiere ver la ciudad. Es lo mismo que hace cualquier afiche.
            'linear-gradient(90deg, rgba(5,7,15,.82) 0%, rgba(5,7,15,.62) 38%, rgba(5,7,15,.12) 66%, rgba(5,7,15,0) 100%)',
            'linear-gradient(180deg, rgba(5,7,15,.88) 0%, rgba(5,7,15,.42) 26%, rgba(5,7,15,.58) 62%, rgba(5,7,15,.94) 100%)',
            // `center 22%` y no `center`: en una pantalla alta y angosta ---o
            // sea, en un teléfono--- `cover` sobre una foto apaisada recorta una
            // franja vertical, y centrada esa franja cae en los edificios de
            // abajo. Subiéndola queda el horizonte, que es la parte que se
            // reconoce.
            'url(/arte/ciudad.jpg) center 22% / cover no-repeat',
            TINTA.fondo
          ].join(', ')
        }}
      />

      {/* La rejilla y el grano, en su propia capa: llevan `repeat` y una
          opacidad distinta de la de abajo, y una sola propiedad `background` no
          puede tener dos `background-repeat` contradictorios sin volverse
          ilegible. */}
      <Box
        aria-hidden
        sx={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          pointerEvents: 'none',
          // Baja: la rejilla tiene que INSINUARSE. A 0,45 se leía como un
          // cuadriculado sobre la foto y competía con el texto.
          opacity: 0.22,
          background: [
            'url(/arte/rejilla.png) 0 0 repeat',
            'url(/arte/grano.png) 0 0 repeat'
          ].join(', ')
        }}
      />
    </>
  )
}
