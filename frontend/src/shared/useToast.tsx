import { useState } from 'react'
import { Snackbar } from '@mui/material'

/**
 * El aviso breve de «listo, se hizo» del pie de pantalla.
 *
 * Estaba copiado en nueve pantallas: el mismo `useState<string | null>` y el
 * mismo `<Snackbar>` con las mismas props, salvo por una que usaba 4 s en vez
 * de 3 sin que hubiera razón. Devuelve la función para dispararlo y el elemento
 * para poner al final del árbol.
 *
 * Tres segundos: alcanza para leer «VM eliminada» y no lo suficiente para
 * estorbar al siguiente clic.
 */
export function useToast (duracionMs = 3000) {
  const [mensaje, setMensaje] = useState<string | null>(null)

  const toast = (
    <Snackbar
      open={Boolean(mensaje)}
      autoHideDuration={duracionMs}
      onClose={() => setMensaje(null)}
      message={mensaje}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
    />
  )

  return { setToast: setMensaje, toast }
}
