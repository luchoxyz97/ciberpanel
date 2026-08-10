import { useCallback, useEffect, useRef } from 'react'

import { usePublicSettings } from '../app/usePanelName'

/**
 * reCAPTCHA v3 para los cuatro formularios públicos.
 *
 * ------------------------------------------------------------------------
 * NO SE CARGA NADA SI NO HAY CAPTCHA
 * ------------------------------------------------------------------------
 *
 * La clave del sitio llega por `GET /settings/public`, la única consulta del
 * panel que funciona sin sesión. Si el backend contesta `provider: null` —o sea,
 * no hay claves en el `.env`— este hook **no inyecta el script de Google**: no
 * hay un pedido a `google.com`, no hay insignia y `ejecutar()` devuelve
 * `undefined`. El backend, del otro lado, tampoco exige el token.
 *
 * Es el mismo trato que el panel le da al SMTP: la funcionalidad se ofrece si
 * está configurada y no existe si no. Sin eso, activar el captcha sería
 * recompilar el frontend en vez de poner dos variables y reiniciar.
 *
 * ------------------------------------------------------------------------
 * UN TOKEN POR ENVÍO, PEDIDO EN EL SUBMIT
 * ------------------------------------------------------------------------
 *
 * Los tokens de v3 **duran dos minutos y son de un solo uso**. Pedirlos al
 * montar el formulario —que es lo obvio— los deja vencidos para cualquiera que
 * tarde en escribir su contraseña, y el error que ve es «no pudimos verificar
 * que no seas un robot» sobre credenciales correctas: imposible de diagnosticar
 * desde el otro lado.
 *
 * Por eso `ejecutar(action)` se llama DENTRO del submit, justo antes del pedido.
 *
 * ------------------------------------------------------------------------
 * LA INSIGNIA
 * ------------------------------------------------------------------------
 *
 * Se oculta con el `GlobalStyles` de `PublicLayout`, que es lo que Google permite
 * siempre que la atribución aparezca en el formulario. Esa leyenda es
 * `auth.captcha.notice` y la pone el mismo `PublicLayout`; sin ella, esconder la
 * insignia incumple sus términos.
 *
 * Decía `index.css` y ese archivo no existe —nunca existió—, así que hasta que el
 * login se mudó a `PublicLayout` era la única pantalla con captcha donde la
 * insignia quedaba a la vista y sin atribución al lado.
 */

declare global {
  interface Window {
    grecaptcha?: {
      ready: (cb: () => void) => void
      execute: (siteKey: string, opts: { action: string }) => Promise<string>
    }
  }
}

const SCRIPT_ID = 'recaptcha-v3'

/** Inyecta el script una sola vez por documento y resuelve cuando está listo. */
function cargar (siteKey: string): Promise<void> {
  const existente = document.getElementById(SCRIPT_ID)
  if (existente) return Promise.resolve()

  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.id = SCRIPT_ID
    s.src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey)}`
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('no se pudo cargar reCAPTCHA'))
    document.head.appendChild(s)
  })
}

export function useRecaptcha () {
  const settings = usePublicSettings()
  const siteKey = settings.data?.captcha?.provider === 'recaptcha'
    ? settings.data.captcha.site_key
    : null

  const cargando = useRef<Promise<void> | null>(null)

  // Se precarga apenas se sabe la clave, aunque el token se pida recién en el
  // submit: bajar el script de Google tarda, y hacerlo al apretar «Entrar»
  // sumaría esa espera al login.
  useEffect(() => {
    if (!siteKey || cargando.current) return
    cargando.current = cargar(siteKey).catch(() => {})
  }, [siteKey])

  /**
   * Devuelve el token, o `undefined` si no hay captcha configurado.
   *
   * Si Google no responde, `undefined` también: el pedido sale sin token y lo
   * rechaza el backend con un mensaje que el usuario entiende. Reventar acá
   * dejaría el formulario colgado sin decir nada.
   */
  const ejecutar = useCallback(async (action: string): Promise<string | undefined> => {
    if (!siteKey) return undefined
    try {
      await (cargando.current ?? cargar(siteKey))
      const grecaptcha = window.grecaptcha
      if (!grecaptcha) return undefined
      await new Promise<void>((resolve) => grecaptcha.ready(resolve))
      return await grecaptcha.execute(siteKey, { action })
    } catch {
      return undefined
    }
  }, [siteKey])

  return { activo: Boolean(siteKey), ejecutar }
}
