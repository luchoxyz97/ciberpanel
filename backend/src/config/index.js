'use strict'

const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') })

function required (key) {
  const value = process.env[key]
  if (!value) throw new Error(`Falta la variable de entorno ${key} (ver .env.example)`)
  return value
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  server: {
    bindAddr: process.env.BIND_ADDR || '127.0.0.1',
    port: Number(process.env.PORT || 8080)
  },
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    database: required('DB_NAME')
  },
  jwt: {
    secret: required('JWT_SECRET'),
    refreshSecret: required('JWT_REFRESH_SECRET'),
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS || 30)
  },
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  // Datos de infraestructura relevados del host. El gateway 10.0.0.3 vive en el
  // bridge `wanip` y el MTU 1400 viene impuesto por el tunel WireGuard wg0.
  infra: {
    libvirtUri: process.env.LIBVIRT_URI || 'qemu:///system',
    bridge: process.env.VM_BRIDGE || 'wanip',
    gateway: process.env.VM_GATEWAY || '10.0.0.3',
    mtu: Number(process.env.VM_MTU || 1400),
    templatesPath: process.env.TEMPLATES_PATH || '/var/lib/libvirt/templates',
    imagesPath: process.env.IMAGES_PATH || '/var/lib/libvirt/images',
    // Seeds NoCloud (cloud-init) generados al aprovisionar; conviven con los
    // qcow2 pero en su propia carpeta para no ensuciar el listado de discos.
    seedIsoPath: process.env.SEED_ISO_PATH || '/var/lib/libvirt/images/seeds',
    dnsServers: (process.env.VM_DNS_SERVERS || '1.1.1.1,1.0.0.1').split(',').map(s => s.trim()).filter(Boolean),
    virshTimeoutMs: Number(process.env.VIRSH_TIMEOUT_MS || 15000),
    virshShutdownTimeoutMs: Number(process.env.VIRSH_SHUTDOWN_TIMEOUT_MS || 30000)
  },
  network: {
    // Tabla propia de nftables: separada de `ip filter`/`ip mangle`
    // (gestionadas por iptables-nft), para poder regenerarla completa sin
    // tocar reglas ajenas al panel.
    nftTableName: process.env.NFT_TABLE_NAME || 'vpscp',
    nftRulesPath: process.env.NFT_RULES_PATH || '/etc/vpscp/rules.nft',
    // Techo duro de puerto publico enrutable en esta infraestructura: nada por
    // encima de 35565 llega al host, asi que un forward mas alto se publica
    // pero nunca recibe trafico. Aplica tanto a los puertos que abre el usuario
    // como al rango ofuscado de abajo.
    publicPortMin: Number(process.env.PUBLIC_PORT_MIN || 1024),
    publicPortMax: Number(process.env.PUBLIC_PORT_MAX || 35565),
    // Rango para los puertos ofuscados de SSH/RDP: alto para no chocar con
    // servicios comunes, pero por debajo del techo enrutable.
    obfuscatedPortMin: Number(process.env.OBFUSCATED_PORT_MIN || 30000),
    obfuscatedPortMax: Number(process.env.OBFUSCATED_PORT_MAX || 35565),
    maxForwardsPerVm: Number(process.env.MAX_FORWARDS_PER_VM || 20),
    reconcileIntervalMs: Number(process.env.NETWORK_RECONCILE_INTERVAL_MS ?? 900000)
  },

  billing: {
    // Cada cuanto corre el ciclo de cobro: un minuto. El total NO depende de
    // esto -se prorratea por segundo transcurrido-, asi que cambiarlo solo mueve
    // cada cuanto se entera el usuario, no cuanto paga. Es tambien el retardo
    // maximo entre quedarse sin saldo y que se le suspendan las VMs.
    //
    // Bajarlo de 5 min a 1 min solo es sostenible porque los cargos se acumulan
    // en una fila de libro mayor por VM por dia (`billing.record` con
    // `aggregateDaily`). Con una fila por ciclo serian 1440 por VM por dia.
    cycleIntervalMs: Number(process.env.BILLING_CYCLE_INTERVAL_MS ?? 60000)
  }
}
