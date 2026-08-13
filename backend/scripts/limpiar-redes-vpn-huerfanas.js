#!/usr/bin/env node
'use strict'

/**
 * Borra las redes VPN --y las redes internas-- que quedaron sin dueño con
 * maquinas antes de que el barrido de VMs de prueba aprendiera a llevarselas.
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
 * ------------------------------------------------------------------------
 * POR QUE TAMBIEN BARRE LAS REDES INTERNAS, Y POR QUE EL ARCHIVO NO CAMBIO DE
 * NOMBRE
 * ------------------------------------------------------------------------
 *
 * Las redes internas nacieron con el barrido ya enseñado, asi que NO tienen el
 * problema retroactivo que motivo este script: no puede haber una huerfana
 * anterior al arreglo, porque el arreglo es anterior a la funcionalidad. Estan
 * aca por otra razon -- que haya UN solo lugar donde correr la limpieza-- y como
 * red de contencion por si el barrido de `server.js` se salteara alguna.
 *
 * El nombre del archivo se conserva aunque ahora diga media verdad: esta citado
 * en la documentacion y puede estar en un cron. Renombrarlo para ganar exactitud
 * en el nombre, a cambio de que un cron deje de encontrarlo en silencio, es un
 * mal negocio.
 *
 * Uso:
 *   node scripts/limpiar-redes-vpn-huerfanas.js            # simulacion
 *   node scripts/limpiar-redes-vpn-huerfanas.js --apply    # borra de verdad
 */

const db = require('../src/db/knex')
const audit = require('../src/middleware/audit')
const vpnNetworks = require('../src/services/vpnNetworks')
const vpcNetworks = require('../src/services/vpcNetworks')

async function main () {
  const apply = process.argv.includes('--apply')

  const hayVpn = await listarVpn()
  const hayVpc = await listarVpc()

  if (!hayVpn.length && !hayVpc.length) {
    console.log('No hay redes huerfanas, ni VPN ni internas. Nada que hacer.')
    return
  }

  if (!apply) {
    console.log('\nSimulacion. Volve a correr con --apply para borrarlas.')
    if (hayVpn.length) {
      console.log('El borrado de una VPN es irreversible: las claves de los integrantes no se pueden regenerar.')
    }
    if (hayVpc.length) {
      console.log('El de una red interna no destruye nada que no se pueda volver a escribir: son un nombre y una lista de maquinas.')
    }
    return
  }

  await borrarVpn(hayVpn)
  await borrarVpc(hayVpc)
}

/** Las VPN huerfanas, listadas para poder decidir ANTES de borrar. */
async function listarVpn () {
  const redes = await vpnNetworks.redesHuerfanasDeTrial()
  if (!redes.length) return redes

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
  return redes
}

/** Lo mismo para las redes internas. Sin bloque ni claves que mostrar. */
async function listarVpc () {
  const redes = await vpcNetworks.redesInternasHuerfanasDeTrial()
  if (!redes.length) return redes

  console.log(`\nRedes internas huerfanas: ${redes.length}\n`)
  for (const red of redes) {
    const dueño = await db('users').where({ id: red.owner_user_id }).select('email').first()
    const vms = await db('vpc_network_vms').where({ vpc_network_id: red.id }).count({ n: 'id' }).first()
    console.log(
      `  - #${red.id} "${red.name}"  ` +
      `dueño: ${(dueño && dueño.email) || `usuario ${red.owner_user_id}`}  ` +
      `maquinas: ${Number(vms.n)}`
    )
  }
  return redes
}

async function borrarVpn (redes) {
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
    console.log(`Borrada la VPN #${red.id} "${red.name}" (${red.subnet_cidr}), ${peers} integrante(s).`)
  }
  if (redes.length) console.log(`\n${redes.length} red(es) VPN borradas. Sus bloques vuelven al rango.`)
}

async function borrarVpc (redes) {
  for (const red of redes) {
    const { vms } = await vpcNetworks.eliminarRed(red)
    await audit.record({}, {
      action: 'vpc.network.delete',
      targetType: 'vpc_network',
      targetId: red.id,
      details: { name: red.name, vms, reason: 'huerfana_backfill' }
    })
    console.log(`Borrada la red interna #${red.id} "${red.name}", ${vms} maquina(s).`)
  }
  if (redes.length) console.log(`\n${redes.length} red(es) interna(s) borradas.`)
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1 })
  .finally(() => db.destroy())
