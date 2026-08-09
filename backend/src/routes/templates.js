'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()
router.use(authenticate)

const baseSchema = z.object({
  name: z.string().min(1).max(128),
  os_family: z.enum(['linux', 'windows']),
  os_variant: z.string().max(64).optional(),
  logo_url: z.string().max(255).optional(),
  // Ruta al .qcow2. Se acepta absoluta o relativa a TEMPLATES_PATH.
  image_path: z.string().min(1).max(512),
  min_disk_gb: z.number().int().min(1).default(10),
  min_memory_mb: z.number().int().min(256).default(1024),
  default_user: z.string().max(64).optional(),
  provisioner: z.enum(['cloud-init', 'cloudbase-init', 'none']).optional(),
  // Rama de Windows. Cambia comportamiento real, no es una etiqueta: en la rama
  // CLIENTE la cuenta Administrator integrada la deshabilita capisp.dll en cada
  // `specialize`, y los Skip*OOBE rompen los FirstLogonCommands del build. Ver
  // la migracion 20260809000003_rama_windows_plantillas.
  windows_branch: z.enum(['client', 'server']).nullable().optional(),
  enabled: z.boolean().default(true)
})

/**
 * `refine` va afuera del objeto y no adentro: aplicado sobre el `z.object`
 * devuelve un `ZodEffects`, que no tiene `.partial()`, y el schema de PATCH se
 * arma justamente a partir de el.
 *
 * En el PATCH no se puede validar la coherencia con `os_family`, porque el
 * cuerpo puede traer solo uno de los dos campos. Esa combinacion la rechaza la
 * base: `windows_branch` es un enum y una plantilla Linux con rama declarada no
 * rompe nada -- es un dato sin sentido, no un estado invalido.
 */
const createSchema = baseSchema.refine((v) => v.os_family === 'windows' || !v.windows_branch, {
  message: 'windows_branch solo aplica a plantillas Windows',
  path: ['windows_branch']
})

const updateSchema = nonEmptyPatch(baseSchema.partial())


const listQuerySchema = z.object({
  os_family: z.enum(['linux', 'windows']).optional(),
  enabled: z.enum(['true', 'false']).optional()
}).merge(paginationSchema)

/**
 * Resuelve la ruta contra TEMPLATES_PATH y rechaza cualquier intento de salir
 * de ese directorio. Sin esto, un `image_path` con `../` permitiria apuntar el
 * catalogo a discos de VMs en produccion.
 */
function resolveImagePath (input) {
  const root = path.resolve(config.infra.templatesPath)
  const resolved = path.resolve(root, input)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw ApiError.badRequest(`image_path debe quedar dentro de ${root}`)
  }
  return resolved
}

/** Marca si el archivo existe realmente; el panel lo usa para avisar plantillas rotas. */
async function withFileStatus (row) {
  let exists = false
  let sizeBytes = null
  try {
    const st = await fs.stat(row.image_path)
    exists = st.isFile()
    sizeBytes = st.size
  } catch { /* archivo ausente: se reporta como exists=false */ }
  return { ...row, image_exists: exists, image_size_bytes: sizeBytes }
}

// Windows no corre cloud-init; su equivalente es Cloudbase-Init.
function defaultProvisioner (osFamily) {
  return osFamily === 'windows' ? 'cloudbase-init' : 'cloud-init'
}

router.get('/', authorize('templates.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q)

  const filtered = () => {
    const query = db('os_templates')
    if (q.os_family) query.where({ os_family: q.os_family })
    if (q.enabled !== undefined) query.where({ enabled: q.enabled === 'true' })
    return query
  }

  const [{ total }] = await filtered().count({ total: 'id' })
  const rows = await filtered().select('*').orderBy('name').limit(page.limit).offset(page.offset)

  return ok(res, await Promise.all(rows.map(withFileStatus)), pageMeta(page, Number(total)))
}))

router.get('/:id', authorize('templates.read'), asyncHandler(async (req, res) => {
  const row = await db('os_templates').where({ id: Number(req.params.id) }).first()
  if (!row) throw ApiError.notFound(`No existe la plantilla ${req.params.id}`)
  return ok(res, await withFileStatus(row))
}))

router.post('/', authorize('templates.write'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body
  const imagePath = resolveImagePath(body.image_path)

  if (await db('os_templates').where({ name: body.name }).first()) {
    throw ApiError.conflict(`Ya existe una plantilla llamada "${body.name}"`)
  }

  const [id] = await db('os_templates').insert({
    ...body,
    image_path: imagePath,
    provisioner: body.provisioner || defaultProvisioner(body.os_family)
  })

  await audit.record(req, { action: 'template.create', targetType: 'template', targetId: id, details: body })
  return created(res, await withFileStatus(await db('os_templates').where({ id }).first()))
}))

router.patch('/:id', authorize('templates.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('os_templates').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la plantilla ${id}`)

  const patch = { ...req.body }
  if (patch.image_path !== undefined) patch.image_path = resolveImagePath(patch.image_path)
  if (patch.name !== undefined) {
    const dup = await db('os_templates').where({ name: patch.name }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe una plantilla llamada "${patch.name}"`)
  }

  patch.updated_at = db.fn.now()
  await db('os_templates').where({ id }).update(patch)

  await audit.record(req, { action: 'template.update', targetType: 'template', targetId: id, details: req.body })
  return ok(res, await withFileStatus(await db('os_templates').where({ id }).first()))
}))

router.delete('/:id', authorize('templates.write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('os_templates').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la plantilla ${id}`)

  // A diferencia del FK (ON DELETE SET NULL), se bloquea el borrado si hay VMs
  // en uso: la Fase 2 clona el disco con backing file sobre este .qcow2, asi
  // que borrar la plantilla mientras tenga hijas activas las dejaria rotas.
  const [{ enUso }] = await db('vms').where({ template_id: id }).count({ enUso: 'id' })
  if (Number(enUso) > 0) {
    throw ApiError.conflict(`La plantilla ${id} tiene ${enUso} VM(s) creadas desde ella: no se puede borrar`)
  }

  await db('os_templates').where({ id }).del()
  await audit.record(req, { action: 'template.delete', targetType: 'template', targetId: id, details: { name: current.name } })
  return noContent(res)
}))

module.exports = router
