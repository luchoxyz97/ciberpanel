'use strict'

/**
 * El modelo del ciber: sesiones, clases de servicio y minutos.
 *
 * ------------------------------------------------------------------------
 * POR QUE UNA TABLA DE SESIONES Y NO UN PAR DE COLUMNAS EN `vms`
 * ------------------------------------------------------------------------
 *
 * Una sesion y una VM no son lo mismo, y confundirlas se paga rapido:
 *
 *  - Una sesion existe ANTES que su VM. Mientras espera en la cola no hay
 *    maquina todavia, y hay que poder decirle "sos el 4to" a algo.
 *  - Una sesion existe DESPUES que su VM. Cuando termina, la maquina se destruye
 *    y la fila de `vms` desaparece; la sesion tiene que sobrevivir para el
 *    historial, para el soporte y para saber cuanto se cobro.
 *  - Una sesion tiene su propio reloj, su clase y su cola, y nada de eso es una
 *    propiedad del hierro.
 *
 * ------------------------------------------------------------------------
 * LAS CREDENCIALES VIAJAN EN CLARO, Y ES DELIBERADO
 * ------------------------------------------------------------------------
 *
 * `password` guarda la contraseña del huesped **sin hashear**. En un panel de
 * cuentas eso seria un error grave; aca es el requisito: el cliente tiene que
 * poder VOLVER A VERLA en cualquier momento de su sesion --- se le fue la
 * pantalla, cerro el cartel, volvio de otra pestaña--- y ademas el boton de
 * "escribir la contraseña" tiene que poder tipearla adentro de la VM.
 *
 * No es una credencial durable: no da acceso a ninguna cuenta, no sirve fuera de
 * esa maquina, y muere con ella en menos de una hora. Guardar un hash haria
 * imposible mostrarla sin ganar nada -- el atacante que pueda leer esta tabla ya
 * tiene la base entera.
 *
 * ------------------------------------------------------------------------
 * LOS MINUTOS LLEVAN ORIGEN
 * ------------------------------------------------------------------------
 *
 * `users.minutos` es el banco, y **solo recibe minutos pagos**. Sin esa
 * distincion hay un agujero grande: alguien termina su sesion gratis al minuto
 * 2, se guarda 13, pide otra, repite, y en una tarde acumulo horas sin pagar.
 * Por eso el banco no es "minutos que sobraron" sino "minutos comprados que
 * sobraron", y la sesion gratis simplemente no acredita nada al terminar.
 */

exports.up = async function up (knex) {
  // --- El banco de minutos ---------------------------------------------------
  await knex.schema.alterTable('users', (t) => {
    // Decimal y no entero: se descuenta por segundo. Guardar minutos enteros
    // obligaria a redondear en cada corte y el error se acumularia sesion a
    // sesion, siempre para el mismo lado.
    t.decimal('minutos', 12, 4).notNullable().defaultTo(0)
      .comment('Banco de minutos PAGOS. Los gratis no entran nunca.')
    // Habilitacion de Windows: la da el pago, o el superadmin a mano.
    t.boolean('windows_habilitado').notNullable().defaultTo(false)
  })

  // --- Las clases de servicio ------------------------------------------------
  //
  // Una fila por clase y no dos columnas en `app_settings`: el dia que aparezca
  // una tercera clase --- "socios", "escuelas" --- se agrega una fila y no se
  // toca ni una linea de codigo.
  await knex.schema.createTable('clases_de_servicio', (t) => {
    t.increments('id').primary()
    t.string('clave', 32).notNullable().unique() // 'gratis' | 'paga'
    t.string('nombre', 80).notNullable()
    // El presupuesto de hierro. Es lo que decide el largo de la cola: no se
    // configura la cola, se configura cuanto hierro tiene la clase.
    t.integer('max_sesiones').notNullable().defaultTo(0)
    t.integer('max_vcpus').notNullable().defaultTo(0)
    t.integer('max_memoria_mb').notNullable().defaultTo(0)
    // Tope de tiempo por sesion, en minutos. 0 = sin tope (la clase paga).
    t.integer('minutos_por_sesion').notNullable().defaultTo(0)
    t.boolean('permite_windows').notNullable().defaultTo(false)
    t.boolean('permite_extender').notNullable().defaultTo(false)
    t.boolean('acredita_sobrante').notNullable().defaultTo(false)
      .comment('Si lo que sobra al terminar vuelve al banco. Falso en gratis: ahi esta el agujero.')
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
  })

  // --- Las sesiones ----------------------------------------------------------
  await knex.schema.createTable('sesiones', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
    t.integer('clase_id').unsigned().notNullable().references('id').inTable('clases_de_servicio')
    // Nullable y SIN cascada de borrado: la VM se destruye al terminar y la
    // sesion tiene que sobrevivir. Se pone a null a mano en `terminar`.
    t.integer('vm_id').unsigned().nullable()
    // Se guarda el nombre ademas del id por lo mismo que el libro mayor guarda
    // `vm_name`: en dos meses un id de una fila borrada no dice nada.
    t.string('vm_nombre', 64).nullable()
    t.string('familia', 16).notNullable().defaultTo('linux') // linux | windows

    t.enu('estado', ['en_cola', 'preparando', 'activa', 'terminada'], {
      useNative: false, enumName: null
    }).notNullable().defaultTo('en_cola')

    // El reloj. `vence_at` es el unico que decide: todo lo demas es historia.
    t.timestamp('solicitada_at').notNullable().defaultTo(knex.fn.now())
    t.timestamp('entregada_at').nullable()
    t.timestamp('vence_at').nullable()
    t.timestamp('terminada_at').nullable()
    // Ultima vez que se vio vivo el WebSocket de la consola. Es el latido que
    // distingue "cerro la pestaña" de "se fue".
    t.timestamp('visto_at').nullable()

    t.decimal('minutos_asignados', 12, 4).notNullable().defaultTo(0)
    t.decimal('minutos_devueltos', 12, 4).notNullable().defaultTo(0)
    t.string('motivo_fin', 32).nullable() // terminada | sin_tiempo | abandonada | admin | error

    // Credenciales del huesped, en claro y a proposito (ver la cabecera).
    t.string('usuario', 64).nullable()
    t.string('password', 128).nullable()

    t.timestamps(true, true)

    // Una cuenta no puede tener dos sesiones vivas: se comprueba en codigo con
    // un candado sobre la fila del usuario, pero el indice hace barata la
    // consulta y deja la intencion escrita.
    t.index(['user_id', 'estado'], 'idx_sesiones_usuario_estado')
    // La cola se ordena por esto.
    t.index(['clase_id', 'estado', 'solicitada_at'], 'idx_sesiones_cola')
    // El barrido pregunta por esto cada minuto.
    t.index(['estado', 'vence_at'], 'idx_sesiones_vencimiento')
  })

  // --- Semilla de las dos clases --------------------------------------------
  //
  // Los numeros salen de la cuenta del host: 24 nucleos y ~165 GB utilizables
  // despues de descontar las dos VMs que no son del ciber. A 2 vCPU y 2 GB por
  // escritorio Linux, con sobresuscripcion 3:1 de CPU, el orden es 35 sesiones.
  // Se reparten dejando margen sin asignar: el host tiene que respirar.
  await knex('clases_de_servicio').insert([
    {
      clave: 'gratis',
      nombre: 'Gratis',
      max_sesiones: 8,
      max_vcpus: 16,
      max_memoria_mb: 16 * 1024,
      minutos_por_sesion: 15,
      permite_windows: false,
      permite_extender: false,
      // FALSO, y es el renglon que tapa el agujero: terminar una sesion gratis
      // no acredita nada.
      acredita_sobrante: false
    },
    {
      clave: 'paga',
      nombre: 'Paga',
      max_sesiones: 22,
      max_vcpus: 44,
      max_memoria_mb: 100 * 1024,
      minutos_por_sesion: 0,
      permite_windows: true,
      permite_extender: true,
      acredita_sobrante: true
    }
  ])
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('sesiones')
  await knex.schema.dropTableIfExists('clases_de_servicio')
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('minutos')
    t.dropColumn('windows_habilitado')
  })
}
