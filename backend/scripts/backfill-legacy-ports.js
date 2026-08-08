#!/usr/bin/env node
'use strict'

/**
 * Registra en `vm_port_forwards` los puertos que las VMs preexistentes ya
 * venian sirviendo antes de que existiera el panel.
 *
 * Existe por el cutover a deny-by-default (`POST /api/network/cutover`): a
 * partir de ese momento, todo lo que no este en esta tabla se descarta. Las
 * VMs creadas por el panel no lo necesitan -su forward de sistema lo genera
 * `networkEngine.provisionDefaultPorts` al aprovisionarlas-, pero las que ya
 * existian no tienen ni una fila, y el corte las dejaria incomunicadas.
 *
 * No corre solo: no es un seed, hay que invocarlo a mano, y es **puramente
 * aditivo** -nunca modifica ni borra lo que ya esta en la base, asi que un
 * puerto que cerraste desde el panel no reaparece.
 *
 * Por que escribe directo a la tabla y no pasa por `networkEngine.openPort`:
 * cuando se escribio, ese camino rechazaba todo puerto publico menor a 1024, y
 * estos servicios legacy viven justamente ahi (25, 443, 993...). El piso
 * despues bajo a 1 -no respondia a ningun limite de la red, ver `config`-, asi
 * que hoy el motivo original ya no aplica; el script igual escribe directo,
 * porque tambien tiene que saltear el limite de forwards por VM y el rango
 * reservado de SSH/RDP, y porque hace una sola aplicacion de ruleset al final
 * en vez de una por puerto. El techo de `publicPortMax` si es un limite real de
 * la red y lo sigue respetando: por encima de el, el trafico no llega al host y
 * el forward seria una mentira.
 *
 * Uso:
 *   node scripts/backfill-legacy-ports.js            # simulacion
 *   node scripts/backfill-legacy-ports.js --apply    # escribe y aplica el ruleset
 */

const fs = require('node:fs')

const config = require('../src/config')
const db = require('../src/db/knex')
const networkEngine = require('../src/services/networkEngine')

/**
 * Inventario acordado con el operador el 2026-08-07, VM por VM.
 *
 * `pterodactyl` NO figura a proposito: se decidio que entre al cutover cerrada.
 * Lo que necesite se abre despues desde el panel. Que no aparezca aca es la
 * decision, no un olvido.
 */
const INVENTARIO = {
  luchoxyz97: [
    // El 80 no es decorativo: sin el, la renovacion de certbot por HTTP-01
    // falla en silencio y el certificado se vence a los ~60 dias.
    { port: 80, label: 'http' },
    { port: 443, label: 'https' },
    // Postfix. Sin el 25 se deja de recibir correo de otros dominios.
    { port: 25, label: 'smtp' },
    { port: 465, label: 'smtps' },
    { port: 587, label: 'submission' },
    // Dovecot.
    { port: 993, label: 'imaps' },
    { port: 995, label: 'pop3s' },
    { port: 143, label: 'imap' },
    { port: 110, label: 'pop3' }
  ]
}

function parseArgs (argv) {
  const args = { apply: false }
  for (const a of argv) {
    if (a === '--apply') args.apply = true
    else if (a === '--help' || a === '-h') args.help = true
    else throw new Error(`Argumento desconocido: ${a}`)
  }
  return args
}

async function main () {
  const args = parseArgs(process.argv.slice(2))

  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('/**')[1].replace(/^ \* ?/gm, ''))
    return
  }

  const nuevas = []
  const yaEstaban = []

  for (const [nombre, puertos] of Object.entries(INVENTARIO)) {
    const vm = await db('vms')
      .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
      .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
      .where('vms.name', nombre)
      .select('vms.id', 'vms.name', 'ip_pool.ip_address', 'network_bridges.mode as bridge_mode')
      .first()

    if (!vm) throw new Error(`No existe la VM "${nombre}" en la base`)
    if (vm.bridge_mode !== 'dedicated_ip' || !vm.ip_address) {
      throw new Error(`La VM "${nombre}" no tiene IP publica dedicada: no puede recibir port-forwards`)
    }

    const existentes = await db('vm_port_forwards').where({ vm_id: vm.id }).select('private_port', 'protocol')
    const yaTiene = new Set(existentes.map(r => `${r.private_port}/${r.protocol}`))

    for (const { port, label } of puertos) {
      if (port > config.network.publicPortMax) {
        throw new Error(`El puerto ${port} supera el techo enrutable (${config.network.publicPortMax}): no llegaria trafico`)
      }
      const clave = `${port}/tcp`
      if (yaTiene.has(clave)) { yaEstaban.push(`${vm.name} ${clave}`); continue }
      nuevas.push({ vm, port, label })
    }
  }

  console.log(`VMs en el inventario: ${Object.keys(INVENTARIO).join(', ')}`)
  console.log(`Ya registrados (se dejan como estan): ${yaEstaban.length}`)
  for (const k of yaEstaban) console.log(`  = ${k}`)
  console.log(`A registrar: ${nuevas.length}`)
  for (const n of nuevas) console.log(`  + ${n.vm.name} ${n.vm.ip_address}:${n.port}/tcp  (${n.label})`)

  if (!nuevas.length) {
    console.log('\nNada que hacer.')
    return
  }

  if (!args.apply) {
    console.log('\nSimulacion. Volve a correr con --apply para escribir en la base y aplicar el ruleset.')
    return
  }

  await db('vm_port_forwards').insert(nuevas.map(n => ({
    vm_id: n.vm.id,
    public_port: n.port,
    private_port: n.port,
    protocol: 'tcp',
    kind: 'system',
    label: n.label,
    enabled: true
  })))

  await networkEngine.syncAllRules()

  console.log(`\n${nuevas.length} puerto(s) registrados y ruleset aplicado.`)
  console.log('Se registran como kind="system": cerrarlos requiere el permiso network.ports.manage.system.')
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1 })
  .finally(() => db.destroy())
