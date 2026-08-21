import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, IconButton, Stack, Typography } from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import KeyboardIcon from '@mui/icons-material/KeyboardOutlined'
import { vmsApi } from '../../api/endpoints'
import type { Sesion } from '../../api/ciber'

/**
 * El usuario y la contraseña de la máquina.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ HAY UN BOTÓN DE «ESCRIBIRLA» Y NO ALCANZA CON COPIAR
 * ------------------------------------------------------------------------
 *
 * Copiar deja el texto en el portapapeles del NAVEGADOR, y la contraseña hay que
 * tipearla ADENTRO del huésped, donde ese portapapeles no llega. En una
 * computadora se resuelve tecleando; en un teléfono, con el teclado en pantalla
 * sobre la consola, es donde la gente abandona.
 *
 * «Escribirla» manda las pulsaciones por `virsh send-key` — el mismo camino que
 * ya usa el armado de plantillas —, o sea por debajo de la red y del agente: le
 * teclea la contraseña a la máquina como si alguien la estuviera escribiendo.
 *
 * Se dejan los dos botones porque resuelven cosas distintas: copiar sirve para
 * pegarla en otro lado (un papel, un mensaje), escribirla sirve para entrar.
 */
export function Credenciales ({ sesion }: { sesion: Sesion }) {
  const [copiado, setCopiado] = useState(false)
  const [escribiendo, setEscribiendo] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)

  if (!sesion.password) return null

  async function escribir () {
    setEscribiendo(true)
    setAviso(null)
    try {
      await vmsApi.type(sesion.vm_id!, { text: sesion.password! })
      setAviso('Escrita. Si no apareció, tocá primero el casillero de contraseña en la pantalla.')
    } catch {
      // No se dice «error»: el caso normal es que el foco no esté en el campo,
      // y mandar a alguien a reportar un problema que se arregla tocando la
      // pantalla es peor que no decir nada.
      setAviso('No se pudo escribir. Abrí la pantalla, tocá el casillero y probá otra vez.')
    } finally {
      setEscribiendo(false)
    }
  }

  return (
    <Card variant="outlined" sx={{ borderRadius: 3 }}>
      <CardContent>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>Para entrar a la compu</Typography>

        <Stack spacing={1}>
          <Dato etiqueta="Usuario" valor={sesion.usuario || ''} />
          <Box>
            <Typography variant="caption" color="text.secondary">Contraseña</Typography>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Typography component="code" sx={{ fontSize: 18, letterSpacing: 0.5 }}>
                {sesion.password}
              </Typography>
              <IconButton
                size="small"
                onClick={() => {
                  navigator.clipboard.writeText(sesion.password!).then(() => setCopiado(true)).catch(() => {})
                }}
              >
                <ContentCopyIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Stack>
            {copiado && <Typography variant="caption" color="success.main">Copiada</Typography>}
          </Box>
        </Stack>

        <Button
          fullWidth variant="outlined" startIcon={<KeyboardIcon />}
          disabled={escribiendo} onClick={escribir} sx={{ mt: 2, borderRadius: 2 }}
        >
          {escribiendo ? 'Escribiendo…' : 'Escribirla en la compu'}
        </Button>

        {aviso && <Alert severity="info" sx={{ mt: 1 }}>{aviso}</Alert>}
      </CardContent>
    </Card>
  )
}

function Dato ({ etiqueta, valor }: { etiqueta: string, valor: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">{etiqueta}</Typography>
      <Typography component="code" sx={{ display: 'block', fontSize: 18 }}>{valor}</Typography>
    </Box>
  )
}
