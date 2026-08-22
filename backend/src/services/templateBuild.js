'use strict'

const db = require('../db/knex')
const isoLibrary = require('./isoLibrary')
const libvirtDomain = require('./libvirtDomain')
const templateKit = require('./templateKit')
const templatePublish = require('./templatePublish')
const vmProvisioning = require('./vmProvisioning')
const windowsUnattend = require('./windowsUnattend')
const { ApiError } = require('../utils/errors')

/**
 * Armado desatendido de una plantilla Windows, de punta a punta.
 *
 * ------------------------------------------------------------------------
 * LA VM DE ARMADO ES UNA VM DE VERDAD
 * ------------------------------------------------------------------------
 *
 * Fila en `vms`, dueño el administrador que la lanzo, `billing_exempt`. La
 * alternativa -- un dominio suelto definido a mano, que es lo que hace
 * `templates/build-windows.sh`-- obligaria a duplicar tickets de consola,
 * estado, permisos y borrado para una maquina que vive cuarenta minutos.
 *
 * Siendo una VM del panel se hereda todo eso gratis, y una cosa mas que es la
 * que cierra el circuito: **el preflight de publicacion ya la acepta**, porque
 * su dueño es administrador y queda apagada al terminar. El build desatendido
 * desemboca exactamente en el mismo camino que una VM instalada a mano.
 *
 * Se aparta del script en un punto y conviene tenerlo anotado: el script aisla
 * la VM en un bridge caido ("todo viaja en los ISOs, no hace falta internet").
 * Aca va en la NAT privada normal, como cualquier VM del panel. Es mas simple y
 * permite que Windows Update corra durante el armado.
 *
 * ------------------------------------------------------------------------
 * EL APAGADO ES LA SEÑAL
 * ------------------------------------------------------------------------
 *
 * Windows Setup no reporta progreso hacia afuera: no hay barra honesta que
 * mostrar mientras instala. Lo que si hay es un final inequivoco --`setup.ps1`
 * cierra con `sysprep /generalize /shutdown`--, asi que el vigilante espera el
 * apagado del dominio y ahi encadena con la publicacion. Es la misma señal que
 * `templates/README.md` le indica al operador mirar hoy.
 */

/** Recursos de la VM de armado. Los del script, que ya estan probados. */
const DEFAULTS = { vcpus: 8, memory_mb: 8192, disk_gb: 40 }

/**
 * Techo de tiempo. Una instalacion normal tarda cuarenta minutos; dos horas es
 * "algo se planto". Sin techo, un build trabado deja la fila viva para siempre y
 * bloquea todas las publicaciones siguientes, porque el preflight rechaza cuando
 * hay una activa.
 */
const MAX_INSTALACION_MS = 2 * 60 * 60 * 1000

/**
 * Que ediciones ofrece un ISO, con la rama, los drivers y la clave ya deducidos.
 * Es lo que llena el desplegable de la pantalla.
 */
async function edicionesDisponibles (isoFilename) {
  const isoPath = await isoLibrary.resolve(isoFilename)
  const virtioPath = await isoLibrary.driversIso()
  if (!virtioPath) {
    throw ApiError.badRequest('No hay ningún ISO virtio-win en la biblioteca del host. Corré `sudo ./templates/fetch-payload.sh`.')
  }
  const [imagenes, carpetas] = await Promise.all([
    windowsUnattend.edicionesDeIso(isoPath),
    windowsUnattend.carpetasVirtioDisponibles(virtioPath)
  ])
  return imagenes.map((im) => windowsUnattend.describirEdicion(im, carpetas))
}

/**
 * Lanza el armado. Devuelve la fila de `template_builds` para que la pantalla se
 * enganche a la barra.
 */
async function iniciarBuildWindows ({ actorId, isoFilename, index, productKey, nombre, vcpus, memoryMb, diskGb, enGratis, enPaga }) {
  // Se incluye `instalando`: dos VMs de armado a la vez son 16 vCPU y 16 GB de
  // este host, y ademas la segunda tendria que esperar igual a que la primera
  // libere el turno de conversion.
  if (await templatePublish.hayPublicacionActiva({ incluirInstalando: true })) {
    throw ApiError.conflict('Ya hay un armado en curso: esperá a que termine')
  }

  const isoPath = await isoLibrary.resolve(isoFilename)
  const virtioPath = await isoLibrary.driversIso()
  if (!virtioPath) {
    throw ApiError.badRequest('No hay ningún ISO virtio-win en la biblioteca del host. Corré `sudo ./templates/fetch-payload.sh`.')
  }

  const [imagenes, carpetas] = await Promise.all([
    windowsUnattend.edicionesDeIso(isoPath),
    windowsUnattend.carpetasVirtioDisponibles(virtioPath)
  ])
  const imagen = imagenes.find((i) => i.index === index)
  if (!imagen) throw ApiError.badRequest(`El ISO no tiene ninguna edición con el índice ${index}`)

  const descripcion = windowsUnattend.describirEdicion(imagen, carpetas)
  if (!descripcion.virtio_dir) {
    throw ApiError.badRequest(`No sé qué drivers virtio le corresponden a "${descripcion.name}"`)
  }
  if (!descripcion.virtio_disponible) {
    // Sin `viostor` de esa version, WinPE no ve el disco y el instalador se
    // planta en «no drives found» -- media hora despues y sin decir por que.
    throw ApiError.badRequest(`El ISO de virtio no trae drivers para "${descripcion.virtio_dir}": esta edición no se puede instalar en este host`)
  }

  // La clave es obligatoria y no se inventa: un `<ProductKey>` vacio hace
  // abortar al instalador con «Windows cannot read the ProductKey setting», y
  // una clave equivocada aborta con un error que tampoco apunta a la clave.
  const clave = productKey || descripcion.gvlk
  if (!clave) {
    throw ApiError.badRequest(`No conozco la clave GVLK de "${descripcion.name}" (${descripcion.edition_id}): pegala a mano`)
  }

  const slug = templatePublish.slugify(nombre)
  const vmName = `plantilla-${slug}`.slice(0, 64)
  if (await db('vms').where({ name: vmName }).first()) {
    throw ApiError.conflict(`Ya existe una VM llamada "${vmName}": borrala o elegí otro nombre de plantilla`)
  }

  const xml = windowsUnattend.construirAutounattend({
    imagen,
    productKey: clave,
    carpetaVirtio: descripcion.virtio_dir,
    computerName: 'CIBERCP-TMPL'
  })

  // La VM se crea VACIA y sin cargo. Vacia porque el sistema lo instala el
  // medio, y sin cargo porque es infraestructura del panel: cobrarsela al
  // administrador que arma el catalogo seria cobrar por fabricar el producto.
  const { row: vm } = await vmProvisioning.createVm({
    ownerId: actorId,
    body: {
      name: vmName,
      blank: true,
      vcpus: vcpus || DEFAULTS.vcpus,
      memory_mb: memoryMb || DEFAULTS.memory_mb,
      disk_gb: diskGb || DEFAULTS.disk_gb,
      billing_exempt: true,
    }
  })

  let buildId = null
  try {
    const kitPath = await templateKit.buildKitIso(vm.name, 'windows', { autounattendXml: xml })
    await db('vms').where({ id: vm.id }).update({ kit_iso_path: kitPath, updated_at: db.fn.now() })

    // `mountIso` redefine el dominio con el instalador en `sdc`, los drivers en
    // `sdd` y -- leyendo `kit_iso_path`-- el ISO de respuestas en `sde`, y le deja
    // el arranque en el cdrom. Es exactamente el dominio que arma
    // `build-windows.sh`, con el XML del panel en vez de uno a mano.
    await vmProvisioning.mountIso({ ...vm, kit_iso_path: kitPath }, isoFilename)
    await libvirtDomain.startDomain(vm.name)
    await db('vms').where({ id: vm.id }).update({
      last_known_state: 'running', state_synced_at: db.fn.now(), updated_at: db.fn.now()
    })

    ;[buildId] = await db('template_builds').insert({
      kind: 'build_windows',
      vm_id: vm.id,
      created_by: actorId,
      state: 'instalando',
      percent: 0,
      detail: 'Windows se está instalando solo. Mirá la consola si querés seguirlo.',
      params: JSON.stringify({
        name: nombre,
        iso: isoFilename,
        index,
        edition: descripcion.name,
        edition_id: descripcion.edition_id,
        rama: descripcion.rama,
        virtio_dir: descripcion.virtio_dir,
        // Donde se va a ofrecer la imagen cuando este lista. Viaja en los
        // params y no se pregunta al final porque el armado dura cuarenta
        // minutos y quien lo lanzo hace rato que cerro el dialogo.
        en_gratis: enGratis === true,
        en_paga: enPaga === true,
        // La clave NO se guarda: es publica, pero guardarla convierte a la fila
        // en un lugar donde buscar claves y no aporta nada -- se vuelve a deducir
        // de la edicion.
        vm_name: vm.name
      })
    })

    return await db('template_builds').where({ id: buildId }).first()
  } catch (err) {
    // Si el armado no llego a arrancar, la VM de build no tiene por que quedar
    // ocupando 40 GB y una IP privada.
    await vmProvisioning.deleteVm(vm).catch(() => {})
    throw err
  }
}

/**
 * Una pasada del vigilante. Encadena con la publicacion los builds cuya VM ya se
 * apago, y da por perdidos los que pasaron el techo de tiempo.
 *
 * Devuelve cuantos avanzo, para el log.
 */
async function vigilarBuilds () {
  const enCurso = await db('template_builds')
    .where({ kind: 'build_windows', state: 'instalando' })
    .select('id', 'vm_id', 'started_at', 'params')

  let avanzados = 0

  for (const build of enCurso) {
    const vm = build.vm_id ? await db('vms').where({ id: build.vm_id }).first() : null
    if (!vm) {
      await marcarError(build.id, 'La VM de armado ya no existe')
      continue
    }

    const estado = await libvirtDomain.domainState(vm.name).catch(() => null)

    if (estado === 'shut off') {
      avanzados++
      await encadenarPublicacion(build, vm)
      continue
    }

    // El techo se mide contra `started_at` de la base y no contra el reloj de
    // Node: la comparacion la hace MariaDB, que es donde las dos fechas viven en
    // la misma zona horaria (ver la nota 2 de `services/billing.js`).
    const [{ vencido }] = await db('template_builds')
      .where({ id: build.id })
      .select(db.raw('TIMESTAMPDIFF(SECOND, started_at, NOW()) > ? AS vencido', [MAX_INSTALACION_MS / 1000]))
    if (vencido) {
      await marcarError(build.id,
        'La instalación pasó las 2 horas sin terminar. La VM de armado queda encendida: entrá por la consola para ver en qué se plantó.')
      avanzados++
    }
  }

  return avanzados
}

async function marcarError (buildId, mensaje) {
  await db('template_builds').where({ id: buildId }).update({
    state: 'error', error: mensaje, finished_at: db.fn.now()
  })
  console.warn(`[plantilla] armado ${buildId}: ${mensaje}`)
}

/**
 * La VM se apago sola: ya esta sysprepeada y lista. Sigue por el MISMO camino
 * que una publicacion pedida a mano, incluido el preflight -- que ademas es lo
 * que rellena familia, variante, rama y minimos leyendo el disco.
 */
async function encadenarPublicacion (build, vm) {
  const params = typeof build.params === 'string' ? JSON.parse(build.params) : (build.params || {})

  const veredicto = await templatePublish.preflight(vm)
  if (veredicto.problemas.length) {
    await marcarError(build.id, `No se puede publicar la imagen recién armada: ${veredicto.problemas.join(' · ')}`)
    return
  }

  // El kit deja de tener sentido: la imagen ya lo consumio.
  await vmProvisioning.clearTemplateKit(vm).catch(() => {})
  // Y el instalador tampoco tiene por que seguir en la bandeja.
  await vmProvisioning.ejectIso({ ...vm, kit_iso_path: null }).catch(() => {})

  const sugerido = veredicto.sugerido
  const opciones = {
    name: params.name || vm.name,
    os_family: sugerido.os_family,
    os_variant: sugerido.os_variant,
    windows_branch: sugerido.windows_branch || params.rama || null,
    provisioner: sugerido.provisioner,
    min_disk_gb: sugerido.min_disk_gb,
    min_memory_mb: sugerido.min_memory_mb,
    default_user: sugerido.default_user,
    enabled: true,
    en_gratis: params.en_gratis === true,
    en_paga: params.en_paga === true
  }

  await db('template_builds').where({ id: build.id }).update({
    state: 'preparando', detail: 'La instalación terminó: publicando la imagen', percent: 0
  })

  const fresca = await db('vms').where({ id: vm.id }).first()
  await vmProvisioning.beginOp(fresca.id, 'provisioning')
  await templatePublish.publish(fresca, opciones, build.id)

  if (veredicto.avisos.length) {
    console.warn(`[plantilla] armado ${build.id} publicado con avisos: ${veredicto.avisos.join(' · ')}`)
  }
}

module.exports = {
  edicionesDisponibles,
  iniciarBuildWindows,
  vigilarBuilds,
  DEFAULTS,
  MAX_INSTALACION_MS
}
