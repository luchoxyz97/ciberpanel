'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const db = require('../src/db/knex')
const config = require('../src/config')
const templatePublish = require('../src/services/templatePublish')

const exec = promisify(execFile)

/**
 * Republica las plantillas Linux del catalogo con los agentes que les faltan.
 *
 * ---------------------------------------------------------------------------
 * QUE PROBLEMA RESUELVE
 * ---------------------------------------------------------------------------
 *
 * Al pasar la consola a SPICE, el kit de plantillas paso a instalar
 * `spice-vdagent` -- que es lo que hace que la pantalla del huesped siga el
 * tamano de la ventana --, pero eso solo alcanza a las plantillas que se armen
 * DE AHI EN MAS. Las que ya estaban publicadas quedaron como estaban.
 *
 * Medido el 2026-08-21 sobre las cinco del catalogo: NINGUNA traia el agente de
 * SPICE. Y las imagenes cloud de Debian y Ubuntu tampoco traen
 * `qemu-guest-agent`, que es peor y es anterior a todo esto: sin el, el panel no
 * puede mirar adentro de esas VMs, ni confirmar que la red quedo puesta, ni
 * reconciliarla. La barra de aprovisionamiento se queda adivinando.
 *
 * ---------------------------------------------------------------------------
 * SOLO LINUX, Y POR QUE
 * ---------------------------------------------------------------------------
 *
 * `virt-customize` instala paquetes en un qcow2 SIN ARRANCARLO. En Windows no
 * hay equivalente: lo que hay que poner ahi es un instalador que necesita el
 * sistema corriendo. Esas dos plantillas se actualizan por el camino normal del
 * panel -- crear una VM desde ella, «Preparar para plantilla», «Publicar»--, que
 * es exactamente para lo que ese flujo existe.
 *
 * ---------------------------------------------------------------------------
 * NO SE PISA NADA
 * ---------------------------------------------------------------------------
 *
 * Se escribe un archivo NUEVO con fecha en el nombre y se le cambia el
 * `image_path` a la fila. El anterior se conserva: las VMs ya creadas cuelgan de
 * el como backing file, y sobrescribirlo las corrompe a todas en silencio.
 *
 * Los tres pasos son los mismos que hace `services/templatePublish.js`, y las
 * constantes salen de ahi para que no haya dos listas de sellado:
 *
 *   1. `qemu-img convert`  copia y COMPACTA. Hace falta: `virt-customize` deja
 *      la imagen bastante mas grande de lo que entro.
 *   2. `virt-customize`    instala los agentes.
 *   3. `virt-sysprep`      sella. **Imprescindible aca**: `virt-customize` le
 *      escribe un `/etc/machine-id` FIJO, y una plantilla con machine-id fijo le
 *      da la misma identidad a todos sus clones.
 *
 * ---------------------------------------------------------------------------
 * USO
 * ---------------------------------------------------------------------------
 *
 *   node scripts/actualizar-plantillas-linux.js            # simulacion
 *   node scripts/actualizar-plantillas-linux.js --apply
 */

const APLICAR = process.argv.includes('--apply')

/**
 * Lo que se le instala.
 *
 * SOLO el agente de QEMU, y `spice-vdagent` NO. La primera version de este
 * script instalaba los dos y estaba mal por dos motivos, los dos medidos el
 * 2026-08-21:
 *
 *   1. **No sirve.** `spice-vdagent` aplica los cambios de resolucion a traves
 *      del servidor grafico. Estas son imagenes cloud SIN escritorio: no hay X
 *      ni Wayland a quien pedirle nada, asi que el agente queda instalado y
 *      mudo. Donde si corresponde es en una imagen de escritorio armada a mano
 *      -- un Mint, un Debian con XFCE --, y ahi lo pone el kit
 *      (`services/templateKit.js`).
 *   2. **Cuesta caro.** Sobre la imagen de Debian agrego **87 paquetes**: temas
 *      de iconos, fuentes, accesibilidad y bibliotecas de X. Y en la de Ubuntu
 *      directamente no entraba: el sistema de archivos de la imagen cloud se
 *      llenaba a mitad del `apt`.
 *
 * `qemu-guest-agent` si, y es el que de verdad faltaba: sin el, el panel no
 * puede mirar adentro de la VM, ni confirmar que la red quedo puesta, ni
 * reconciliarla. Las imagenes de Debian y Ubuntu no lo traen.
 */
const PAQUETES = ['qemu-guest-agent']

const gb = (n) => (n / 1024 ** 3).toFixed(2) + ' GB'

/** Restos de un intento cortado. Son varios GB cada uno. */
async function limpiarParciales () {
  const dir = config.infra.templatesPath
  for (const f of (await fs.readdir(dir).catch(() => []))) {
    if (f.endsWith('.parcial')) await fs.unlink(path.join(dir, f)).catch(() => {})
  }
}

async function actualizar (plantilla, existentes) {
  const archivo = templatePublish.nombreDeArchivo(plantilla.name, new Date(), (f) => existentes.has(f))
  const destino = templatePublish.assertDentroDePlantillas(path.join(config.infra.templatesPath, archivo))
  const temporal = `${destino}.parcial`
  existentes.add(archivo)

  await fs.unlink(temporal).catch(() => {})

  console.log(`    copiando y compactando...`)
  await exec('qemu-img', ['convert', '-O', 'qcow2', plantilla.image_path, temporal],
    { timeout: 60 * 60_000, maxBuffer: 8 * 1024 * 1024 })

  console.log(`    instalando ${PAQUETES.join(', ')}...`)
  await exec('virt-customize', ['-a', temporal, '--install', PAQUETES.join(',')],
    { timeout: 60 * 60_000, maxBuffer: 8 * 1024 * 1024 })

  console.log(`    sellando...`)
  await exec('virt-sysprep', [
    '-a', temporal,
    '--operations', templatePublish.OPERACIONES_SELLADO,
    ...templatePublish.RUTAS_A_BORRAR.flatMap((ruta) => ['--delete', ruta])
  ], { timeout: 30 * 60_000, maxBuffer: 8 * 1024 * 1024 })

  await fs.rename(temporal, destino)
  await fs.chmod(destino, 0o644)
  const { size } = await fs.stat(destino)

  await db('os_templates').where({ id: plantilla.id }).update({
    image_path: destino,
    provisioner: 'cloud-init',
    updated_at: db.fn.now()
  })

  return { destino, size, anterior: plantilla.image_path }
}

async function main () {
  const plantillas = await db('os_templates').where({ os_family: 'linux' }).orderBy('id')
  if (!plantillas.length) {
    console.log('No hay plantillas Linux en el catalogo.')
    return
  }

  console.log(`${APLICAR ? 'ACTUALIZANDO' : 'SIMULACION —'} ${plantillas.length} plantilla(s) Linux\n`)

  // Antes de empezar: un intento anterior cortado pudo dejar restos.
  if (APLICAR) await limpiarParciales()

  const existentes = new Set(await fs.readdir(config.infra.templatesPath).catch(() => []))
  const anteriores = []

  for (const p of plantillas) {
    console.log(`  ${p.name}`)
    console.log(`    actual: ${p.image_path}`)

    const enUso = await db('vms').where({ template_id: p.id }).count({ n: 'id' }).first()
    if (!APLICAR) {
      console.log(`    se republicaria con ${PAQUETES.join(', ')}; ${enUso.n} VM(s) siguen colgando del archivo actual\n`)
      continue
    }

    try {
      const r = await actualizar(p, existentes)
      console.log(`    listo: ${r.destino} (${gb(r.size)})\n`)
      anteriores.push({ nombre: p.name, ruta: r.anterior, enUso: Number(enUso.n) })
    } catch (err) {
      // El `.parcial` son varios GB de un archivo a medio hacer. Dejarlo llena
      // el disco a la tercera corrida fallida, y ademas el proximo intento sobre
      // el MISMO archivo arrastra el estado roto -- un `apt` interrumpido deja
      // dpkg a medias y el reintento falla por otro motivo, que despista.
      await limpiarParciales()
      // El stderr entero y no las ultimas lineas: libguestfs cierra con un
      // parrafo de "reporte el bug" que tapa el error de verdad, que quedo
      // arriba.
      const detalle = (err.stderr || err.message).toString().trim()
      console.error('    FALLO:')
      for (const linea of detalle.split('\n')) console.error(`      ${linea}`)
      console.error('')
      process.exitCode = 1
    }
  }

  if (anteriores.length) {
    console.log('Los archivos anteriores NO se borraron. Cada uno sigue siendo el backing file de')
    console.log('las VMs que nacieron de el, y borrarlo las rompe en silencio:\n')
    for (const a of anteriores) {
      console.log(`  ${a.ruta}   (${a.enUso} VM(s))`)
    }
    console.log('\nSe pueden borrar recien cuando ese numero llegue a cero.')
  }

  const windows = await db('os_templates').where({ os_family: 'windows' }).count({ n: 'id' }).first()
  if (Number(windows.n)) {
    console.log(`\n${windows.n} plantilla(s) Windows quedan afuera: lo que les falta -- el agente de`)
    console.log('escritorio -- es un instalador que necesita el sistema corriendo. El camino es el del')
    console.log('panel: crear una VM desde cada una, «Preparar para plantilla», correr el comando, y')
    console.log('«Publicar como plantilla».')
  }

  if (!APLICAR) console.log('\nSimulacion: no se escribio nada. Volve a correrlo con --apply.')
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1 })
  .then(() => db.destroy())
