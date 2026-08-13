import common from './common.json'
import auth from './auth.json'
import profile from './profile.json'
import support from './support.json'
import admin from './admin.json'
import vpn from './vpn.json'
import vpc from './vpc.json'
import vms from './vms.json'
import dashboard from './dashboard.json'
import consola from './console.json'
import billing from './billing.json'
import quotes from './quotes.json'

/**
 * El catálogo español, que es el idioma **base**.
 *
 * Un archivo por dominio y claves planas adentro. Planas y no anidadas porque la
 * clave que ve un administrador en el editor del panel es exactamente ésta, y
 * porque así el override de la base y el archivo son el mismo tipo
 * (`Record<string, string>`): fusionarlos es un spread y no hay que aplanar ni
 * desaplanar en dos lugares.
 *
 * Por dominio y no un único `es.json` porque `vms` solo va a tener unas 250
 * entradas, y un archivo de 600 líneas es imposible de revisar en un diff y un
 * imán de conflictos de merge.
 *
 * OJO con el spread: si dos archivos definieran la misma clave, el último gana
 * **en silencio**. `scripts/i18n-check.mjs` lo detecta, y también las dos fallas
 * que no se ven: una clave usada en el código que no existe en ningún catálogo
 * (la pantalla muestra la clave cruda) y una que falta en inglés (cae al
 * español por la cadena de respaldo y la pantalla queda mezclada). Corre solo
 * en `npm run build`.
 */
export default {
  ...common,
  ...auth,
  ...profile,
  ...support,
  ...admin,
  ...vpn,
  ...vpc,
  ...vms,
  ...dashboard,
  ...consola,
  ...billing,
  ...quotes
} as Record<string, string>
