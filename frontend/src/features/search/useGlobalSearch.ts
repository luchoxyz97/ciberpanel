import { tRaw } from '../../i18n/t'
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { vmsApi, usersApi, templatesApi, ipPoolApi, MAX_PAGE_LIMIT } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'

/**
 * Busqueda global de la barra superior.
 *
 * Las colecciones del panel son chicas (17 IPs, un punado de VMs, unas pocas
 * plantillas): se traen una vez, react-query las cachea y el filtrado es en el
 * cliente. No hace falta un endpoint de busqueda en el backend, y de paso el
 * resultado aparece mientras se tipea, sin ida y vuelta por tecla.
 *
 * Cada consulta va condicionada por `hasPermission`, el mismo criterio que
 * filtra el menu lateral. Sin eso, un usuario comun dispararia `GET /api/users`
 * en cuanto abre el buscador y se comeria un 403 por tecleo -ruidoso en la
 * consola del navegador y trabajo inutil para el servidor.
 *
 * Las claves son las **canonicas** de cada coleccion, no unas propias del
 * buscador: con `['search','vms']` el indice quedaba desactualizado para
 * siempre, porque ninguna invalidacion del panel llegaba a esa clave. Ver
 * `shared/queryKeys.ts`.
 *
 * Y no se consulta nada hasta que hay dos caracteres, que es cuando el panel de
 * resultados recien aparece: antes bastaba con enfocar el campo -o apretar `/`-
 * para disparar las cuatro consultas y despues arrepentirse.
 */

export type ResultKind = 'vm' | 'user' | 'template' | 'ip'

export interface SearchResult {
  kind: ResultKind
  id: string
  title: string
  subtitle: string
  path: string
}

// Getters y no literales: el idioma se elige despues de que este modulo se
// evalua, asi que un literal quedaria congelado en castellano.
export const KIND_LABEL: Record<ResultKind, string> = {
  get vm () { return tRaw('common.search.kind.vms') },
  get user () { return tRaw('common.search.kind.users') },
  get template () { return tRaw('common.search.kind.templates') },
  get ip () { return tRaw('common.search.kind.ips') }
}

const STALE = 60_000

export function useGlobalSearch (term: string, enabled: boolean) {
  const hasPermission = useAuthStore((s) => s.hasPermission)

  const canUsers = hasPermission('users.read')
  const canTemplates = hasPermission('templates.read')
  const canIps = hasPermission('ippool.read')

  // El panel de resultados aparece con dos caracteres (ver `results`): pedir
  // antes es trabajo garantizado para nadie.
  const buscando = enabled && term.trim().length >= 2

  const vms = useQuery({
    queryKey: qk.vms,
    queryFn: () => vmsApi.list({ limit: MAX_PAGE_LIMIT }),
    enabled: buscando,
    staleTime: STALE
  })
  const users = useQuery({
    queryKey: qk.users,
    queryFn: () => usersApi.list({ limit: MAX_PAGE_LIMIT }),
    enabled: buscando && canUsers,
    staleTime: STALE
  })
  const templates = useQuery({
    queryKey: qk.templates,
    queryFn: () => templatesApi.list(),
    enabled: buscando && canTemplates,
    staleTime: STALE
  })
  const ips = useQuery({
    queryKey: qk.ipPool(),
    queryFn: () => ipPoolApi.list(),
    enabled: buscando && canIps,
    staleTime: STALE
  })

  const results = useMemo<SearchResult[]>(() => {
    const q = term.trim().toLowerCase()
    if (q.length < 2) return []

    const out: SearchResult[] = []
    const match = (...fields: (string | null | undefined)[]) =>
      fields.some((f) => (f || '').toLowerCase().includes(q))

    for (const vm of vms.data?.data || []) {
      if (!match(vm.name, vm.network?.effective_ip, vm.os_name, vm.owner?.email)) continue
      out.push({
        kind: 'vm',
        id: `vm-${vm.id}`,
        title: vm.name,
        subtitle: [vm.network?.effective_ip, vm.os_name].filter(Boolean).join(' · ') || tRaw('common.noIp'),
        path: `/vms/${vm.id}`
      })
    }

    for (const u of users.data?.data || []) {
      if (!match(u.email, u.full_name)) continue
      out.push({ kind: 'user', id: `user-${u.id}`, title: u.full_name || u.email, subtitle: u.email, path: '/admin/users' })
    }

    for (const t of templates.data || []) {
      if (!match(t.name, t.os_variant)) continue
      out.push({ kind: 'template', id: `tpl-${t.id}`, title: t.name, subtitle: t.os_family, path: '/admin/templates' })
    }

    for (const ip of ips.data?.data || []) {
      if (!match(ip.ip_address, ip.vm_name)) continue
      out.push({
        kind: 'ip',
        id: `ip-${ip.id}`,
        title: ip.ip_address,
        subtitle: ip.vm_name ? `asignada a ${ip.vm_name}` : ip.status,
        path: '/admin/ip-pool'
      })
    }

    return out.slice(0, 20)
  }, [term, vms.data, users.data, templates.data, ips.data])

  const grouped = useMemo(() => {
    const map = new Map<ResultKind, SearchResult[]>()
    for (const r of results) {
      if (!map.has(r.kind)) map.set(r.kind, [])
      map.get(r.kind)!.push(r)
    }
    return [...map.entries()]
  }, [results])

  return { results, grouped, loading: vms.isLoading }
}
