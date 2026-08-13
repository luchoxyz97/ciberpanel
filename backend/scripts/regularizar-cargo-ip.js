#!/usr/bin/env node
'use strict'

/**
 * Pone al dia la tarifa de las VMs que tienen IP publica y no la estan pagando.
 *
 * ------------------------------------------------------------------------
 * QUE PASO
 * ------------------------------------------------------------------------
 *
 * El alta calculaba el cargo de la IP mirando SOLO el modo del bridge
 * (`hasPublicIp: bridgeMode === 'dedicated_ip'`). En el modelo nuevo una VM con
 * IP publica vive en un bridge `nat_shared` con un /32 del pool publicado por
 * NAT 1:1, asi que esa condicion daba falso y la IP se entregaba gratis --
 * mientras el asistente le mostraba el precio al usuario y `editVm` si la
 * cobraba si la agregaba despues. Es decir: comprarla al crear salia gratis y
 * agregarla despues se cobraba.
 *
 * El alta ya esta corregida (`pidePublica`). Este script es para las VMs que se
 * crearon ANTES de la correccion y quedaron con la tarifa vieja congelada en
 * `vms.hourly_rate`, que no se recalcula sola nunca: solo la tocan el alta y la
 * edicion.
 *
 * ------------------------------------------------------------------------
 * POR QUE LIQUIDA ANTES DE TOCAR LA TARIFA
 * ------------------------------------------------------------------------
 *
 * `billing.settleVm` cierra el periodo corriente al precio que estuvo vigente
 * hasta este instante. Sin eso, subir la tarifa cobraria retroactivamente el
 * cargo de la IP por todo el tiempo que la VM estuvo sin pagarlo -- que es
 * exactamente lo que NO hay que hacer: el error fue del panel, no del cliente.
 * Es el mismo orden que usa `editVm`.
 *
 * Uso:
 *   node scripts/regularizar-cargo-ip.js            # simulacion (no escribe)
 *   node scripts/regularizar-cargo-ip.js --apply    # aplica
 */

const db = require('../src/db/knex')
const billing = require('../src/services/billing')

const APLICAR = process.argv.includes('--apply')

async function main () {
  const settings = await billing.getSettings()

  // Solo las que tienen una IP del pool asignada. Las exentas quedan afuera por
  // definicion: su tarifa es 0 a proposito y no hay nada que regularizar.
  const vms = await db('vms')
    .join('users', 'users.id', 'vms.owner_user_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .whereNotNull('vms.ip_pool_id')
    .where('vms.billing_exempt', false)
    .select(
      'vms.id', 'vms.name', 'vms.plan_id', 'vms.vcpus', 'vms.memory_mb', 'vms.disk_gb',
      'vms.hourly_rate', 'vms.billing_exempt', 'users.email as owner_email',
      'ip_pool.ip_address'
    )

  if (!vms.length) {
    console.log('No hay VMs con IP publica asignada: nada que regularizar.')
    return
  }

  const desfasadas = []
  const revisarAMano = []

  for (const vm of vms) {
    const plan = vm.plan_id ? await db('plans').where({ id: vm.plan_id }).first() : null
    const base = { plan, vcpus: vm.vcpus, memoryMb: vm.memory_mb, diskGb: vm.disk_gb, exempt: false }
    const sinIp = billing.rateFor({ ...base, hasPublicIp: false }, settings)
    const conIp = billing.rateFor({ ...base, hasPublicIp: true }, settings)
    const actual = Number(vm.hourly_rate)

    const igual = (a, b) => Math.abs(a - b) < 1e-9

    if (igual(actual, conIp)) continue // ya la paga

    // La FIRMA EXACTA del bug: la VM paga correctamente todo su hierro y lo
    // unico que le falta es el cargo de la IP. Solo eso se toca.
    if (igual(actual, sinIp) && !igual(sinIp, conIp)) {
      desfasadas.push({ ...vm, actual, correcta: conIp })
      continue
    }

    // Cualquier otra cosa NO es este bug y no se corrige sola. El caso tipico es
    // una VM adoptada del host que quedo en 0 a proposito -- no exenta por la
    // columna, pero tampoco facturada nunca --: "corregirla" a la tarifa completa
    // no seria regularizar el cargo de la IP, seria empezar a cobrar una maquina
    // que nadie decidio cobrar. Se lista y decide una persona.
    revisarAMano.push({ ...vm, actual, sinIp, conIp })
  }

  if (revisarAMano.length) {
    console.log(`\n${revisarAMano.length} VM(s) con IP publica que NO responden a este bug (no se tocan):\n`)
    for (const v of revisarAMano) {
      console.log(
        `  ${String(v.id).padStart(4)}  ${v.name.padEnd(20)} ${(v.ip_address || '-').padEnd(16)} ` +
        `cobra ${v.actual.toFixed(6)}/h; sin IP seria ${v.sinIp.toFixed(6)} y con IP ${v.conIp.toFixed(6)}  ${v.owner_email}`
      )
    }
    console.log('\n  Tipicamente son VMs adoptadas del host que quedaron en 0 a proposito.')
    console.log('  Si alguna tiene que empezar a facturarse, hacelo desde el panel (editar la VM),')
    console.log('  que deja el movimiento en la cuenta corriente del cliente.\n')
  }

  if (!desfasadas.length) {
    console.log(`${vms.length} VM(s) con IP publica: ninguna con la firma de este bug. Nada que regularizar.`)
    return
  }

  console.log(`${desfasadas.length} de ${vms.length} VM(s) pagando todo menos la IP:\n`)
  for (const v of desfasadas) {
    const signo = v.correcta > v.actual ? '+' : ''
    console.log(
      `  ${String(v.id).padStart(4)}  ${v.name.padEnd(20)} ${(v.ip_address || '-').padEnd(16)} ` +
      `${v.actual.toFixed(6)} -> ${v.correcta.toFixed(6)}  (${signo}${(v.correcta - v.actual).toFixed(6)}/h)  ${v.owner_email}`
    )
  }

  if (!APLICAR) {
    console.log('\nSimulacion. Volve a correr con --apply para escribir.')
    return
  }

  console.log('')
  for (const v of desfasadas) {
    // Cierra el periodo al precio viejo ANTES de cambiarlo. Ver el docblock.
    await billing.settleVm(v.id)
    await db('vms').where({ id: v.id }).update({
      hourly_rate: v.correcta,
      updated_at: db.fn.now()
    })
    console.log(`  ${v.name}: liquidado a ${v.actual.toFixed(6)}/h y actualizado a ${v.correcta.toFixed(6)}/h`)
  }
  console.log(`\n${desfasadas.length} VM(s) regularizada(s).`)
}

main()
  .then(() => db.destroy())
  .catch((err) => {
    console.error('ERROR:', err.message)
    return db.destroy().finally(() => process.exit(1))
  })
