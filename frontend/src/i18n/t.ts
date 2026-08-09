import { useMemo } from 'react'
import { useI18nStore } from './store'
import { resolver } from './catalog'
import { toBcp47, type Locale } from './locale'

/**
 * La función de traducción.
 *
 *   t('common.actions.save')
 *   t('vms.list.count', { n: 3 })
 *   t('vms.list.selected', { count: sel.length })   // elige la forma plural
 *
 * Interpolación con `{nombre}`, llaves simples. Nada de `{{}}` ni sintaxis
 * anidada: esto es lo que ve un administrador en el editor de textos del panel,
 * y tiene que ser obvio a primera vista.
 */

export type Vars = Record<string, string | number>

/**
 * Plurales por sufijo, resueltos con `Intl.PluralRules`.
 *
 *   vms.list.selected_one   → "{count} máquina seleccionada"
 *   vms.list.selected_other → "{count} máquinas seleccionadas"
 *   vms.list.selected_zero  → "Ninguna máquina seleccionada"   (opcional)
 *
 * `zero` no es una categoría CLDR ni en español ni en inglés, pero "0 máquinas"
 * queda feo y soportarlo sale gratis. El resto sale de `Intl`, así que el día
 * que entre un idioma con `few`/`many` sigue funcionando sin tocar nada.
 */
const pluralRules = new Map<string, Intl.PluralRules>()

function reglaPlural (locale: Locale): Intl.PluralRules {
  const bcp = toBcp47(locale)
  let regla = pluralRules.get(bcp)
  if (!regla) {
    regla = new Intl.PluralRules(bcp)
    pluralRules.set(bcp, regla)
  }
  return regla
}

function interpolar (texto: string, vars?: Vars): string {
  if (!vars) return texto
  return texto.replace(/\{(\w+)\}/g, (crudo, nombre) => {
    const valor = vars[nombre]
    return valor === undefined || valor === null ? crudo : String(valor)
  })
}

export function traducir (
  clave: string,
  vars: Vars | undefined,
  locale: Locale,
  overrides: Record<string, string>
): string {
  let claveFinal = clave

  if (vars && typeof vars.count === 'number') {
    const n = vars.count
    const candidatas = [
      n === 0 ? `${clave}_zero` : null,
      `${clave}_${reglaPlural(locale).select(n)}`,
      clave
    ].filter(Boolean) as string[]

    // La primera que exista de verdad. `resolver` marca las faltantes, así que
    // acá se prueba contra el catálogo directo para no ensuciar la consola con
    // avisos de claves que nunca se pensaron.
    claveFinal = candidatas.find((c) => resolver(c, locale, overrides) !== marcaFaltante(c)) || clave
  }

  return interpolar(resolver(claveFinal, locale, overrides), vars)
}

function marcaFaltante (clave: string): string {
  return import.meta.env.DEV ? `⟦${clave}⟧` : clave
}

/**
 * Hook para componentes. La identidad de la función cambia cuando cambia el
 * idioma o los overrides, así que React vuelve a renderizar solo lo que traduce.
 */
export function useT (): (clave: string, vars?: Vars) => string {
  const locale = useI18nStore((s) => s.locale)
  const overrides = useI18nStore((s) => s.overrides)
  const version = useI18nStore((s) => s.version)

  return useMemo(
    () => (clave: string, vars?: Vars) => traducir(clave, vars, locale, overrides),
    // `version` está a propósito: sube cuando se cargan los overrides o cambia
    // el catálogo, y sin él un cambio de textos no repintaría nada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, overrides, version]
  )
}

/**
 * Para los módulos que NO son componentes: helpers, mapas de etiquetas, el
 * cliente HTTP. Lee del store directo, así que no reacciona a los cambios —
 * usarlo dentro de un componente es un error: ahí va `useT`.
 */
export function tRaw (clave: string, vars?: Vars): string {
  const { locale, overrides } = useI18nStore.getState()
  return traducir(clave, vars, locale, overrides)
}
