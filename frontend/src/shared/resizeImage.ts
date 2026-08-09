/**
 * Redimensiona una imagen en el navegador, antes de subirla.
 *
 * Es lo que permite que la foto de perfil y los adjuntos viajen como data-URL
 * dentro del JSON: un WebP de 256×256 pesa 15-25 KB, o sea un 3 % del límite de
 * 1 MB que ya tienen `express.json()` y nginx. Sin esto habría que agregar
 * multipart al cliente —duplicando el reintento 401→refresh que hoy vive en un
 * solo lugar— y tocar `client_max_body_size` en un vhost que vive fuera del
 * repositorio, donde la próxima reinstalación lo perdería.
 *
 * De paso normaliza: nadie sube un PNG de 8 megapíxeles que después haya que
 * escalar en cada render.
 */

export interface OpcionesResize {
  /** Lado del cuadrado de salida. Solo para `recorteCuadrado`. */
  lado?: number
  /** Lado mayor de salida, conservando la proporción. */
  ladoMayor?: number
  /** Se recorta al centro para que quede cuadrada. */
  recorteCuadrado?: boolean
  calidad?: number
  /** Si el resultado supera esto, se reintenta con menos calidad. */
  maxBytes?: number
}

export class ImagenInvalida extends Error {
  constructor (public motivo: 'no-imagen' | 'demasiado-grande' | 'no-procesable') {
    super(motivo)
    this.name = 'ImagenInvalida'
  }
}

/** 10 MB. Se rechaza ANTES de decodificar: un JPEG de 100 MP tumba la pestaña. */
const MAX_ARCHIVO_ORIGEN = 10 * 1024 * 1024

async function aBitmap (file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file)
  }
  // Respaldo para navegadores viejos.
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new ImagenInvalida('no-procesable')) }
    img.src = url
  })
}

function aBlob (canvas: HTMLCanvasElement, tipo: string, calidad: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, tipo, calidad))
}

function aDataUrl (blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result))
    fr.onerror = () => reject(new ImagenInvalida('no-procesable'))
    fr.readAsDataURL(blob)
  })
}

export async function redimensionar (file: File, opts: OpcionesResize = {}): Promise<string> {
  const {
    lado = 256,
    ladoMayor,
    recorteCuadrado = true,
    calidad = 0.85,
    maxBytes = 200 * 1024
  } = opts

  if (!file.type.startsWith('image/')) throw new ImagenInvalida('no-imagen')
  if (file.size > MAX_ARCHIVO_ORIGEN) throw new ImagenInvalida('demasiado-grande')

  const bitmap = await aBitmap(file)
  const anchoOrig = 'width' in bitmap ? bitmap.width : 0
  const altoOrig = 'height' in bitmap ? bitmap.height : 0
  if (!anchoOrig || !altoOrig) throw new ImagenInvalida('no-procesable')

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new ImagenInvalida('no-procesable')
  ctx.imageSmoothingQuality = 'high'

  if (recorteCuadrado) {
    // Recorte centrado por el lado corto: una foto apaisada no queda deformada.
    const corte = Math.min(anchoOrig, altoOrig)
    const sx = (anchoOrig - corte) / 2
    const sy = (altoOrig - corte) / 2
    canvas.width = lado
    canvas.height = lado
    ctx.drawImage(bitmap as CanvasImageSource, sx, sy, corte, corte, 0, 0, lado, lado)
  } else {
    const objetivo = ladoMayor || 1600
    const escala = Math.min(1, objetivo / Math.max(anchoOrig, altoOrig))
    canvas.width = Math.max(1, Math.round(anchoOrig * escala))
    canvas.height = Math.max(1, Math.round(altoOrig * escala))
    ctx.drawImage(bitmap as CanvasImageSource, 0, 0, canvas.width, canvas.height)
  }

  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close()

  // WebP primero; si el navegador no lo produce (Safari viejo), JPEG. Se
  // comprueba el `type` del blob y no solo que exista: algunos navegadores
  // devuelven un PNG cuando no conocen el formato pedido, y entonces el archivo
  // pesa mucho más de lo previsto sin que nada avise.
  let blob = await aBlob(canvas, 'image/webp', calidad)
  if (!blob || blob.type !== 'image/webp') blob = await aBlob(canvas, 'image/jpeg', calidad)
  if (!blob) throw new ImagenInvalida('no-procesable')

  // Imagen patológica (mucho ruido, muy poca compresión): se baja la calidad
  // antes de rendirse. El límite del servidor es duro.
  for (const q of [0.7, 0.55, 0.4]) {
    if (blob.size <= maxBytes) break
    const reintento = await aBlob(canvas, blob.type, q)
    if (reintento) blob = reintento
  }

  if (blob.size > maxBytes) throw new ImagenInvalida('demasiado-grande')

  return aDataUrl(blob)
}

/** Foto de perfil: cuadrada de 256. */
export function redimensionarAvatar (file: File): Promise<string> {
  return redimensionar(file, { lado: 256, recorteCuadrado: true, maxBytes: 200 * 1024 })
}

/** Captura para un ticket: conserva la proporción, hasta 1600 px de lado mayor. */
export function redimensionarCaptura (file: File): Promise<string> {
  return redimensionar(file, { ladoMayor: 1600, recorteCuadrado: false, calidad: 0.82, maxBytes: 200 * 1024 })
}
