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

/**
 * Disco vacio, sin backing file: es el de una VM sin plantilla.
 *
 * `cloneFromTemplate` no sirve para esto porque su `-b` exige una imagen de la
 * cual colgar, y el punto de una VM vacia es justamente que no hay ninguna: el
 * sistema operativo lo instala una persona desde un ISO.
 */
async function createBlankDisk (destPath, sizeGb) {
  assertInsideImages(destPath)
  await exec('qemu-img', ['create', '-f', 'qcow2', destPath, `${sizeGb}G`])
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

/** Ruta de trabajo del disco de una reinstalacion, al lado del definitivo. */
function vmDiskTempPath (vmName) {
  return `${vmDiskPath(vmName)}.new`
}

/**
 * Pone en su lugar un disco que se construyo aparte.
 *
 * `rename(2)` y no "borrar y despues mover": dentro del mismo filesystem es
 * ATOMICO, asi que no existe ningun instante en el que la VM no tenga disco. Es
 * lo que hace que una reinstalacion interrumpida no pueda dejar una maquina sin
 * nada -- el miedo que durante mucho tiempo mantuvo la reinstalacion afuera del
 * producto.
 *
 * Los dos extremos pasan por `assertInsideImages`: un `rename` es tan capaz de
 * pisar un archivo ajeno como un `unlink`.
 *
 * El inode viejo se libera recien cuando nadie lo tiene abierto, asi que el
 * dominio TIENE que estar apagado antes de llamar a esto: si QEMU sigue vivo se
 * queda con el disco anterior y el usuario ve el sistema que acaba de borrar.
 */
async function promoteDisk (tempPath, finalPath) {
  assertInsideImages(tempPath)
  assertInsideImages(finalPath)
  await fs.rename(tempPath, finalPath)
}

module.exports = {
  vmDiskPath,
  vmDiskTempPath,
  cloneFromTemplate,
  createBlankDisk,
  resizeDisk,
  deleteDisk,
  promoteDisk,
  diskSizeGb: hostInventory.diskSizeGb
}
