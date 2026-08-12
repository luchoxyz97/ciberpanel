#!/usr/bin/env node
'use strict'

/**
 * Borra las redes VPN que quedaron sin dueño con maquinas antes de que el
 * barrido de VMs de prueba aprendiera a llevarselas.
 *
 * Existe porque el arreglo NO es retroactivo, y no puede serlo. El barrido borra
 * las redes como consecuencia directa de un borrado que acaba de hacer el, asi
 * que a una cuenta que ya se quedo sin VMs no la va a visitar nunca mas: sus
 * redes son permanentes hasta que algo las saque. La que motivo todo esto es
 * `vpntest` (usuario 52), que sobrevivio al borrado de `trial001` el 2026-08-11 y
 * desde entonces reserva un bloque entero del rango de la VPN sin llegar a
 * ninguna maquina.
 *
 * ------------------------------------------------------------------------
 * POR QUE UN SCRIPT Y NO UNA MIGRACION
 * ------------------------------------------------------------------------
 *
 * Porque esto no es evolucion de esquema: es destruccion de datos de usuarios
 * decidida por el estado de UNA base viva, y su `down` no podria deshacerla --la
 * clave privada de cada integrante esta cifrada en su fila y se va con ella--.
 * Ademas tiene que tocar el kernel y el firewall, no solo filas, y una migracion
 * corre en el deploy sin ninguna garantia de que `wg2` exista o de que `nft`
 * pueda aplicar. `20260808000005` ya explica, por el mismo tipo de motivo, por
 * que ELIGE no hacer un backfill.
 *
 * ------------------------------------------------------------------------
 * EL CRITERIO NO SE ESCRIBE ACA
 * ------------------------------------------------------------------------
 *
 * Sale de `vpnNetworks.redesHuerfanasDeTrial`, el mismo que usa el barrido, y el
 * borrado va por `vpnNetworks.eliminarRed`, el mismo que usa el panel. Tener una
 * segunda version de cualquiera de los dos seria tener una que se desincroniza el
 * dia que se agregue una excepcion -- y esta es la version que corre a mano, sin
 * nadie mirando el resultado despues.
 *
 * Uso:
 *   node scripts/limpiar-redes-vpn-huerfanas.js            # simulacion
 *   node scripts/limpiar-redes-vpn-huerfanas.js --apply    # borra de verdad
 */

const db = require('../src/db/knex')
const audit = require('../src/middleware/audit')
const vpnNetworks = require('../src/services/vpnNetworks')

async function main () {
  const apply = process.argv.includes('--apply')

  const redes = await vpnNetworks.redesHuerfanasDeTrial()

  if (!redes.length) {
    console.log('No hay redes VPN huerfanas. Nada que hacer.')
    return
  }

  // Se muestran el dueño y los integrantes porque son lo que decide si el
  // borrado esta bien: una red con integrantes se lleva puestas configuraciones
  // que alguien ya tiene bajadas, y eso hay que verlo ANTES y no en el resumen.
  console.log(`Redes VPN huerfanas: ${redes.length}\n`)
  for (const red of redes) {
    const dueño = await db('users').where({ id: red.owner_user_id }).select('email').first()
    const peers = await db('vpn_peers').where({ vpn_network_id: red.id }).count({ n: 'id' }).first()
    console.log(
      `  - #${red.id} "${red.name}"  ${red.subnet_cidr}  ` +
      `dueño: ${(dueño && dueño.email) || `usuario ${red.owner_user_id}`}  ` +
      `integrantes: ${Number(peers.n)}`
    )
  }

  if (!apply) {
    console.log('\nSimulacion. Volve a correr con --apply para borrarlas.')
    console.log('El borrado es irreversible: las claves de los integrantes no se pueden regenerar.')
    return
  }

  for (const red of redes) {
    const { peers } = await vpnNetworks.eliminarRed(red)
    // Misma accion que la baja pedida desde el panel, para que quien filtre la
    // bitacora por `vpn.network.delete` las vea todas. Lo que las distingue es
    // el `reason`, igual que en `vm.delete`.
    await audit.record({}, {
      action: 'vpn.network.delete',
      targetType: 'vpn_network',
      targetId: red.id,
      details: { name: red.name, peers, subnet: red.subnet_cidr, reason: 'huerfana_backfill' }
    })
    console.log(`Borrada #${red.id} "${red.name}" (${red.subnet_cidr}), ${peers} integrante(s).`)
  }

  console.log(`\n${redes.length} red(es) borradas. Sus bloques vuelven al rango.`)
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1 })
  .finally(() => db.destroy())
