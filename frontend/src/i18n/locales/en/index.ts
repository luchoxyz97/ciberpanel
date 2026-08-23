import common from './common.json'
import auth from './auth.json'
import profile from './profile.json'
import support from './support.json'
import admin from './admin.json'
import vms from './vms.json'
import dashboard from './dashboard.json'
import consola from './console.json'
import ciber from './ciber.json'
import landing from './landing.json'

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
  ...vms,
  ...dashboard,
  ...consola,
  ...ciber,
  ...landing
} as Record<string, string>
