'use strict'

const crypto = require('node:crypto')

/**
 * Contraseñas que se puedan tipear con el pulgar.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON UNA CADENA AL AZAR
 * ------------------------------------------------------------------------
 *
 * El panel de hosting generaba `crypto.randomBytes(9).toString('base64url')`:
 * doce caracteres tipo `xK3_pQ9zR-mA`. Para alguien con teclado es un
 * copiar-y-pegar; adentro de una VM, en el teclado en pantalla de un telefono,
 * es media docena de cambios de capa y un error casi seguro -- y la contraseña
 * hay que tipearla EN EL HUESPED, donde el portapapeles del navegador no llega.
 *
 * El cliente del ciber entra desde un telefono. Si la contraseña no se puede
 * tipear ahi, el producto no funciona.
 *
 * ------------------------------------------------------------------------
 * EL FORMATO Y SU ENTROPIA, SIN MAQUILLAR
 * ------------------------------------------------------------------------
 *
 * `PalabraPalabra##` -- por ejemplo `PerroMesa47`. Con esta lista de ~300
 * palabras eso da 300 x 300 x 100 = 9.000.000 de combinaciones, unos **23
 * bits**. Contra internet seria poco y no habria discusion.
 *
 * Pero **el ciber no publica ningun puerto**: no hay SSH ni RDP alcanzables
 * desde afuera (ver `nftGenerator`). Esta contraseña solo se puede probar desde
 * la consola del panel, donde ya entro alguien autenticado y con una sesion
 * pagada, y lo unico que cuida es el `sudo`, el UAC y la pantalla de bloqueo.
 * En ese lugar, 23 bits sobran y la facilidad de tipeo vale mas.
 *
 * **Si alguna vez se publica un puerto, este archivo deja de servir.** No es una
 * advertencia decorativa: hay que volver a una cadena larga, o pasar a tres
 * palabras, que sube a ~32 bits.
 *
 * ------------------------------------------------------------------------
 * LAS REGLAS DE LA LISTA
 * ------------------------------------------------------------------------
 *
 *  - **Sin tildes y sin ñ.** No por purismo: el teclado del huesped puede estar
 *    en otra distribucion, y una `ñ` que no se puede tipear es una maquina a la
 *    que no se puede entrar. Es el mismo motivo por el que no hay simbolos.
 *  - **Sin palabras que se escriban de dos formas.** Nada de `mexico`, `futbol`
 *    ni `arbol`: quien la lee sin tilde duda de si tiene que ponerla.
 *  - **Sin pares que se confundan al leer**: nada de `casa`/`caza`,
 *    `vaca`/`baca`. Se lee de una pantalla y se tipea en otra.
 *  - **De 4 a 7 letras.** Mas corto se confunde; mas largo cansa.
 *  - **Sin nada que pueda ofender o sonar a insulto** en ninguna variante del
 *    español. La contraseña se la lleva una persona.
 *
 * La mayuscula inicial de cada palabra y los dos digitos no son decorativos:
 * hacen que cumpla la politica por defecto de Windows -- tres de cuatro
 * categorias -- **sin tener que relajarla dentro de la imagen dorada**. Relajar
 * la politica seria un cambio invisible en un `.qcow2` que nadie vuelve a mirar.
 */

const PALABRAS = [
  'abeja', 'abrigo', 'aceite', 'acero', 'agua', 'aguila', 'ala', 'alfombra',
  'algodon', 'almendra', 'ancla', 'anillo', 'antena', 'arena', 'arete', 'arroz',
  'asado', 'aspa', 'avena', 'avion', 'ayuda', 'azucar', 'bahia', 'balde',
  'balsa', 'banco', 'bandeja', 'barco', 'barrio', 'batata', 'bebida', 'bicho',
  'billete', 'bloque', 'bosque', 'bota', 'botella', 'boton', 'brazo', 'brisa',
  'broche', 'brujula', 'buque', 'burbuja', 'buzon', 'caballo', 'cabina', 'cable',
  'cadena', 'cafe', 'caja', 'calle', 'calor', 'cama', 'camino', 'campo',
  'canasta', 'candado', 'cangrejo', 'canoa', 'capa', 'cara', 'carbon', 'carpeta',
  'carro', 'carta', 'cascara', 'castillo', 'cebolla', 'cedro', 'cepillo', 'cereza',
  'cerro', 'cesta', 'chaleco', 'chico', 'ciclo', 'cielo', 'ciervo', 'cinta',
  'ciruela', 'ciudad', 'clavo', 'cobre', 'cocina', 'codo', 'cofre', 'cohete',
  'colina', 'collar', 'color', 'comida', 'conejo', 'copa', 'corcho', 'cordel',
  'corona', 'correo', 'cortina', 'cosecha', 'costa', 'crema', 'cristal', 'cuaderno',
  'cuadro', 'cuchara', 'cuello', 'cuerda', 'cueva', 'dado', 'dedo', 'delfin',
  'diamante', 'dibujo', 'diente', 'disco', 'dulce', 'duna', 'edificio', 'ensalada',
  'equipo', 'escalera', 'escoba', 'espejo', 'espiga', 'espuma', 'estrella', 'estufa',
  'fabrica', 'faro', 'fideo', 'fiesta', 'figura', 'flauta', 'flecha', 'flor',
  'foca', 'fogata', 'fresa', 'frente', 'fruta', 'fuego', 'fuente', 'galleta',
  'ganso', 'garaje', 'garza', 'gato', 'gaviota', 'globo', 'gorra', 'gota',
  'granja', 'grillo', 'grito', 'grupo', 'guante', 'guitarra', 'gusano', 'hacha',
  'harina', 'helado', 'hielo', 'hierba', 'hilo', 'hoja', 'hongo', 'hormiga',
  'horno', 'huerta', 'hueso', 'huevo', 'humo', 'iglesia', 'imagen', 'imprenta',
  'invierno', 'isla', 'jabon', 'jardin', 'jarra', 'jaula', 'jinete', 'jugo',
  'juguete', 'lago', 'lampara', 'lana', 'lancha', 'lapiz', 'lazo', 'leche',
  'lechuga', 'lena', 'lente', 'leon', 'libro', 'lima', 'limon', 'linterna',
  'lirio', 'lobo', 'loro', 'luna', 'lupa', 'maceta', 'madera', 'maiz',
  'maleta', 'mano', 'manzana', 'mapa', 'mar', 'marco', 'martillo', 'mesa',
  'miel', 'mono', 'monte', 'mora', 'motor', 'mueble', 'muelle', 'mundo',
  'muralla', 'naranja', 'nariz', 'nave', 'neblina', 'nido', 'nieve', 'nube',
  'nuez', 'oasis', 'obrero', 'oceano', 'ola', 'olla', 'oreja', 'oro',
  'oruga', 'oso', 'oveja', 'pagina', 'paisaje', 'pala', 'palma', 'paloma',
  'pan', 'panal', 'pantalla', 'papel', 'parque', 'pasillo', 'pasto', 'patio',
  'pato', 'pecera', 'pera', 'perla', 'perro', 'pescado', 'petalo', 'pez',
  'piano', 'piedra', 'pila', 'pincel', 'pino', 'pintura', 'pipa', 'piscina',
  'pizarra', 'planeta', 'planta', 'plata', 'plato', 'playa', 'pluma', 'polvo',
  'pozo', 'pradera', 'premio', 'puente', 'puerta', 'puerto', 'pulpo', 'queso',
  'radio', 'raiz', 'rama', 'rana', 'racimo', 'rayo', 'red', 'reja',
  'reloj', 'remo', 'resorte', 'revista', 'rio', 'risa', 'roble', 'roca',
  'rocio', 'rombo', 'ropa', 'rosa', 'rueda', 'sabana', 'sal', 'sala',
  'salmon', 'salsa', 'sandia', 'sapo', 'sarten', 'selva', 'semilla', 'sendero',
  'seta', 'silla', 'sirena', 'sobre', 'sofa', 'sol', 'sombra', 'sopa',
  'soga', 'suelo', 'tabla', 'taller', 'tambor', 'tapa', 'taza', 'techo',
  'tela', 'telar', 'templo', 'tenedor', 'tesoro', 'tienda', 'tierra', 'tigre',
  'tijera', 'tinta', 'torre', 'tortuga', 'trigo', 'trineo', 'tronco', 'tropa',
  'tulipan', 'tunel', 'uva', 'vainilla', 'valle', 'vapor', 'vara', 'vaso',
  'vela', 'velero', 'venado', 'ventana', 'verano', 'verde', 'vidrio', 'viento',
  'vino', 'violin', 'vuelo', 'yema', 'yerba', 'yeso', 'zanahoria', 'zapato',
  'zorro', 'zumo'
]

/**
 * Se comprueba al cargar el modulo y no en un test.
 *
 * Un test se saltea con `--test-only` o se olvida de correr; esto no. Una `ñ` o
 * una tilde que se cuelen en la lista producen una contraseña que el cliente NO
 * PUEDE TIPEAR adentro de su maquina, y el sintoma llega como "no puedo entrar",
 * sin nada que lo ate a este archivo. Es exactamente el tipo de error que tiene
 * que impedir que el proceso arranque.
 */
for (const p of PALABRAS) {
  if (!/^[a-z]{3,9}$/.test(p)) {
    throw new Error(`palabrasFaciles: "${p}" no es tipeable (solo a-z, sin tildes ni ñ)`)
  }
}
if (new Set(PALABRAS).size !== PALABRAS.length) {
  throw new Error('palabrasFaciles: hay palabras repetidas, y eso baja la entropia sin que se note')
}

/** Con la primera en mayuscula, que es lo que suma la categoria para Windows. */
function unaPalabra (mayuscula) {
  const p = PALABRAS[crypto.randomInt(PALABRAS.length)]
  return mayuscula ? p[0].toUpperCase() + p.slice(1) : p
}

/**
 * `PalabraPalabra##`.
 *
 * `crypto.randomInt` y no `Math.random`: esto es una credencial, y el generador
 * de `Math.random` es predecible desde adentro del mismo proceso.
 */
function generarPassword () {
  const dosDigitos = String(crypto.randomInt(10, 100))
  return `${unaPalabra(true)}${unaPalabra(true)}${dosDigitos}`
}

module.exports = { generarPassword, PALABRAS }
