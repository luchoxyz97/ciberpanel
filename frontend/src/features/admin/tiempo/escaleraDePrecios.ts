/**
 * Los paquetes que nadie compraría nunca, y por qué.
 *
 * Una lista de precios tiene que cumplir dos reglas, y las dos se rompen sin
 * que nada avise:
 *
 *   1. **Más tiempo, más plata.** Si el de dos horas sale menos que el de una,
 *      el de una desaparece: nadie paga más por menos.
 *   2. **Ningún paquete se arma más barato con otros.** Si dos de dos horas dan
 *      cuatro horas por menos de lo que sale el de tres, el de tres desaparece
 *      también — el saldo se acumula, así que comprar dos chicos es una
 *      alternativa real y no un truco.
 *
 * Las dos ya pasaron acá, en producción, con precios cargados a mano. Un
 * paquete invendible no da error ni rompe nada: simplemente ocupa un lugar en
 * la pantalla del cliente y no se vende nunca, que es la clase de falla que no
 * se descubre mirando logs.
 *
 * Devuelve, para cada bloque roto, con qué se le gana. Es pura a propósito:
 * se prueba sin montar la tabla.
 */
export function paquetesQueNadieCompraria (bloques: Array<{ nombre: string, minutos: number, precio: number }>) {
  const rotos: Array<{ nombre: string, como: string, precio: number }> = []
  for (const p of bloques) {
    let mejor: { como: string, precio: number } | null = null
    // Hasta tres paquetes: más que eso ya no es una alternativa que alguien
    // evalúe en la pantalla de compra, es un ejercicio de aritmética.
    for (const a of bloques) {
      for (const b of [null, ...bloques]) {
        for (const c of [null, ...bloques]) {
          const items = [a, b, c].filter(Boolean) as typeof bloques
          if (items.length === 1 && items[0] === p) continue
          const min = items.reduce((n, x) => n + x.minutos, 0)
          const pre = items.reduce((n, x) => n + x.precio, 0)
          if (min >= p.minutos && pre < p.precio && (!mejor || pre < mejor.precio)) {
            mejor = { como: items.map((x) => x.nombre).join(' + '), precio: pre }
          }
        }
      }
    }
    if (mejor) rotos.push({ nombre: p.nombre, ...mejor })
  }
  return rotos
}
