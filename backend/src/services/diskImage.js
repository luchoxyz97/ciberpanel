'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const config = require('../config')
const hostInventory = require('./hostInventory')

const exec = promisify(execFile)

/** Ruta del disco de una VM, siempre calculada por el servidor -nunca aceptada del cliente. */
function vmDiskPath (vmName) {
  return path.join(config.infra.imagesPath, `${vmName}.qcow2`)
}

/** Guard identico al de `resolveImagePath` en templates.js: nunca salir del directorio de imagenes. */
function assertInsideImages (filePath) {
  const root = path.resolve(config.infra.imagesPath)
  const resolved = path.resolve(filePath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`${filePath} queda fuera de ${root}: operacion rechazada`)
  }
  return resolved
}

/** Clona un disco nuevo con backing file sobre la plantilla (no copia completa). */
async function cloneFromTemplate (templatePath, destPath) {
  assertInsideImages(destPath)
  await exec('qemu-img', ['create', '-f', 'qcow2', '-b', templatePath, '-F', 'qcow2', destPath])
}

/** Solo permite crecer: achicar un qcow2 en uso puede corromper el filesystem del guest. */
async function resizeDisk (diskPath, newSizeGb) {
  assertInsideImages(diskPath)
  const currentGb = await hostInventory.diskSizeGb(diskPath)
  if (currentGb != null && newSizeGb < currentGb) {
    throw new Error(`No se puede achicar el disco (${currentGb}G -> ${newSizeGb}G)`)
  }
  await exec('qemu-img', ['resize', diskPath, `${newSizeGb}G`])
}

async function deleteDisk (diskPath) {
  assertInsideImages(diskPath)
  await fs.unlink(diskPath).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
}

module.exports = {
  vmDiskPath,
  assertInsideImages,
  cloneFromTemplate,
  resizeDisk,
  deleteDisk,
  diskSizeGb: hostInventory.diskSizeGb
}
