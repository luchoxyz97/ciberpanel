'use strict'

const db = require('../src/db/knex')
const libvirtDomain = require('../src/services/libvirtDomain')
const vmProvisioning = require('../src/services/vmProvisioning')

/**
 * Regenera el XML de las VMs que gestiona el panel, con el generador actual.
 *
 * ---------------------------------------------------------------------------
 * POR QUE HACE FALTA
 * ---------------------------------------------------------------------------
 *
 * El XML de un dominio se escribe UNA vez, al crearlo, y despues queda
 * congelado en libvirt. Cambiar `services/libvirtXml.js` no toca ninguna maquina
 * que ya exista: las nuevas nacen con el generador nuevo y las viejas siguen
 * como estaban, sin que nada lo diga.
 *
 * La primera vez que se noto fue al pasar la consola a SPICE: las VMs seguian
 * ofreciendo el protocolo anterior y el proxy no encontraba el puerto.
 *
 * ---------------------------------------------------------------------------
 * EL CAMBIO ENTRA EN EL PROXIMO ARRANQUE
 * ---------------------------------------------------------------------------
 *
 * libvirt acepta la definicion nueva con el dominio encendido, pero el que esta
 * corriendo sigue siendo el de antes: los dispositivos se le pasan a QEMU al
 * arrancar. Este script NO reinicia nada -- apagar la VM de alguien no puede ser
 * el efecto secundario de un script de mantenimiento -- y avisa cuales quedaron
 * pendientes.
 *
 * ---------------------------------------------------------------------------
 * USO
 * ---------------------------------------------------------------------------
 *
 *   node scripts/redefinir-dominios.js            # simulacion
 *   node scripts/redefinir-dominios.js --apply    # escribe
 *   node scripts/redefinir-dominios.js --apply --vm desarrollo-lucho
 */

const APLICAR = process.argv.includes('--apply')
const soloVm = (() => {
  const i = process.argv.indexOf('--vm')
  return i >= 0 ? process.argv[i + 1] : null
})()

async function main () {
  const q = db('vms')
    // Las adoptadas del host quedan afuera: su XML lo escribio otro y
    // regenerarlo les borraria todo lo que el generador no conoce.
    .where({ xml_gestionado_por_panel: true })
    .whereNotIn('last_known_state', ['provisioning', 'deleting'])
  if (soloVm) q.where({ name: soloVm })

  // Las adoptadas no se regeneran, pero SILENCIARLAS seria peor: quien corre
  // esto despues de cambiar el generador se iria creyendo que quedaron todas al
  // dia. Se listan aparte, con los comandos que las convierten a mano.
  const adoptadas = await db('vms')
    .where({ xml_gestionado_por_panel: false })
    .select('name')
    .orderBy('id')

  const vms = await q.select('*').orderBy('id')
  if (!vms.length) {
    console.log('No hay VMs gestionadas por el panel para redefinir.')
    return
  }

  console.log(`${APLICAR ? 'REDEFINIENDO' : 'SIMULACION —'} ${vms.length} VM(s)\n`)

  const pendientesDeReinicio = []
  let fallidas = 0

  for (const vm of vms) {
    const estado = await libvirtDomain.domainState(vm.name).catch(() => null)
    const linea = `  ${vm.name.padEnd(24)} ${String(estado || 'sin dominio').padEnd(12)}`

    if (!estado) {
      console.log(`${linea} SIN DOMINIO EN LIBVIRT: se saltea`)
      continue
    }

    if (!APLICAR) {
      console.log(`${linea} se redefiniria${estado === 'running' ? ' (haria falta reiniciarla)' : ''}`)
      if (estado === 'running') pendientesDeReinicio.push(vm.name)
      continue
    }

    try {
      await vmProvisioning.redefinirDominio(vm)
      console.log(`${linea} OK`)
      if (estado === 'running') pendientesDeReinicio.push(vm.name)
    } catch (err) {
      fallidas++
      console.error(`${linea} FALLO: ${err.message}`)
    }
  }

  if (pendientesDeReinicio.length) {
    console.log(`\nEncendidas: el XML nuevo entra recien cuando se apaguen y vuelvan a arrancar.`)
    console.log(`Un "reiniciar" desde adentro del huesped NO alcanza: tiene que pararse el proceso de QEMU.\n`)
    for (const name of pendientesDeReinicio) {
      console.log(`  virsh shutdown ${name} && sleep 20 && virsh start ${name}`)
    }
  }

  if (adoptadas.length) {
    console.log(`\n${adoptadas.length} VM(s) ADOPTADAS del host quedan afuera: su XML lo escribio otro y`)
    console.log('regenerarlo les borraria lo que el generador no conoce. Se convierten a mano:\n')
    for (const { name } of adoptadas) {
      console.log(`  virsh dumpxml ${name} > ${name}-antes.xml   # respaldo primero`)
      console.log(`  virt-xml ${name} --edit --graphics type=spice,listen=127.0.0.1`)
      console.log(`  virt-xml ${name} --edit --video model=qxl`)
      console.log(`  virt-xml ${name} --edit --audio type=spice`)
      // `virt-xml` agrega SOLO los dispositivos por defecto de SPICE al cambiar
      // el tipo de graficos, asi que agregar el sonido y el canal encima deja
      // DOS de cada uno -- y dos placas de sonido hacen que el huesped elija la
      // equivocada. Se limpia y se deja uno.
      console.log(`  virt-xml ${name} --remove-device --sound all`)
      console.log(`  virt-xml ${name} --remove-device --channel spicevmc`)
      console.log(`  virt-xml ${name} --remove-device --redirdev all`)
      console.log(`  virt-xml ${name} --add-device --sound model=ich9`)
      console.log(`  virt-xml ${name} --add-device --channel spicevmc`)
      console.log(`  virsh dumpxml --inactive ${name} | grep -c vnc   # tiene que dar 0\n`)
    }
  }

  if (fallidas) {
    console.error(`\n${fallidas} VM(s) fallaron.`)
    process.exitCode = 1
  }
  if (!APLICAR) console.log('\nSimulacion: no se escribio nada. Volve a correrlo con --apply.')
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1 })
  .then(() => db.destroy())
