'use strict'

const db = require('../src/db/knex')
const hostInventory = require('../src/services/hostInventory')
const osDetect = require('../src/services/osDetect')

/**
 * Importa al panel las VMs que ya estaban en el host.
 *
 * ------------------------------------------------------------------------
 * GESTIONADAS SI, PERO CON EL XML AFUERA
 * ------------------------------------------------------------------------
 *
 * Son dos perillas distintas y aca se usan una de cada lado:
 *
 *   `managed = 1`                    el panel las administra de verdad:
 *                                    prender, apagar, consola, editar, borrar.
 *   `xml_gestionado_por_panel = 0`   el panel NUNCA reconstruye su XML.
 *
 * La segunda es la que protege la red, y no es una precaucion generica: la
 * conexion de estas maquinas no la genera el panel --- viene del `PostUp` de
 * `/etc/wireguard/wg0.conf` y de la configuracion de adentro del huesped ---, y
 * vive justamente en el `<interface>` del XML. Un panel que reescribiera ese
 * XML les cambiaria el bridge abajo de los pies y las dejaria sin conexion, sin
 * decir por que.
 *
 * En la practica eso apaga tres cosas para estas VMs: montar un ISO, reinstalar
 * y cambiar de red. Prender, apagar, la consola y el resto siguen andando --- es
 * lo que se queria.
 *
 * El hierro ya se contaba antes de importarlas: `hostCapacity.recursosDelHost()`
 * mira `virsh`, no la tabla. Lo que se gana al importarlas es verlas y operarlas
 * en el mismo lugar que las demas.
 *
 * ------------------------------------------------------------------------
 * ES IDEMPOTENTE
 * ------------------------------------------------------------------------
 *
 * Se reconoce por `libvirt_uuid`, no por nombre: el nombre se puede cambiar y el
 * uuid no. Reejecutarlo actualiza el tamaño y el estado en vez de duplicar.
 *
 * Las VMs del ciber (prefijo `cb-`) se saltean: esas nacen del panel y ya tienen
 * su fila. Importarlas seria pisar la fila de una sesion viva con datos leidos
 * del XML.
 */

const PREFIJO_DEL_CIBER = 'cb-'

async function main () {
  const owner = await db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where('roles.slug', 'superadmin')
    .select('users.id')
    .orderBy('users.id')
    .first()
  if (!owner) throw new Error('Falta el superadmin: no hay a quien atribuirle las maquinas')

  const dominios = await hostInventory.inventory()
  let nuevas = 0
  let actualizadas = 0

  for (const d of dominios) {
    if (d.name.startsWith(PREFIJO_DEL_CIBER)) {
      console.log(`  ${d.name}: es del ciber, se saltea`)
      continue
    }

    const fila = {
      libvirt_uuid: d.libvirt_uuid,
      name: d.name,
      owner_user_id: owner.id,
      vcpus: d.vcpus,
      memory_mb: d.memory_mb,
      // Sin disco legible en el XML no se inventa un numero: `0` diria "no ocupa
      // nada", que es peor que no saber. La columna es NOT NULL, asi que va 1.
      disk_gb: d.disk_gb || 1,
      mac_address: d.mac_address,
      bridge: d.bridge,
      private_ip: d.observed_ip || null,
      spice_port: d.spice_port,
      last_known_state: d.state,
      state_synced_at: db.fn.now(),
      managed: 1,
      // La linea que no se cruza. Ver el encabezado: aca vive la red.
      xml_gestionado_por_panel: 0,
      // Sin cargo: son maquinas de trabajo, no sesiones de cliente. Sin esto,
      // cualquier reloj que se agregue mañana empezaria a cobrarlas.
      billing_exempt: 1,
      updated_at: db.fn.now()
    }

    const existente = await db('vms').where({ libvirt_uuid: d.libvirt_uuid }).first()
    let id
    if (existente) {
      await db('vms').where({ id: existente.id }).update(fila)
      id = existente.id
      actualizadas++
      console.log(`  ${d.name}: actualizada (id ${id})`)
    } else {
      ;[id] = await db('vms').insert({ ...fila, created_at: db.fn.now() })
      nuevas++
      console.log(`  ${d.name}: importada (id ${id}, ${d.vcpus} vCPU, ${d.memory_mb} MB, ${d.disk_gb || '?'} GB, ${d.state})`)
    }

    // Que sistema tienen. Sin esto quedan como "unknown" y la ficha no sabe si
    // ofrecer credenciales de Linux o de Windows. Es de mejor esfuerzo: si el
    // agente no responde y el disco no se deja leer, se sigue --- no vale la pena
    // abortar una importacion por un icono.
    try {
      const vm = await db('vms').where({ id }).first()
      const r = await osDetect.detectAndPersist(vm, null, db)
      if (r && r.family !== 'unknown') console.log(`      sistema: ${r.name || r.family} (${r.source})`)
    } catch (e) {
      console.warn(`      no se pudo detectar el sistema: ${e.message}`)
    }
  }

  console.log(`\n${nuevas} nueva(s), ${actualizadas} actualizada(s).`)
  console.log('Gestionadas por el panel, pero con el XML afuera: la red sigue siendo tuya.')
}

main()
  .then(() => db.destroy())
  .catch(async (e) => { console.error(e.message); await db.destroy(); process.exit(1) })
