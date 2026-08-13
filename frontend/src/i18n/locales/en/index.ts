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
 * El catálogo inglés.
 *
 * Este módulo se importa con `import()` desde `catalog.ts`, así que Vite le da su
 * propio chunk: el usuario en español —el default y la mayoría— no lo baja
 * nunca.
 *
 * Cualquier clave que falte acá cae al español por la cadena de respaldo, así
 * que una traducción incompleta se ve mezclada pero **nunca rota**.
 * `scripts/i18n-check.mjs` compara los dos catálogos y avisa qué falta.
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
