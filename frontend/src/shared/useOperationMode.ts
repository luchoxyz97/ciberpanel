import { useQuery } from '@tanstack/react-query'
import { networkApi, type OperationModeSettings } from '../api/endpoints'
import { qk } from './queryKeys'

/**
 * Cómo está armado este panel: proveedor (pool de IPv4 públicas) o laboratorio
 * (NAT puro sobre una red privada, sin ninguna dirección pública).
 *
 * Está en `shared/` y no en la carpeta de administración porque **no es un dato
 * de administración**: el asistente de alta, el detalle de una VM, la pantalla
 * de puertos y el menú preguntan por él antes de ofrecer algo. Un hook por
 * pantalla habría sido una consulta por pantalla y —peor— cinco lugares donde
 * decidir qué significa cada modo.
 *
 * El `staleTime` es largo a propósito. Esto cambia cuando un superadministrador
 * alterna el modo entero del panel, o sea casi nunca, y en cambio se lee en
 * cada navegación: sin él, cada cambio de pantalla dispararía un `fetch` para
 * enterarse de algo que no se movió en meses. Quien lo cambia invalida la clave
 * en el acto, así que la pantalla que importa no espera.
 *
 * `esLaboratorio` cae en `false` mientras carga, y eso es deliberado: es el modo
 * en el que estuvo el panel siempre, así que un parpadeo hacia él no muestra
 * nada nuevo. Al revés —asumir laboratorio— el menú escondería «IPs públicas»
 * por un instante en cada carga de un panel que sí las tiene.
 */
export function useOperationMode () {
  const query = useQuery({
    queryKey: qk.operationMode,
    queryFn: () => networkApi.mode.get(),
    staleTime: 5 * 60_000,
    // Un fallo acá no puede romper una pantalla: si la consulta no vuelve, el
    // panel se comporta como el proveedor de siempre.
    retry: 1
  })

  const data: OperationModeSettings | undefined = query.data
  return {
    ...query,
    mode: data?.operation_mode ?? 'provider',
    esLaboratorio: data?.operation_mode === 'homelab',
    /** La dirección del servidor donde salen publicados los puertos. `null` en proveedor. */
    publishAddress: data?.publish_address ?? null,
    /**
     * Con qué nombre se llega desde internet, si el operador cargó uno.
     *
     * Es el par de `publishAddress`, no su reemplazo: aquella es donde el
     * firewall recibe y ésta es lo que se le dice a alguien que no está en la
     * misma red que el servidor. `null` cuando no hay, y ahí el panel anuncia la
     * de la red, que es lo que hacía antes de que esto existiera.
     */
    publicHostname: data?.public_hostname ?? null,
    ofrecePublicas: data?.offers_public_ip ?? true,
    /**
     * ¿Alguien eligió el modo alguna vez, o el panel sigue en el valor de
     * fábrica?
     *
     * `operation_mode_changed_at` solo se escribe cuando el modo CAMBIA, así que
     * `null` significa «nadie lo confirmó». Vale para avisarle a quien instaló
     * que le falta una decisión, y se apaga en cuanto guarda una vez —aunque
     * guarde «Proveedor», porque lo que importa es que la decisión se tomó.
     *
     * Cae en `true` mientras carga y para quien no tiene permiso de cambiarlo
     * (el backend le recorta el campo): un aviso que parpadea en cada carga, o
     * que le aparece a quien no puede hacer nada al respecto, es ruido.
     */
    configurado: !data || data.operation_mode_changed_at === undefined
      ? true
      : data.operation_mode_changed_at !== null
  }
}
