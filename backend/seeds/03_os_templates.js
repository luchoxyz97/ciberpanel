'use strict'

const fs = require('node:fs')
const path = require('node:path')
const config = require('../src/config')

/**
 * Catalogo de plantillas del panel.
 *
 * Linux: imagenes cloud oficiales (.qcow2 con cloud-init ya adentro). No se
 * instalan, se descargan y se clonan -- es el mismo modelo que usa cualquier
 * proveedor cloud y es lo mas automatico posible.
 *
 * Windows: imagenes armadas por `/var/lib/libvirt/build/build-windows.sh`, con
 * instalacion desatendida + cloudbase-init + sysprep /generalize. Consumen el
 * MISMO seed NoCloud que las de Linux (ver services/cloudInit.js).
 *
 * Solo se registran las plantillas cuyo archivo existe: correr este seed en un
 * host donde todavia no se bajaron las imagenes no ensucia el catalogo con
 * entradas rotas. Es idempotente -- reejecutarlo actualiza los metadatos sin
 * duplicar filas ni desasociar VMs ya creadas.
 *
 * ------------------------------------------------------------------------
 * DONDE SE OFRECE CADA UNA: SOLO AL DAR DE ALTA
 * ------------------------------------------------------------------------
 *
 * `en_gratis` / `en_paga` viajan en el INSERT y NO en el UPDATE, y la asimetria
 * es el punto. Sin ellas, una instalacion nueva queda con cinco plantillas que
 * ningun cliente puede pedir hasta que alguien vaya a marcarlas a mano --- que es
 * exactamente el paso que se olvida. Pero pisarlas al reejecutar el seed seria
 * peor: le borraria a quien administra la decision que tomo desde el panel, que
 * es donde esa decision tiene que vivir.
 *
 * El reparto de arranque es el del producto: Linux en las dos clases, Windows
 * solo en la paga --- una licencia y 40 GB de disco por sesion gratis no cierran.
 * Se cambia desde Plantillas y el seed no lo vuelve a tocar.
 */

const TEMPLATES = [
  {
    name: 'Ubuntu 26.04 LTS',
    os_family: 'linux',
    os_variant: 'ubuntu',
    file: 'ubuntu-26.04-cloud-amd64.qcow2',
    min_disk_gb: 10,
    min_memory_mb: 1024,
    default_user: 'ubuntu',
    provisioner: 'cloud-init',
    en_gratis: true,
    en_paga: true
  },
  {
    name: 'Debian 13',
    os_family: 'linux',
    os_variant: 'debian',
    file: 'debian-13-cloud-amd64.qcow2',
    min_disk_gb: 10,
    min_memory_mb: 1024,
    default_user: 'debian',
    provisioner: 'cloud-init',
    en_gratis: true,
    en_paga: true
  },
  {
    name: 'AlmaLinux 10',
    os_family: 'linux',
    os_variant: 'almalinux',
    file: 'almalinux-10-cloud-amd64.qcow2',
    min_disk_gb: 10,
    min_memory_mb: 1024,
    default_user: 'almalinux',
    provisioner: 'cloud-init',
    en_gratis: true,
    en_paga: true
  },
  {
    name: 'Windows Server 2022',
    os_family: 'windows',
    os_variant: 'win2k22',
    file: 'windows-server-2022.qcow2',
    // El disco de la plantilla es de 40 GiB: un clon no puede ser mas chico
    // que su backing file.
    min_disk_gb: 40,
    min_memory_mb: 2048,
    default_user: 'Administrator',
    provisioner: 'cloudbase-init',
    windows_branch: 'server',
    en_gratis: false,
    en_paga: true
  },
  {
    name: 'Windows 10 Enterprise LTSC 2021',
    os_family: 'windows',
    os_variant: 'win10',
    file: 'windows-10-ltsc-2021.qcow2',
    min_disk_gb: 40,
    min_memory_mb: 2048,
    default_user: 'Administrator',
    provisioner: 'cloudbase-init',
    // Rama CLIENTE: la cuenta Administrator integrada llega DESHABILITADA porque
    // `capisp.dll::DisableAdministratorIfApplicable` la apaga en cada
    // `specialize`. Ver la migracion 20260809000003_rama_windows_plantillas.
    windows_branch: 'client',
    en_gratis: false,
    en_paga: true
  }
]

exports.seed = async function seed (knex) {
  const registered = []
  const skipped = []

  for (const tpl of TEMPLATES) {
    const imagePath = path.join(config.infra.templatesPath, tpl.file)

    if (!fs.existsSync(imagePath)) {
      skipped.push(tpl.name)
      continue
    }

    const row = {
      name: tpl.name,
      os_family: tpl.os_family,
      os_variant: tpl.os_variant,
      image_path: imagePath,
      min_disk_gb: tpl.min_disk_gb,
      min_memory_mb: tpl.min_memory_mb,
      default_user: tpl.default_user,
      windows_branch: tpl.windows_branch || null,
      provisioner: tpl.provisioner,
      enabled: true
    }

    const existing = await knex('os_templates').where({ name: tpl.name }).first()
    if (existing) {
      // Sin las marcas: ver la nota de arriba. Reejecutar el seed actualiza
      // metadatos, no decisiones de catalogo.
      await knex('os_templates').where({ id: existing.id }).update({ ...row, updated_at: knex.fn.now() })
    } else {
      await knex('os_templates').insert({ ...row, en_gratis: tpl.en_gratis, en_paga: tpl.en_paga })
    }
    registered.push(tpl.name)
  }

  console.log(`[seed] plantillas registradas: ${registered.length ? registered.join(', ') : 'ninguna'}`)
  if (skipped.length) {
    console.log(`[seed] plantillas sin imagen en ${config.infra.templatesPath} (no registradas): ${skipped.join(', ')}`)
  }
}
