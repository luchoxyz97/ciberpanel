import type { ReactNode } from 'react'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import VpnKeyIcon from '@mui/icons-material/VpnKeyOutlined'
import ExtensionIcon from '@mui/icons-material/ExtensionOutlined'

import type { QuoteCatalog, QuoteItemInput } from '../../api/endpoints'
import type { Periodo } from '../../shared/constants'
import { EditorVm } from './EditorVm'
import { EditorVpn } from './EditorVpn'

/**
 * El registro de cotizables del lado del cliente.
 *
 * Espejo de `backend/src/services/cotizables.js`, y la otra mitad del pedido de
 * que el presupuesto esté hecho para lo que venga: agregar un concepto nuevo son
 * **dos entradas, una por lado**, y ningún otro archivo. El backend aporta la
 * regla y el precio; acá se aporta el formulario, que es lo único que no puede
 * ser genérico porque cada concepto pide campos distintos.
 *
 * La lista de qué se puede cotizar NO está escrita acá: viene de
 * `GET /quotes/catalog`, con los permisos ya resueltos. Si alguien registra un
 * concepto en el backend y todavía no le escribió el formulario, la pantalla lo
 * ofrece deshabilitado con una aclaración, en vez de romperse.
 */

/** Lo que recibe el formulario de cualquier concepto. */
export interface EditorProps {
  item: QuoteItemInput
  onChange: (config: Record<string, unknown>) => void
  catalog: QuoteCatalog
  /**
   * La unidad elegida arriba, en «¿Por cuánto tiempo?».
   *
   * Los editores mostraban sus precios clavados en meses, así que un
   * presupuesto de dos horas se armaba leyendo tarifas mensuales. La unidad la
   * manda el presupuesto y no `billing_settings.price_unit`: acá el usuario ya
   * declaró en qué escala está pensando, y es más específica que la del panel.
   */
  unidad: Periodo
  /** Si este usuario puede pedir la variante fuera del catálogo. */
  customAllowed: boolean
  /** Los otros ítems del presupuesto: los enlaces se eligen entre ellos. */
  items: QuoteItemInput[]
  /**
   * Las refs con las que este ítem está enlazado, **en su dirección natural**:
   * para una máquina, las redes que llegan a ella; para una red, las máquinas a
   * las que llega. Cada concepto mira sus enlaces desde donde le importan, y el
   * armador ya resuelve la dirección según el `kind`.
   */
  enlazados: string[]
  /** Reemplaza los enlaces de arriba. Sólo lo usan los conceptos que los editan. */
  onEnlaces: (refs: string[]) => void
  /** Crea una red VPN nueva y la enlaza a este ítem, en un solo gesto. */
  onCrearRedYEnlazar: () => void
}

interface Cotizable {
  icon: ReactNode
  /** La configuración con la que nace un ítem de este tipo. */
  inicial: (catalog: QuoteCatalog) => Record<string, unknown>
  /** Un nombre por defecto, para no obligar a inventar uno. */
  nombre: (n: number) => string
  Editor: (props: EditorProps) => ReactNode
}

export const COTIZABLES: Record<string, Cotizable> = {
  vm: {
    icon: <DnsIcon />,
    // Arranca con el plan más barato del catálogo y en NAT compartida, que es el
    // modo por defecto del panel desde que la IP pública se cobra aparte.
    inicial: (catalog) => ({ plan_id: catalog.plans[0]?.id ?? null, public_ip: false }),
    nombre: (n) => `maquina-${n}`,
    Editor: EditorVm
  },
  vpn_network: {
    icon: <VpnKeyIcon />,
    inicial: () => ({}),
    nombre: (n) => `red-${n}`,
    Editor: EditorVpn
  }
}

/** El icono de un concepto, con respaldo para los que todavía no tienen editor. */
export function iconoDe (kind: string): ReactNode {
  return COTIZABLES[kind]?.icon ?? <ExtensionIcon />
}
