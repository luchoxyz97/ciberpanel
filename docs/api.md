# API REST — LuchoVMs

Base URL: `https://api-vms.luchoxyz97.com/api` (en desarrollo, `http://192.168.15.2:8080/api`).

Todos los endpoints listados están implementados y en uso; la columna ✅ quedó por costumbre de
cuando el documento distinguía fases. No hay ninguna ruta que devuelva `501 NOT_IMPLEMENTED`.

---

## 1. Convenciones

### Respuestas

Éxito:
```json
{ "data": { ... } }
{ "data": [ ... ], "meta": { "page": 1, "limit": 25, "total": 42, "pages": 2 } }
```

Error:
```json
{ "error": { "code": "CONFLICT", "message": "...", "details": { ... } } }
```

### Códigos de error

| HTTP | `code` | Cuándo |
|---|---|---|
| 400 | `BAD_REQUEST` | Validación de Zod fallida; `details` trae `[{field, message}]` |
| 400 | `INVALID_JSON` | El cuerpo no es JSON parseable |
| 401 | `UNAUTHORIZED` | Falta el token, está vencido o es inválido |
| 403 | `FORBIDDEN` | Faltan permisos para **esta operación**. El panel lo muestra como error; la sesión sigue viva |
| 403 | `ACCOUNT_SUSPENDED` | La **cuenta** está suspendida. Lo devuelve cualquier endpoint, y también `/auth/login` y `/auth/refresh`. El panel cierra la sesión y vuelve al login con el motivo |
| 404 | `NOT_FOUND` | El recurso o la ruta no existen |
| 409 | `CONFLICT` | Unicidad, referencia entre tablas o estado incompatible |
| 409 | `CONFLICT` + `message_key` | Un límite de negocio. Hoy: `errors.vm.trialMaxVms` (la cuenta de prueba llegó a su tope de VMs) y los de capacidad del host |
| 413 | `PAYLOAD_TOO_LARGE` | Cuerpo mayor a 1 MB. Las dos rutas que reciben adjuntos de soporte (`POST /support/tickets` y `POST /support/tickets/:id/messages`) admiten 8 MB |
| 429 | `RATE_LIMITED` | Más de 20 peticiones a `/api/auth` en 15 minutos |
| 500 | `INTERNAL_ERROR` | Error no contemplado (con stack fuera de producción) |

### Autenticación

Todos los endpoints salvo `/api/health`, `/api/auth/login`, `/api/auth/refresh` y `/api/auth/logout` requieren:

```
Authorization: Bearer <access_token>
```

El **access token** es un JWT de 15 minutos. El **refresh token** es opaco, dura 30 días, se guarda hasheado (SHA-256) y **rota en cada uso**: al renovar, el anterior queda revocado. Cambiar la contraseña, el rol o suspender la cuenta revoca todas las sesiones activas del usuario.

El JWT lleva **solo** `sub`, `email` y `role`: no transporta nombre, saldo ni permisos. El middleware relee al usuario y sus permisos de la base **en cada request**, así que un cambio de rol o una suspensión rigen desde el request siguiente, sin esperar a que venza el token. `GET /auth/me` es la contracara de eso para el cliente: es el endpoint con el que el panel reconcilia su copia del usuario en cada arranque y cada vez que recupera el foco.

### Paginación

`?page=1&limit=25` (máximo `limit=100`; el pool de IPs y la bitácora usan 50 por defecto).

---

### Errores y idioma

El cuerpo de error lleva `code`, `message` y, cuando el error tiene una clave del
catálogo, `message_key`:

```json
{ "error": { "code": "BAD_REQUEST", "message": "Invalid data",
             "message_key": "errors.validation.invalidData",
             "details": [{ "field": "email", "message": "Invalid email" }] } }
```

El `message` se renderiza según `Accept-Language` (`es` o `en`, con respaldo en
español), incluidos los `details[].message` de validación. `message_key` está
para que un cliente pueda renderizar por su cuenta; el panel usa `message`.

Los mensajes que solo alcanza un superadmin operando infraestructura —bridges,
cutover, pool de IPs— siguen en español: agregarlos es sumar una clave en
`src/i18n/messages.js`, sin cambio de contrato.

---

## 2. Roles y permisos

Tres roles jerárquicos, con `level` numérico:

| Rol | `slug` | `level` | Permisos |
|---|---|---|---|
| Usuario | `user` | 10 | 23 |
| Administrador | `admin` | 50 | 53 (hereda los de Usuario) |
| Super Administrador | `superadmin` | 100 | 60 (todos) |

> Los números salen de `src/config/rbac.js` y se verifican con
> `SELECT role_id, COUNT(*) FROM role_permissions GROUP BY role_id`. La tabla
> decía 8/22/25, que era lo que había cuando se escribió.

**Regla de jerarquía**: nadie puede crear, promover ni editar a un usuario de nivel igual o superior al propio. El `superadmin` está exento. Además, solo un `superadmin` puede crear Administradores (`roles.assign.admin`).

### Catálogo de permisos

| Permiso | user | admin | superadmin |
|---|:-:|:-:|:-:|
| `templates.read` | ✔ | ✔ | ✔ |
| `vms.read.own` | ✔ | ✔ | ✔ |
| `vms.create` | ✔ | ✔ | ✔ |
| `vms.update.own` | ✔ | ✔ | ✔ |
| `vms.delete.own` | ✔ | ✔ | ✔ |
| `vms.power.own` | ✔ | ✔ | ✔ |
| `console.own` | ✔ | ✔ | ✔ |
| `users.read` | | ✔ | ✔ |
| `users.write` | | ✔ | ✔ |
| `credits.read.own` | ✔ | ✔ | ✔ |
| `credits.read.all` | | ✔ | ✔ |
| `credits.manage` | | ✔ | ✔ |
| `plans.read` | ✔ | ✔ | ✔ |
| `plans.manage` | | ✔ | ✔ |
| `billing.manage` | | | ✔ |
| `roles.read` | | ✔ | ✔ |
| `templates.write` | | ✔ | ✔ |
| `ippool.read` | | ✔ | ✔ |
| `vms.read.all` | | ✔ | ✔ |
| `vms.update.all` | | ✔ | ✔ |
| `vms.delete.all` | | ✔ | ✔ |
| `vms.power.all` | | ✔ | ✔ |
| `vms.suspend` | | ✔ | ✔ |
| `vms.transfer` | | ✔ | ✔ |
| `console.all` | | ✔ | ✔ |
| `audit.read` | | ✔ | ✔ |
| `users.delete` | | | ✔ |
| `roles.assign.admin` | | | ✔ |
| `ippool.write` | | | ✔ |
| `settings.manage` | | | ✔ |
| `network.bridges.read` | | ✔ | ✔ |
| `network.bridges.manage` | | | ✔ |
| `network.ports.manage.own` | ✔ | ✔ | ✔ |
| `network.ports.manage.all` | | ✔ | ✔ |
| `network.ports.manage.system` | | ✔ | ✔ |
| `network.egress.toggle.own` | ✔ | ✔ | ✔ |
| `network.egress.toggle.all` | | ✔ | ✔ |
| `network.resync` | | ✔ | ✔ |
| `network.cutover` | | | ✔ |
| `network.mode.manage` | | | ✔ |
| `vpn.read.own` | ✔ | ✔ | ✔ |
| `vpn.read.all` | | ✔ | ✔ |
| `vpn.manage.own` | ✔ | ✔ | ✔ |
| `vpn.manage.all` | | ✔ | ✔ |
| `vpc.read.own` | ✔ | ✔ | ✔ |
| `vpc.read.all` | | ✔ | ✔ |
| `vpc.manage.own` | ✔ | ✔ | ✔ |
| `vpc.manage.all` | | ✔ | ✔ |
| `quotes.read.own` | ✔ | ✔ | ✔ |
| `quotes.read.all` | | ✔ | ✔ |
| `quotes.create` | ✔ | ✔ | ✔ |
| `quotes.manage.own` | ✔ | ✔ | ✔ |
| `quotes.manage.all` | | ✔ | ✔ |
| `payments.create` | ✔ | ✔ | ✔ |
| `payments.read.own` | ✔ | ✔ | ✔ |
| `payments.read.all` | | ✔ | ✔ |
| `promo.redeem` | ✔ | ✔ | ✔ |

Los permisos `.own` / `.all` se distinguen en los handlers: sin `vms.read.all`, el listado de VMs queda filtrado al propio usuario.

> Cotizar lo puede hacer cualquier usuario: un presupuesto no crea ni reserva
> nada, es mirar la lista de precios con una calculadora al lado. Lo que sigue
> acotado por `plans.manage` es cotizar recursos **fuera del catálogo**, igual
> que armarlos de verdad — decidir el tamaño es decidir la factura.

---

## 3. Endpoints

### 3.1 Salud

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /health` | público |

```json
{ "data": { "status": "ok", "env": "development", "database": "up" } }
```

### 3.2 Autenticación — `/auth`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `POST /auth/login` | público |
| ✅ | `POST /auth/refresh` | público |
| ✅ | `POST /auth/logout` | público |
| ✅ | `GET /auth/me` | autenticado |

**`POST /auth/login`** — body `{email, password}`
```json
{ "data": {
  "access_token": "eyJ...",
  "refresh_token": "9Ax...",
  "refresh_expires_at": "2026-09-05T02:14:00.000Z",
  "user": { "id": 1, "email": "...", "full_name": "...", "status": "active", "credits": 0,
            "role": { "id": 3, "slug": "superadmin", "name": "Super Administrador" } }
} }
```
Usuario inexistente y contraseña incorrecta devuelven el **mismo** 401, para no revelar qué direcciones están registradas.

**`POST /auth/refresh`** — body `{refresh_token}`. Devuelve el mismo shape que el login con tokens nuevos. Reusar un refresh ya consumido da 401.

**`POST /auth/logout`** — body `{refresh_token}` → `{ "data": { "revoked": true } }`

**`GET /auth/me`** — devuelve el usuario con `role.level` y el array `permissions`, que el frontend usa para mostrar u ocultar acciones.

### 3.3 Roles — `/roles`, `/permissions`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /roles` | `roles.read` |
| ✅ | `GET /permissions` | `roles.read` |

`GET /roles` devuelve cada rol con su array `permissions` de slugs.

### 3.4 Usuarios — `/users`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /users` | `users.read` |
| ✅ | `POST /users` | `users.write` |
| ✅ | `GET /users/:id` | `users.read` **o** ser uno mismo |
| ✅ | `PATCH /users/:id` | `users.write` + jerarquía |
| ✅ | `DELETE /users/:id` | `users.delete` + jerarquía |
| ✅ | `GET /users/:id/usage` | `users.read` **o** ser uno mismo |

**`GET /users`** — filtros `?status=active|suspended`, `?role=user|admin|superadmin`, `?q=<texto>` (busca en email y nombre). Cada fila incluye `is_trial` como booleano de verdad, no como el 0/1 de MariaDB.

**`POST /users`**
```json
{ "email": "cliente@ejemplo.com", "password": "min-10-caracteres", "full_name": "Cliente",
  "role": "user", "status": "active", "credits": 50 }
```
La contraseña se hashea con bcrypt (cost 12) y nunca vuelve en ninguna respuesta. `credits` es el **saldo inicial** y entra como movimiento en el libro mayor, no como una columna suelta.

Una cuenta creada por un administrador nace con `is_trial: false`, al revés que una del registro público: quien tiene `users.write` y da de alta a una persona ya decidió que es un cliente.

**`PATCH /users/:id`** — acepta cualquier subconjunto de `{email, password, full_name, role, status, is_trial}`. **No acepta `credits`**: el saldo solo cambia por `POST /billing/users/:id/credits`, que además deja el movimiento asentado.

`is_trial` es el interruptor de «cuenta de prueba»: apagarlo a mano es la vía para habilitarle a alguien las funciones completas antes de que pague por la pasarela (cobro por transferencia, un acuerdo, una demo). Lo automático es al revés — un pago aprobado lo apaga solo.

**Solo aplica a cuentas de rol `user`.** Mandar `is_trial: true` sobre un administrador devuelve **400**, y cualquier PATCH que deje la cuenta con rol de administrador fuerza el `false` aunque no lo mencione: promover a alguien que estaba en prueba lo dejaría siendo un administrador de prueba, que es la misma incoherencia entrando por la otra puerta. Es 400 y no 403 porque no falta un permiso — un superadmin los tiene todos y tampoco puede.

**`DELETE /users/:id`** — 409 si el usuario tiene VMs asignadas (hay que transferirlas o eliminarlas primero). No podés borrar tu propio usuario.

**`GET /users/:id/usage`** — desde que las cuotas se eliminaron, devuelve el **resumen de facturación** (idéntico a `GET /billing/users/:id`). Ver §3.9.

### 3.5 Plantillas — `/templates`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /templates` | `templates.read` |
| ✅ | `GET /templates/:id` | `templates.read` |
| ✅ | `POST /templates` | `templates.write` |
| ✅ | `PATCH /templates/:id` | `templates.write` |
| ✅ | `DELETE /templates/:id` | `templates.write` |
| ✅ | `GET /templates/builds` | `templates.write` |
| ✅ | `GET /templates/builds/:id` | `templates.write` |
| ✅ | `POST /templates/builds` | `templates.write` |
| ✅ | `GET /templates/isos/:filename/editions` | `templates.write` |

**`POST /templates`**
```json
{ "name": "Debian 13", "os_family": "linux", "os_variant": "debian13",
  "logo_url": "/logos/debian.svg", "image_path": "debian-13-genericcloud.qcow2",
  "min_disk_gb": 10, "min_memory_mb": 1024, "default_user": "debian",
  "provisioner": "cloud-init", "enabled": true }
```

- `image_path` se resuelve contra `TEMPLATES_PATH` (`/var/lib/libvirt/templates`). Cualquier ruta que escape de ese directorio (`../`) devuelve 400 — sin esa comprobación, el catálogo podría apuntar a discos de VMs en producción.
- `provisioner` se autocompleta según `os_family`: `cloud-init` para Linux, `cloudbase-init` para Windows (cloud-init no corre en Windows).
- Las respuestas agregan `image_exists` y `image_size_bytes`, verificados contra el filesystem, para señalar plantillas rotas.
- `DELETE` borra **solo el registro del catálogo**, nunca el archivo `.qcow2`. Las VMs creadas desde esa plantilla quedan con `template: null`.

> El catálogo arranca **vacío**: `/var/lib/libvirt/templates` existe y está registrado como pool libvirt, pero todavía no se descargó ninguna imagen base.

#### Armar una plantilla desde el panel

`POST /templates` sigue siendo el alta **manual**: registra un `.qcow2` que ya está en el disco del
host. Lo que sigue es el camino por el que el archivo se produce sin consola, y desemboca en la misma
tabla.

Son dos recorridos que terminan igual:

1. **Cualquier sistema, instalado a mano.** VM vacía + ISO → `POST /vms/:id/prepare-template` →
   (opcional) `POST /vms/:id/type` → la VM se apaga sola → `POST /vms/:id/publish-template`.
2. **Windows desatendido.** `GET /templates/isos/:filename/editions` para elegir edición →
   `POST /templates/builds` → la VM se instala y se apaga sola → el backend **encadena la publicación
   solo**, sin otra llamada.

**`GET /templates/isos/:filename/editions`** — monta el ISO de solo lectura y lee `install.wim` (o
`install.esd`) con `wimlib-imagex`. Tarda segundos. Por cada edición devuelve `index`, `name`,
`edition_id`, y tres campos **deducidos**: `rama` (de `Installation Type`, no adivinada del nombre),
`virtio_dir` (de la versión y el build) y `gvlk`. Más `virtio_disponible`, que compara `virtio_dir`
contra las carpetas que el ISO de virtio del host realmente trae, y `probado`.

Son los cuatro parámetros que `templates/make-unattend.sh` recibe tecleados, y donde equivocarse no
daba ningún síntoma hasta que la imagen estaba construida horas después.

> **`gvlk` puede venir `null` y eso no es un error.** La clave va con la **edición**, no con el nombre
> del ISO: el medio `..._iot_enterprise_ltsc_...` tiene dos índices, y el 1 instala `EnterpriseS`
> mientras el 2 instala `IoTEnterpriseS`, que lleva otra clave. Lo que no está en la tabla no se
> inventa — una clave equivocada hace abortar al instalador con un error que no apunta a la clave.

**`POST /templates/builds`** → **202**. Crea la VM de armado (`plantilla-<slug>`, dueño el actor,
`billing_exempt`), genera el ISO de respuestas, arranca y devuelve la fila de `template_builds`.

```json
{ "name": "Windows Server 2022", "iso": "win2022.iso", "index": 2,
  "product_key": "VDYBN-...", "vcpus": 8, "memory_mb": 8192, "disk_gb": 40 }
```

`product_key` es opcional cuando la edición tiene `gvlk` conocida.

**`GET /templates/builds`** — `?active=true` devuelve solo lo que está en curso; sin el parámetro,
los últimos 20. Es lo que alimenta el banner de la pantalla de Plantillas, y lo que permite cerrar el
diálogo, irse y volver a mirar desde otro dispositivo.

Las fases de `state` son `instalando` → `preparando` → `convirtiendo` → `sellando` → `publicando` →
`listo`, más `error`. **Solo hay una a la vez**, porque `qemu-img convert` compite por el único disco
del host — pero `instalando` **no** cuenta como disco ocupado: ahí Windows se instala adentro de su
VM y no hay conversión, así que no bloquea publicaciones de otras VMs.

`percent` solo tiene sentido durante `convirtiendo` (sale del progreso de `qemu-img -p`). Durante
`instalando` es 0 y **no hay forma honesta de estimarlo**: Windows Setup no reporta nada hacia afuera.
Lo que se ofrece en su lugar es la consola de la VM de armado.

Si el backend se reinicia con un armado en curso, al arrancar la fila pasa a `error` y su `.parcial`
se borra. Sin eso quedaría en `convirtiendo` para siempre y bloquearía la cola.

### 3.6 Pool de IPs — `/ip-pool`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /ip-pool` | `ippool.read` |
| ✅ | `POST /ip-pool` | `ippool.write` |
| ✅ | `PATCH /ip-pool/:id` | `ippool.write` |
| ✅ | `DELETE /ip-pool/:id` | `ippool.write` |

**La fuente de verdad del pool es la tabla `ip_pool`.** Se da de alta y se consulta siempre contra la base; ningún endpoint lee `wg0.conf` ni la tabla de ruteo del host. Para cargar un lote grande de una vez existe `scripts/import-ips.js` (ver §5), que es una herramienta manual y puramente aditiva, no parte del flujo normal.

**`GET /ip-pool`** — filtro `?status=free|assigned|reserved`. El `meta` incluye `free` con el total de direcciones disponibles. El orden es por valor numérico de IP (`INET_ATON`), porque las direcciones son `/32` sueltas y no un rango contiguo.

```json
{ "data": [ { "id": 3, "ip_address": "38.180.185.99", "prefix_len": 32,
              "gateway": "10.0.0.3", "mtu": 1400, "status": "assigned",
              "assigned_vm_id": 4, "vm_name": "luchoxyz97" } ],
  "meta": { "page": 1, "limit": 50, "total": 17, "pages": 1, "free": 15 } }
```

- `status` no se puede pasar a `assigned` a mano: eso lo hace el alta de una VM, dentro de una transacción.
- No se puede borrar ni modificar una IP en estado `assigned`.
- Al dar de alta una IP, la respuesta incluye un `warning`: el panel **no toca** `wg0.conf`, así que la ruta `ip route add <ip>/32 dev wanip` hay que agregarla a mano.

### 3.7 VMs — `/vms`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /vms` | `vms.read.own` o `vms.read.all` |
| ✅ | `GET /vms/:id` | `vms.read.own` o `vms.read.all` |
| ✅ | `POST /vms` | `vms.create` |
| ✅ | `PATCH /vms/:id` | `vms.update.own` / `.all` |
| ✅ | `DELETE /vms/:id` | `vms.delete.own` / `.all` |
| ✅ | `POST /vms/:id/reinstall` | `vms.reinstall.own` / `.all` |
| ✅ | `POST /vms/:id/iso` | `vms.media.manage.own` / `.all` |
| ✅ | `DELETE /vms/:id/iso` | `vms.media.manage.own` / `.all` |
| ✅ | `GET /vms/:id/migrate-to-nat/preview` | `network.public_ip.manage` |
| ✅ | `POST /vms/:id/migrate-to-nat` | `network.public_ip.manage` |
| ✅ | `POST /vms/:id/password/reset` | `vms.password.reset.own` / `.all` |
| ✅ | `POST /vms/:id/start` | `vms.power.own` / `.all` |
| ✅ | `POST /vms/:id/shutdown` | `vms.power.own` / `.all` |
| ✅ | `POST /vms/:id/poweroff` | `vms.power.own` / `.all` |
| ✅ | `POST /vms/:id/reboot` | `vms.power.own` / `.all` |
| ✅ | `POST /vms/:id/suspend` | `vms.suspend` |
| ✅ | `POST /vms/:id/resume` | `vms.suspend` |
| ✅ | `POST /vms/:id/transfer` | `vms.transfer` |
| ✅ | `POST /vms/:id/console/ticket` | `console.own` / `.all` |
| ✅ | `GET /vms/:id/rdp` | `console.own` / `.all` |
| ✅ | `GET /vms/:id/usage` | `vms.read.own` / `.all` |
| ✅ | `POST /vms/:id/edit-preview` | `vms.update.own` / `.all` |
| ✅ | `POST /vms/:id/prepare-template` | `templates.write` |
| ✅ | `GET /vms/:id/publish-template/preview` | `templates.write` |
| ✅ | `POST /vms/:id/publish-template` | `templates.write` |
| ✅ | `POST /vms/:id/type` | `console.own` / `.all` |

#### Máquinas de prueba

Cada VM trae `created_by_trial` y `trial_delete_after`. La primera se pone al nacer, según si el
**dueño** era una cuenta de prueba en ese momento; la segunda es `null` hasta que la VM se suspende
por falta de saldo, y ahí pasa a ser la fecha exacta en que el barrido la borra.

Son dos preguntas distintas y por eso hay una marca en la VM en vez de consultar el `is_trial` del
dueño: la cuenta dice qué es **hoy**, la VM dice de dónde **viene**. La marca la limpia el primer
pago aprobado en todas las VMs del usuario —dice «es una VM de prueba», no «alguna vez lo fue»— y
`trial_delete_after` vuelve a `null` en cuanto una recarga la reanima.

El alta de una cuenta de prueba tiene además dos límites propios: **409**
(`errors.vm.trialMaxVms`) al pasarse de `app_settings.trial_max_vms`, contando **todas** sus VMs
sin mirar el estado —una apagada reserva el disco igual—, y **400**
(`errors.vm.trialPlanNotAllowed`) si el plan no admite cuentas de prueba. `POST /vms/:id/transfer`
comprueba el mismo cupo sobre quien recibe: transferir no crea una VM, pero le suma una.

#### Consolas — `POST /vms/:id/console/ticket` y `/ws/:kind/:id`

El ticket es de un solo uso, dura **30 segundos** y vive en memoria del proceso. El claim lleva
`{vmId, kind, userId}`: el `userId` es lo que permite revocarlo y lo que se revalida al canjearlo.

El upgrade del WebSocket **no pasa por Express**, así que no corre el middleware de autenticación.
Todo lo que ese middleware garantiza se verifica a mano en el canje: que el usuario exista, siga
`active` y siga teniendo `console.all` —o `console.own` sobre una VM propia—. Un ticket válido cuyo
dueño quedó suspendido en el ínterin devuelve **403**.

Una vez abierta, la conexión se vigila cada 30 s: `ping`/`pong` para cortar clientes que
desaparecieron sin cerrar, y cierre con **`1008`** para las consolas de usuarios que dejaron de
estar activos. Suspender una cuenta corta sus consolas abiertas en menos de medio minuto.

`PATCH /users/:id` con cambio de contraseña, de rol o suspensión revoca los refresh tokens **y** los
tickets de consola sin canjear.

#### Reinstalar — `POST /vms/:id/reinstall`

Vuelve a instalar la **misma plantilla**. Body: `{ confirm, ssh_public_key? }`, donde `confirm`
tiene que ser el **nombre exacto de la VM** — lo exige el servidor, no alcanza con la confirmación
del diálogo, porque destruye el disco igual que un borrado.

Devuelve la misma forma que `POST /vms` (`initial_password`, `initial_user`, `access_port`) más
`reinstalled: true`. Conserva nombre, UUID, MAC, IPs, puertos publicados, plan y ciclo de cobro.

Códigos: **409** si hay otra operación en curso, si la VM está suspendida o no la gestiona el
panel; **400** si `confirm` no coincide, si la plantilla ya no existe o si el disco actual no
alcanza para la imagen.

En una VM **sin plantilla** (creada con `blank`), este mismo endpoint **formatea**: no hay imagen a
la cual volver, así que borra y recrea el disco vacío del mismo tamaño. Devuelve `formatted: true` y
`booted_from_iso`, sin `initial_password` ni `initial_user` — no hay sistema que los cree. **El ISO
montado se conserva** y la VM arranca del instalador si había uno; si no, queda apagada. Sigue
exigiendo `confirm` con el nombre exacto.

#### Montar y expulsar un ISO — `POST` / `DELETE /vms/:id/iso`

`POST` recibe `{ iso_filename, restart_now? }` y `DELETE` recibe `{ restart_now? }`. El nombre se
resuelve contra el **listado real** del directorio (`GET /host/isos`), no concatenando rutas: pedir
uno que no existe —o un `../../etc/passwd`— da **404**.

Montar pone el CD como primer dispositivo de arranque y el disco como segundo; expulsar lo devuelve
al disco. Con la VM encendida el medio se cambia **en caliente** y la respuesta trae
`hot_applied: true|false` — si da `false`, el cambio quedó en la configuración persistente pero la
máquina que está corriendo sigue con el medio anterior, y hay que decírselo al usuario en vez de
mostrarle un nombre que su VM no tiene puesto.

`restart_now` hace un ciclo de apagado **real** (`shutdown`, `destroy` si no para, `start`). Un
`reboot` no sirve: es un reset dentro del mismo proceso QEMU y no relee la configuración.

Códigos: **409** si el XML de la VM no lo escribió el panel (`xml_gestionado_por_panel = false`, o
sea una máquina adoptada del host: regenerarlo le borraría lo configurado a mano), si está suspendida
o si se pide expulsar sin nada montado.

#### Detectar el sistema operativo — `POST /vms/:id/detect-os`

Devuelve `{ family, name, variant, windowsBranch, remotePort, source, accessPort? }`. `source` dice
por dónde se supo, y son tres canales en orden: `guest-agent` (lo dice el sistema corriendo),
**`disk`** (se leyó el disco con `virt-inspector`, sin que el huésped colabore) y `template` (se
dedujo de la plantilla). Si no hay ninguno, `family: 'unknown'` y **no se escribe nada** —pisar una
detección buena con `unknown` sería perder información.

Cuando la familia pasa de `unknown` a un sistema real, además **publica el puerto de acceso**
(`accessPort`), que es lo que quedaba prometido y sin hacer. En VMs sin IP pública devuelve `null`
porque no hay nada que publicar.

Nunca responde error por no poder detectar: es un `200` con `source: 'none'`.

#### Convertir una VM en plantilla — `/vms/:id/prepare-template` y `/publish-template`

Las dos mitades del camino manual. La primera le mete a la VM lo que el panel necesita; la segunda
convierte su disco en una plantilla del catálogo. Ver también §3.5.

**`POST /vms/:id/prepare-template`** — genera un ISO con el kit, lo monta en la bandeja `sde`, guarda
su ruta en `vms.kit_iso_path` y enciende la VM. Devuelve `{ kit_iso_path, os_family, comando }`.

El kit lleva `cloud-init` + `qemu-guest-agent` en Linux, y en Windows el `templates/payload/` entero
—`cloudbase-init`, drivers virtio, RDP— con su marcador `VPSCP_PAYLOAD`.

**No se dispara solo, y es a propósito**: el canal que lo dispararía, el agente de invitado, es una de
las cosas que el kit instala. En la VM donde hace falta, no está. Por eso el endpoint devuelve el
comando en vez de ejecutarlo, y por eso existe `POST /vms/:id/type`.

La ruta se guarda en la fila porque el dominio se **redefine** cada vez que se monta o expulsa un
medio: sin la columna, montar un ISO después le sacaría el kit a la VM sin que nadie lo pidiera.

Los dos kits terminan **apagando la máquina** (`sysprep /generalize /shutdown` en Windows, `poweroff`
en Linux). Ese apagado ES la señal de que se puede publicar, igual en las dos familias.

**`POST /vms/:id/type`** — teclea adentro de la VM por `virsh send-key`. `{ "text": "..." }` (máximo
256 caracteres) o `{ "key": "enter" | "tab" | "esc" | "backspace" | "win-r" }`.

Funciona **sin red, sin puertos y sin agente**, que es exactamente la situación de una VM recién
instalada. Pide `console.*` y no `templates.write`: es menos poder que abrir la consola gráfica, que ya
permite teclear lo mismo a mano.

Asume teclado **en-US**, el que fija el propio `autounattend.xml`. Un carácter que no se puede tipear
con esa distribución devuelve **400** y no se manda nada: omitirlo en silencio haría llegar un comando
al que le falta una letra, y el error que vuelve de adentro no se parecería en nada a la causa.

**`GET /vms/:id/publish-template/preview`** — el veredicto, sin escribir nada:
`{ problemas[], avisos[], sugerido, disco, espacio }`. Misma forma que `POST /vms/:id/edit-preview`.

`problemas` bloquea: dueño que no es administrador —publicar el disco de un cliente convertiría sus
archivos y sus claves en la base de todas las VMs futuras—, VM encendida, operación en curso, otra
publicación activa, o espacio insuficiente.

`avisos` no bloquea y es lo que hace útil la pantalla: qué le **falta** a la imagen. Ausencia de
cloud-init/cloudbase-init (la plantilla saldría con `provisioner: "none"`, o sea clones sin IP ni
contraseña), ausencia del guest agent, un Windows sin rastro de `sysprep`, y un Windows **sin drivers
virtio** — el más caro de los tres, porque el panel le da disco virtio a todos los clones y esa VM
nueva arrancaría en pantalla azul, un síntoma que no se parece a un problema de plantilla.

> **Cómo se averigua qué trae la imagen, y por qué son dos métodos.** En Linux alcanza con la base de
> paquetes de `virt-inspector`. **En Windows no sirve**: medido el 2026-08-20 contra
> `windows-10-ltsc-2021.qcow2` —construida por `payload/setup.ps1`, o sea que tiene todo— el inspector
> devuelve cinco entradas y tres son **GUIDs crudos**, porque para lo instalado por MSI no resuelve el
> `DisplayName`. Detectar por ahí habría puesto «esta imagen no trae cloudbase-init» en todas las
> plantillas Windows del panel. Lo estable son los directorios que dejan los instaladores:
> `Cloudbase Solutions`, `Qemu-ga`, `Virtio-Win`.

`sugerido` viene de `virt-inspector` y llena el formulario solo: familia, variante, rama, más
`min_disk_gb` calculado del **tamaño virtual** del origen — un overlay nunca puede ser más chico que
su backing file.

Con la VM encendida no se inspecciona el disco (se estaría leyendo algo que alguien está escribiendo),
y por eso tampoco se afirma que no haya sistema operativo: no se miró.

**`POST /vms/:id/publish-template`** → **202** con la fila de `template_builds`. El body son los
campos de `os_templates` **menos `image_path`**, que es justamente lo que este endpoint viene a no
pedirle a nadie: la ruta la decide el servidor. `replace_template_id` republica sobre una fila
existente.

El preflight se vuelve a correr en el servidor: el del formulario pudo mirarse hace diez minutos.

Tres reglas del pipeline que no se negocian:

1. **Se trabaja sobre una copia**, nunca sobre el disco de la VM origen: publicar no puede romper la
   máquina desde la que publicaste.
2. **La copia se aplana.** Si la VM nació de otra plantilla, su disco es un overlay; copiarlo tal cual
   publicaría una plantilla que *depende* de otra, y borrar la primera rompería en silencio a las
   nietas. `qemu-img convert` produce un archivo independiente. Sin `-c`: comprimir ahorraría disco
   pero se descomprimiría en **cada lectura de cada clon**, para siempre.
3. **Nunca se pisa un archivo publicado.** El nombre lleva fecha y sufijo, y el archivo viejo se
   conserva mientras tenga hijas colgadas.

El sellado usa `virt-sysprep` con una lista **explícita** y no `defaults` —que cambia entre versiones
de libguestfs—. La operación que más importa es `cloud-init`: sin borrar `/var/lib/cloud`, cloud-init
cree que ya corrió y los clones arrancan sin contraseña y sin red. En Windows el sellado se **omite**:
ahí no generaliza `virt-sysprep` sino el `sysprep` de adentro, y el preflight ya avisó si no corrió.

#### Migrar una VM del modelo anterior a NAT — `/vms/:id/migrate-to-nat`

Sólo para las VMs cuyo bridge es `dedicated_ip`, donde la IP pública está configurada **adentro del
huésped**. `GET .../preview` devuelve `{ aplicable, problemas, avisos, destino }` sin escribir nada;
`POST` aplica y devuelve la VM más `migration` y `next_steps` con la IP privada y el gateway
concretos.

Exige la VM **apagada**: cambia la interfaz que ve el sistema operativo. Después de aplicar, el
huésped arranca **sin red** hasta que alguien entre por consola a reconfigurarla — el procedimiento
está en `docs/runbook-network.md`.

#### Restablecer la contraseña — `POST /vms/:id/password/reset`

Body: `{ confirm, username?, current_password? }`. Devuelve `{ status, mode, username, password,
notes }` — la contraseña **una sola vez**.

`mode` es `online` (VM encendida, por el guest agent) u `offline` (VM apagada, el host escribe en
el disco). **En Windows sólo hay camino online**: con la VM apagada devuelve **409** pidiendo que
se encienda. En Linux el camino online además habilita `PasswordAuthentication` en sshd y lo
informa en `notes`.

`current_password` **sólo se exige cuando el actor no es el dueño de la VM**. Al dueño no: con ese
mismo token puede borrar la máquina entera. El aviso por correo va siempre **al dueño**, no a quien
ejecutó la acción.

#### Editar una VM — `PATCH /vms/:id`

Acepta `plan_id`, `vcpus`/`memory_mb`/`disk_gb`, `public_ip` y `name`. **Siempre con la VM
apagada**: el disco, el bridge de la interfaz y el nombre del dominio no se pueden mover en
caliente sin dejarla en un estado incoherente.

- `plan_id` y los recursos sueltos son **mutuamente excluyentes** (400): con dos fuentes para el
  mismo dato se termina cobrando un tamaño y entregando otro. Los recursos sueltos exigen
  `plans.manage` y convierten la VM en «a medida».
- **El disco nunca se achica.** Un plan con menos disco que el actual se rechaza con 400 nombrando
  los dos tamaños; reducirlo exigiría haber reducido antes el sistema de archivos desde adentro, y
  el panel no puede saber si se hizo.
- `public_ip` alterna entre IP dedicada y NAT: libera o toma una IPv4 del pool, mueve la interfaz
  de bridge (con `<port isolated='yes'/>` en NAT) y **convierte los puertos**. Hacia NAT, público y
  privado se igualan y el SSH/RDP ofuscado pasa a su puerto real; hacia internet, el puerto de
  acceso se vuelve a ofuscar — la spec no permite exponer el 22/3389 en su valor por defecto.
- La respuesta trae `network_changed`, `renamed_from` y `notes`.

**La configuración de red de adentro del huésped se aplica al ENCENDER**, no al editar: con la VM
apagada no hay a quién escribirle. `POST /vms/:id/start` reconcilia la red por guest agent en cada
arranque (idempotente), lo que además cubre el hueco de `reassignIp`, que cambiaba la IP en la base
y en el firewall y dejaba la VM sin red sin decirlo. Si el guest agent no responde, el cambio se
aplica igual pero la VM arranca con la red vieja y hay que arreglarla desde la consola del panel: el
preview lo avisa antes de confirmar.

**`POST /vms/:id/edit-preview`** toma el mismo body y devuelve qué pasaría sin aplicarlo:
`aplicable`, `problemas` (impedimentos), `avisos` (consecuencias que no bloquean), la tarifa antes
y después, los recursos resultantes, el cambio de red y **el destino de cada puerto**.

**`GET /vms/:id/usage`** — consumo real: cuánto de lo asignado está usando la VM **ahora**.

```json
{ "data": {
  "running": true,
  "cpu":    { "percent": 1.5,  "used_vcpus": 0.12, "total_vcpus": 8 },
  "memory": { "percent": 67.4, "used_mb": 5175, "total_mb": 7678 },
  "disk":   { "percent": 5.2,  "used_gb": 15.1, "total_gb": 288, "allocated_gb": 300 }
} }
```

Va **aparte de `GET /vms/:id`** porque son tres procesos externos (`virsh domstats`,
`virsh dommemstat` y `guest-get-fsinfo`) contra el sub-milisegundo de la fila en la base: medido,
17 ms contra 8 ms. Metido adentro le pondría ese costo al listado y al buscador.

Cada métrica es **`null` por separado** cuando no se pudo medir, y eso significa «no se sabe», no
cero. Tres casos normales:

- **`cpu: null` en la primera lectura.** El porcentaje sale de la *diferencia* entre dos muestras
  de `cpu.time`; con una sola no hay contra qué restar. El panel la pide cada 5 s, así que la
  segunda llega enseguida.
- **`memory: null` la primera vez en Windows.** Las estadísticas del virtio-balloon no se publican
  hasta que se habilita el período de recolección, y libvirt no lo hace solo: el backend lo habilita
  al vuelo (`dommemstat --period 5 --live`, inocuo y reversible) y la lectura siguiente ya trae
  datos.
- **`disk: null` sin guest agent.** Es el único que sabe cuánto hay escrito adentro; el qcow2 del
  host no sirve, porque crece con todo lo que se escribió alguna vez y no se achica al borrar.

`disk.total_gb` es lo que ve el huésped y puede ser **menor** que `allocated_gb` si la partición no
se extendió en el primer arranque. El panel avisa cuando la diferencia pasa el 5%: si no, el usuario
ve 288 GB donde pagó 300 y parece un error de facturación.

**El estado siempre sale de libvirt, y se sincroniza de paso.** Tanto el listado como `GET /vms/:id`
devuelven `live_state` consultado en el momento, y escriben lo que ven en `last_known_state` +
`state_synced_at` si difiere de lo guardado. Por eso los dos campos vienen con el mismo valor: la
respuesta ya refleja lo que quedó en la base.

El listado resuelve todas las máquinas con un único `virsh list --all` (cacheado 2 s), así que su
costo no crece con la cantidad de VMs; `GET /vms/:id` paga un `domstate`.

Sin esta sincronización `last_known_state` solo lo escribían las acciones del panel, y quedaba
mintiendo para siempre en dos casos: cuando el huésped se apaga solo, y cuando el apagado del panel
se pasa de `VIRSH_SHUTDOWN_TIMEOUT_MS` (30 s — Windows tarda más). El síntoma era una VM apagada a la
que el panel se negaba a asignarle una IP pública repitiendo "la VM tiene que estar apagada".

Las marcas de operación (`provisioning`, `deleting`) viven en esa misma columna y **no** se
sobrescriben con lo que diga libvirt: son las que impiden que se toque una VM en pleno alta o baja.

```json
{ "data": {
  "id": 4, "libvirt_uuid": "735fd552-...", "name": "luchoxyz97",
  "vcpus": 4, "memory_mb": 8192, "disk_gb": 200,
  "owner": { "id": 1, "email": "..." },
  "template": null,
  "network": { "ip_pool_id": 3, "ip_address": "38.180.185.99", "prefix_len": 32,
               "gateway": "10.0.0.3", "mtu": 1400, "bridge": "wanip" },
  "admin_suspended": false, "managed": false,
  "last_known_state": "running", "live_state": "running", "spice_port": 5900
} }
```

`managed: false` marca una VM **adoptada**: existía en el host antes del panel, se muestra pero no se modifica.

`admin_suspended` es la suspensión administrativa (motivos legales, falta de pago) y es independiente del estado real de libvirt.

#### Elegir la red al crear una VM

`POST /vms` acepta **`public_ip: boolean`**. Ausente o `false` = IP privada con NAT compartida, que
es el modo por defecto; `true` pide una IPv4 dedicada del pool, que **se cobra aparte** y no
requiere ningún permiso especial (no es una atribución, es una compra: la limitan el saldo y que
queden IPs libres).

No es `network_bridge_id` porque un usuario común no puede leer `/network/bridges` —es un permiso
de infraestructura— así que pedirle un id sería pedirle un dato que no tiene forma de conocer;
además el id es topología, y la decisión del usuario («con IP pública o sin ella») es estable
aunque mañana haya tres bridges NAT. `network_bridge_id` sigue existiendo como camino de
administrador, exige `network.bridges.read`, y **es mutuamente excluyente con `public_ip`**: mandar
los dos devuelve 400.

`ip_pool_id` (elegir *cuál* IP, con `ippool.read`) implica `public_ip: true`; combinarlo con
`public_ip: false` devuelve 400.

La respuesta del alta trae `access_port` —el puerto de acceso en cualquiera de los dos modos— y
`obfuscated_ssh_port`, que **solo lleva valor con IP dedicada**: en NAT no hay nada que ofuscar
porque internet no llega.

#### Puertos según el modo

`POST /vms/:id/ports` se comporta distinto según la red de la VM:

| | IP dedicada | NAT |
|---|---|---|
| `public_port` distinto del privado | permitido (hay DNAT) | **400**: el puerto es uno solo |
| Techo de 35565 | se valida | no aplica |
| Rango 30000-35565 reservado | se rechaza | no aplica |
| Qué habilita la regla | tráfico **desde internet** | tráfico **desde la red interna** |

Una VM NAT nunca recibe un DNAT: no hay forma de publicarle un puerto a internet.

### 3.9 Planes y créditos — `/plans`, `/billing`

Las **cuotas por usuario ya no existen**. Lo que limita a una persona es su saldo: cada VM consume créditos por hora mientras existe, encendida o apagada.

Eso no es lo mismo que decir que no hay topes. Crear una VM pide **dos**
condiciones, y son preguntas distintas: `billing.assertCanAfford` (¿puede
pagarlo?) y `hostCapacity.assertCabe` (¿el host lo sostiene?). La segunda es del
servidor, no del usuario, y vive en §3.16.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /plans` | `plans.read` (los deshabilitados solo con `plans.manage`) |
| ✅ | `POST /plans` · `PATCH /plans/:id` · `DELETE /plans/:id` | `plans.manage` |
| ✅ | `GET /billing/me` | `credits.read.own` |
| ✅ | `GET /billing/users/:id` · `/transactions` | `credits.read.all` **o** ser uno mismo |
| ✅ | `POST /billing/users/:id/credits` | `credits.manage` |
| ✅ | `GET /billing/settings` | `plans.read` |
| ✅ | `PUT /billing/settings` | `billing.manage` (solo superadmin) |
| ✅ | `POST /billing/run-cycle` | `billing.manage` — fuerza un ciclo de cobro (soporte) |

**`GET /billing/me`**
```json
{ "data": {
  "balance": 37.5, "currency": "créditos", "suspend_below": 0,
  "hourly_burn": 0.0137,
  "runway_hours": 2737.2, "is_trial": false,
  "usage": { "vms": 2, "vcpus": 3, "memory_mb": 6144, "disk_gb": 60 }
} }
```
`runway_hours` en `null` significa **sin consumo** (autonomía indefinida), no cero.

El consumo viaja **solo por hora**. Salían también `minute_burn`, `daily_burn` y `monthly_burn`
—el mismo número por un factor de tabla—, y desde que la unidad de venta se elige
(`billing_settings.price_unit`) la lista tendría que crecer una entrada por unidad. El frontend
tiene la tabla de conversión y muestra la que corresponda.

`is_trial` viaja acá y no en `GET /auth/me` porque esta respuesta ya es «las condiciones económicas
de esta cuenta», que es exactamente lo que el trial es. Lo usa el asistente de alta para avisar que
la máquina se borra si la cuenta se queda sin saldo.

**`price_unit`** (en `GET`/`PUT /billing/settings`) — `minute` · `hour` · `day` · `month` · `year`,
por defecto `month`. Decide en qué unidad de tiempo se **escribe y se muestra** un precio en todo el
panel: catálogo, asistente de alta, detalle de una VM, resize y tablero.

**No cambia lo que se cobra.** La tarifa se guarda siempre por hora (`plans.price_per_hour`,
`vms.hourly_rate`) y se cobra prorrateada por segundo. Un plan de 10 por mes pasa a leerse 0,0137
por hora y sigue costando exactamente lo mismo. Va en `billing_settings` junto a
`currency_position` porque es la misma clase de decisión: cómo se escribe un importe acá.

Las tarifas se guardan con `decimal(18,10)` y no `(12,6)`: escribir un precio en una unidad grande
lo DIVIDE para llegar a la horaria, y con seis decimales «5 por mes» volvía a leerse 4,999770. Los
importes de dinero (`users.credits`, `credit_transactions.amount`) siguen con seis, que es la
escala de la plata.

El ciclo de cobro corre **cada minuto** y prorratea por segundo. Aparte corre el barrido de VMs de prueba vencidas, cada `TRIAL_SWEEP_INTERVAL_MS` (1 h por defecto) — pero lo que decide **cuándo** se borra una VM es su `trial_delete_after`, no esa cadencia; la cadencia solo dice cuánto tarda en ejecutarse algo ya vencido. Ver §5.

Los cargos de una VM se acumulan
en **una fila de `credit_transactions` por día**; las recargas y ajustes nunca se agregan. Por eso
el libro se ordena por `COALESCE(updated_at, created_at)`: la fila del día se sigue actualizando
después de creada.

**`GET /plans`** — cada plan trae `price_per_public_ip_hour` (su propio precio de IP pública, o
`null` si sigue al global) más `effective_public_ip_price_per_hour`, que es el valor ya resuelto.
Para mostrar un precio usar siempre el `effective_*`: la regla de herencia la resuelve el servidor.
Todos los precios viajan **por hora**; la conversión a la unidad de venta la hace el frontend. En `PATCH`, mandar `null` limpia el override — que **no** es lo mismo que
mandar `0` («la IP va incluida en este plan»).

Cada plan trae además `trial_allowed` y, ya resuelto para **quien pregunta**, `selectable` +
`not_selectable_reason` (`'trial'` o `null`):

```json
{ "id": 4, "name": "Alto rendimiento", "trial_allowed": false,
  "selectable": false, "not_selectable_reason": "trial" }
```

`trial_allowed` es el opuesto de `enabled` en su intención: aquel saca el plan del catálogo —el GET
lo filtra para quien no tiene `plans.manage`— y este lo **deja a la vista sin poder elegirse**,
porque el plan que una cuenta de prueba no puede tomar es justamente el argumento para que pague.
Por eso el GET **no** filtra por él.

La elegibilidad se resuelve en el servidor y no en la pantalla por el mismo motivo que los
`effective_*`, y por uno más fuerte: el frontend no tiene forma confiable de saber si el usuario es
trial. `AuthUser` no trae el flag y el `reason` de `/network/options` está enmascarado por
precedencia.

Elegir un plan con `selectable: false` devuelve **400** (`errors.vm.trialPlanNotAllowed`), tanto en
el alta como en el resize: sin lo segundo lo primero no sirve de nada, porque se crearía en el plan
chico para agrandarlo enseguida. Es **ganarlo** lo que se bloquea, no tenerlo — una VM que ya está
en un plan vedado se puede seguir editando.

**`POST /billing/users/:id/credits`** — `{ "amount": 50, "kind": "topup|adjustment|refund", "description": "..." }`. Un monto negativo exige `kind: "adjustment"`. Recargar reanuda solas las VMs que estaban suspendidas **por falta de saldo** (no las suspendidas a mano por un administrador), y de paso les borra la fecha de eliminación si eran de prueba: una VM que volvió a andar no puede seguir con su sentencia escrita.

Ojo que este camino **no** saca del trial: es una acreditación a mano, no un pago verificado. Eso lo hace un pago aprobado por la pasarela, que además limpia la marca `created_by_trial` de todas las VMs del usuario.

**`DELETE /plans/:id`** — 409 si alguna VM usa el plan. Se pide deshabilitarlo (`enabled: false`) en vez de borrarlo, así deja de ofrecerse sin perder de dónde salió cada VM.

**`POST /vms`** — o `plan_id`, o los tres recursos (`vcpus`, `memory_mb`, `disk_gb`). Con plan, los recursos salen del plan y lo que se mande aparte se ignora. Sin plan hace falta `plans.manage`. Devuelve **402 `INSUFFICIENT_CREDITS`** si el saldo no alcanza para al menos un ciclo de cobro — hoy, un minuto.

### 3.10 Red — `/network`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /network/options` | `vms.create` |
| ✅ | `GET /network/mode` | solo sesión (respuesta recortada sin `network.mode.manage`) |
| ✅ | `PUT /network/mode` | `network.mode.manage` (solo superadmin) |
| ✅ | `GET /network/host-interfaces` | `network.mode.manage` |
| ✅ | `GET /network/bridges` · `/:id` | `network.bridges.read` (admin) |
| ✅ | `POST /network/resync` | `network.resync` |
| ✅ | `POST /network/cutover` | `network.cutover` (solo superadmin, una sola vez) |

**`GET /network/options`** es lo que consulta el asistente de alta: qué opciones de red tiene una
VM y cuánto cuestan. **No** es un `/network/bridges` recortado, es otro recurso — al usuario no le
interesa qué bridges hay ni tiene por qué saber que existe un `vmlan`, y así la topología (subredes,
gateways, la IP de salida compartida) nunca sale del backend.

```json
{ "data": {
  "public_ip": { "available": true, "reason": null, "price_per_hour": 0.010959 },
  "private": { "available": true },
  "operation_mode": "provider"
} }
```

`free_ips` (cuántas quedan en el pool) se agrega **solo** para quien tiene `ippool.read`: es
información de capacidad. Al usuario le alcanza con `available`, que es lo que le permite al panel
deshabilitar el checkbox y explicar por qué, en vez de dejarlo completar el formulario para fallar
con un 409 al confirmar.

`reason` dice **por qué** no se puede, y es `null` cuando sí se puede. Un booleano solo dejó de
alcanzar cuando hubo más de un motivo: los tres se arreglan de formas distintas y el mensaje
equivocado manda a esperar algo que no desbloquea nada.

| `reason` | Significa | Se arregla |
|---|---|---|
| `no_bridge` | No hay bridge de IP dedicada habilitado en el host | Lo configura un administrador |
| `trial` | La cuenta todavía no hizo ninguna compra | Recargando por Mercado Pago, o un ticket de soporte |
| `no_ips` | El pool está sin direcciones libres | Esperar a que se libere una |
| `disabled` | El operador apagó la oferta | Preguntarle a él: no se destraba pagando ni esperando |
| `homelab` | **El panel corre sobre una red privada: no hay pool** | Nada. No es una situación, es cómo está armado el panel |

`homelab` va **primero que todos**, incluso que `disabled`, porque es el único que no describe una
situación transitoria. Con la oferta apagada la dirección puede volver; acá no hay ninguna que
esperar, y decir «por el momento» mandaría a la gente a abrir un ticket por algo que no va a pasar.
El rechazo del backend tiene su propia clave por lo mismo (`errors.vm.publicIpNotInHomelab`).

La precedencia del resto es esa: el trial va **antes** que `no_ips` porque es la condición del usuario y
tiene una acción clara de su lado — decirle que no quedan IPs a alguien que igual no podría pedirla
sería mandarlo a esperar algo que no lo desbloquea.

> El motivo se calcula para **quien pregunta**, no para el futuro dueño de la VM. Un administrador
> dando de alta una máquina para otra persona ve sus propias condiciones; quien decide de verdad es
> `vmProvisioning.createVm`, que mira al dueño. Por lo mismo, `reason === 'trial'` **no** es un
> predicado confiable de «soy una cuenta de prueba»: queda enmascarado por la precedencia. Para eso
> está `is_trial` en `GET /billing/me`.

#### Modo de operación — `/network/mode`

Proveedor (pool de IPv4 públicas por el túnel) o laboratorio (NAT puro sobre una red privada, sin
ninguna dirección pública). Ver `README.md` §«Modo de operación» y `docs/runbook-network.md`.

**La lectura no pide permiso más allá de la sesión**, y no es un descuido: el modo decide qué le
muestra el panel a *todo* el mundo —si el asistente ofrece IP pública, si el detalle de una VM habla
de internet o de la red de casa, si el menú tiene «IPs públicas»—, así que cada pantalla necesita
saberlo. Lo que se publica es cómo está armado el panel, no cómo está armada la red:

```json
{ "data": { "operation_mode": "homelab", "publish_address": "192.168.1.50",
            "public_hostname": "casa.duckdns.org", "offers_public_ip": true } }
```

Las dos direcciones salen para cualquier sesión, y es deliberado: son literalmente lo que el usuario
escribe en su cliente de SSH para entrar a su propia máquina. Esconderlas dejaría al panel
publicando un puerto sin decir dónde. En modo proveedor van `null` —ahí la dirección es la de cada
VM, y esa ya la trae el detalle de la VM.

**Son dos cosas distintas.** `publish_address` es donde el **firewall recibe** y tiene que ser una
IPv4: se interpola cruda en `ip daddr … dnat to …`, y nftables no sabe re-resolver un nombre —uno
que no resuelva invalida el ruleset *entero*. `public_hostname` es lo que el panel **le dice a una
persona**, acepta un dominio o un DDNS, y **nunca entra al ruleset**; el generador ni lo recibe.
Hacen falta las dos porque el router hogareño típico no hace NAT loopback.

Con `network.mode.manage` se agregan los valores **crudos** de la fila (`uplink_interface`,
`publish_address_raw`, `public_hostname_raw`, `trusted_cidrs`, `public_port_max`, `reserved_host_ports`,
`vpn_endpoint_host`, `vpn_mtu`) y un objeto `effective` con los **resueltos**. Hacen falta los dos:
vacío significa «usá el default del modo», y si el formulario recibiera solo los resueltos, abrirlo
y guardar sin tocar nada convertiría cada default en un valor fijo para siempre.

**`PUT /network/mode`** guarda todo junto, en una transacción, y regenera el ruleset entero. Son
decisiones de un solo movimiento: alternar sin cargar la interfaz de salida deja a las máquinas sin
internet, y sin la dirección de publicación las deja sin puertos.

| Campo | Tipo | Vacío significa |
|---|---|---|
| `operation_mode` | `"provider"` \| `"homelab"` | — (obligatorio) |
| `uplink_interface` | nombre de interfaz | `wg0` · **obligatorio en `homelab`** |
| `publish_address` | IPv4 | — · **obligatorio en `homelab`** |
| `public_hostname` | IP o nombre de dominio | el panel anuncia la de la LAN · solo en `homelab` |
| `trusted_cidrs` | CIDR separados por coma | nadie |
| `public_port_max` | 1–65535 | 35565 / 65535 según el modo |
| `reserved_host_ports` | puertos separados por coma | solo los del panel |
| `vpn_endpoint_host` | IP o nombre de dominio | `VPN_ENDPOINT_HOST` |
| `vpn_mtu` | 576–9000 | `VPN_MTU` / 1420 |

Rechaza con 400 los `trusted_cidrs` que se superponen con una subred NAT o con el pool de la VPN, y
**nombra cuál choca**: un `set` de nftables con `flags interval` rechaza elementos solapados, y un
set inválido invalida el ruleset *entero* al validar —`nftApply` deja la tabla vigente intacta y el
panel cree que aplicó.

`public_hostname` **no se valida contra el DNS**, por el mismo motivo que `vpn_endpoint_host`: un
DDNS recién creado todavía no resuelve, y rechazarlo obligaría a configurar el panel en un orden que
no siempre se puede.

La respuesta trae `warnings`: cosas que el panel no puede arreglar solo y que **no** bloquean el
cambio (la interfaz no existe todavía, la dirección no está puesta en ninguna interfaz, a qué
resuelve hoy el nombre público —o que todavía no resuelve—, quedan VMs con una dirección de un modo
anterior). Si el `nft -f` falla, los ajustes quedan guardados igual y el
aviso lo dice —revertir dejaría el caso peor: ajustes viejos con reglas nuevas.

Queda en `audit_log` como `network.mode.update`.

**`GET /network/host-interfaces`** devuelve las interfaces del host con sus IPv4 (`ip -j -4 addr`),
para que el formulario las ofrezca en vez de pedir que se escriban a mano. Un nombre mal tipeado no
falla al guardar: falla después, con el `masquerade` acotado a algo que no existe.

```json
{ "data": [ { "name": "eno1", "up": true, "addresses": [ { "address": "192.168.1.50", "prefix_len": 24 } ] } ] }
```

En un host donde `ip` no soporte `-j` devuelve una lista vacía y el formulario cae a texto libre:
perder la ayuda no puede impedir configurar el panel.

#### Lo que cambia en modo laboratorio

| Endpoint | En `homelab` |
|---|---|
| `POST /ip-pool` | **permitido**, con direcciones de la propia LAN. Sondea por ARP antes de aceptar y devuelve **409** con la MAC si ya hay alguien usándola; **409** si la dirección es del propio servidor; **400** si todavía no hay `uplink_interface`. Al aceptarla, el host la **toma** (`ip addr add <ip>/32 dev <uplink>`) en vez de rutearla a `wanip` |
| `DELETE /ip-pool/:id` | quita esa dirección de la interfaz, en vez de la ruta |
| `POST /vms` con `public_ip: true` | **permitido**, si `dedicated_ip_enabled`. La VM publica sobre su dirección de la LAN y sale 1:1 por ella |
| `POST /vms/:id/ports` | **permitido sin dirección propia**: publica en `publish_address`. Ahí el puerto es único en todo el panel y no puede ser uno del host |
| `GET /vms/:id/connection` | `host` es el `public_hostname` si hay uno, y `lan_host` trae la de la red cuando difiere. Un método sin forward publicado no se anuncia |
| `GET /vms/:id/rdp` | usa la anunciada; sin forward publicado devuelve 400 en vez de caer al 3389 |
| Correo de alta | plantilla `vm.created.homelab`, con la dirección anunciada |

Una dirección del pool solo se usa si **este host la tiene puesta en alguna interfaz**. Es lo que
impide que una VM que conservó su pública de cuando el panel era proveedor emita un `snat` hacia una
dirección que ya no existe acá: el kernel aceptaría la regla sin chistar y las conexiones saldrían
con un origen inválido. Si no se pudo averiguar (`ip -j` falló), se confía en la base — un problema
de lectura no puede convertirse en una caída.

### 3.8 Auditoría — `/audit`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /audit` | `audit.read` |

Filtros `?action=`, `?target_type=`, `?actor_id=`. Orden descendente por id. Las claves sensibles (`password`, `token`, …) se guardan como `[redacted]`.

Acciones registradas hoy: `auth.login`, `auth.login.failed`, `user.create`, `user.update`, `user.delete`, `credits.movement`, `plan.create`, `plan.update`, `plan.delete`, `billing.settings.update`, `billing.cycle.manual`, `template.create`, `template.update`, `template.delete`, `ippool.create`, `ippool.update`, `ippool.delete`.

---

**`PATCH /ip-pool/:id`** — además de `gateway`, `mtu`, `status` y `notes`, acepta **`nat_egress: true`**: designa esa dirección como la salida a internet de las VMs en NAT compartida. Hace tres cosas en una transacción — apunta ahí el `nat_gateway_ip` del bridge NAT, deja la IP `reserved` (si siguiera `free` el asignador se la daría a la próxima VM que pidiera una pública) y devuelve la anterior a `free` — y después regenera el ruleset.

409 si la IP está `assigned` a una VM: serían dos cosas reclamando la misma dirección. Y `nat_egress: false` se rechaza con 400 a propósito — un bridge NAT sin dirección de salida no emite regla de SNAT, así que desmarcar dejaría a todas las máquinas sin internet. La forma de cambiarla es marcar otra, que suelta la anterior sola.

**`PATCH /network/bridges/:id`** valida `nat_gateway_ip` en dos niveles: **409** si está asignada a una VM (siempre es un error) y un `warnings[]` en la respuesta si no está en el pool (puede ser legítima en un host cuyo pool no se cargó). Antes era texto libre sin comprobar: escribir ahí una IP equivocada dejaba a todas las máquinas NAT sin internet **sin ningún error visible**, porque el ruleset sale válido y se aplica.

### 3.11 Registro y contraseñas — `/auth`

| Método | Ruta | Permiso | Notas |
|---|---|---|---|
| `POST` | `/auth/register` | público | Crea la cuenta en `pending` y manda el correo de verificación. Acepta `locale` y `theme`: son las preferencias elegidas en la barra de la pantalla de alta, y quedan guardadas en la cuenta |
| `POST` | `/auth/verify` | público | Consume el token, activa la cuenta y canjea el promocional |
| `POST` | `/auth/verify/resend` | público | Reenvía el enlace |
| `POST` | `/auth/forgot` | público | Pide el enlace de recuperación |
| `POST` | `/auth/reset` | público | Cambia la contraseña con el token |
| `POST` | `/auth/password` | sesión | Cambio con `current_password`; devuelve tokens nuevos |
| `PATCH` | `/auth/me` | sesión | Nombre, idioma y tema. **No** acepta `role`, `status` ni `credits` |
| `PUT`/`DELETE` | `/auth/me/avatar` | sesión | Foto de perfil, como data-URL en el JSON |
| `GET` | `/avatars/:key` | **público** | La imagen. Un `<img>` no manda `Authorization`; la clave de 128 bits hace de autorización |

> **Los cuatro públicos responden lo mismo exista o no la cuenta**, y el trabajo
> ocurre después de contestar. No es una limitación de la API: distinguir los
> casos —en el cuerpo, en el status **o en el tiempo de respuesta**— convierte al
> registro y a la recuperación en un detector de direcciones registradas.

### 3.12 Soporte — `/support`

| Método | Ruta | Permiso |
|---|---|---|
| `GET` | `/support/tickets` | `support.read.own` / `.all` |
| `POST` | `/support/tickets` | `support.write.own` |
| `GET` | `/support/tickets/:id` | `support.read.own` / `.all` |
| `POST` | `/support/tickets/:id/messages` | `support.write.own` / `support.manage` |
| `PATCH` | `/support/tickets/:id` | idem (el dueño solo puede cerrar) |
| `GET` | `/support/tickets/:id/attachments/:attId` | idem |

> No hay `DELETE`: es el registro de una conversación con un cliente. Los
> mensajes con `internal_note` **nunca** se le muestran a quien no tiene
> `support.manage`, ni en el hilo ni bajando el archivo directo.

### 3.13 Códigos promocionales — `/promo-codes`

`GET`, `POST`, `PATCH /:id`, `DELETE /:id`, `GET /:id/redemptions` y
`GET /suggest`, todos con `billing.manage`. El canje **no** vive acá: ocurre
dentro de la verificación del correo. No hay endpoint público de "verificar
código" a propósito — sería un oráculo para descubrirlos a ciegas.

Cada código lleva **dos topes independientes**, y los dos aceptan `null` o `0`
para decir «sin límite» (el `0` se normaliza a `null` al guardar, así que en la
base hay una sola forma de decirlo):

| Campo | Qué acota |
|---|---|
| `max_uses` | Canjes **en total**, sumando todas las cuentas |
| `max_uses_per_user` | Canjes **de una misma cuenta**. Por defecto `1` |

Son ortogonales: un código puede admitir 1000 canjes en total y 3 por cuenta, o
al revés. El global lo hace cumplir un `UPDATE` condicional sobre `uses_count`;
el de por cuenta, el `UNIQUE(promo_code_id, user_id, use_index)` de
`promo_redemptions`. Los dos límites los decide la base, no un `if`.

### 3.14 Ajustes y correo — `/settings`

| Método | Ruta | Permiso |
|---|---|---|
| `GET` | `/settings/public` | **público** |
| `GET`/`PUT` | `/settings` | `settings.manage` |
| `GET` | `/settings/smtp` | `settings.manage` |
| `POST` | `/settings/smtp/test` | `settings.manage` |
| `GET` | `/settings/email-templates` | `settings.manage` |
| `PUT` | `/settings/email-templates/:key/:locale` | `settings.manage` |
| `POST` | `/settings/email-templates/:key/:locale/reset` | `settings.manage` |
| `POST` | `/settings/email-templates/preview` | `settings.manage` |

> `/settings/public` devuelve `panel_name`, `logo_url`, `support_email`,
> `allowed_email_domains`, la clave pública del captcha y `registration_enabled`
> ya combinado con "¿hay SMTP?": sin correo el alta no puede completarse, así que
> el panel no ofrece el botón. **Ni la configuración de SMTP ni las plantillas
> asoman por ahí.**
>
> `logo_url` es el isotipo de la barra. `null` significa **sin ícono**, y es un
> estado válido. Al escribirlo por `PUT` se acepta una ruta del propio panel
> (`/isotipo.png`) o una URL `http`/`https`: el valor termina en el `src` de una
> imagen que se pinta en el login, así que los demás esquemas —`javascript:`,
> `data:`— y las direcciones protocolo-relativas (`//host/x`) se rechazan.
>
> El de prueba manda a `req.user.email` y solo ahí: aceptar un destinatario
> convertiría el panel en un relay de spam autenticado.

**Cuentas de prueba.** `GET`/`PUT /settings` incluyen dos ajustes que **no** asoman por
`/settings/public` —son política interna y esa respuesta es anónima—:

| Campo | Default | `0` significa |
|---|---|---|
| `trial_max_vms` | 1 | sin tope de cantidad |
| `trial_delete_after_hours` | 24 | no borrar nunca |

En los dos, `0` apaga la regla en vez de volverla máxima, siguiendo la convención de
`promo_codes.max_uses` y los topes de recarga. No es cosmético: el valor de un campo numérico
vaciado es `0`, y con la lectura contraria vaciar el campo dejaría un panel donde nadie puede crear
una sola VM. Por lo mismo el backend los lee con `??` y no con `||`, o un `0` guardado volvería
como el default.

El plazo se cuenta **desde la suspensión por falta de saldo**, no desde que la VM se creó. Ver §5.

### 3.15 Presupuestos — `/quotes`

| Método | Ruta | Permiso |
|---|---|---|
| `GET` | `/quotes/catalog` | `quotes.create` |
| `POST` | `/quotes/preview` | `quotes.create` |
| `POST` | `/quotes` | `quotes.create` |
| `GET` | `/quotes` | `quotes.read.own` \| `.all` |
| `GET` | `/quotes/:id` | `quotes.read.own` \| `.all` |
| `PATCH` | `/quotes/:id` | `quotes.manage.own` \| `.all` |
| `DELETE` | `/quotes/:id` | `quotes.manage.own` \| `.all` |
| `GET` | `/quotes/:id/pdf` | `quotes.read.own` \| `.all` |

Cuerpo de `preview` y de `POST`, idéntico (es lo que hace que «duplicar» sea
leer un presupuesto y volver a postearlo, sin endpoint propio):

```json
{
  "title": "Proyecto contable",
  "notes": "Arranque previsto para septiembre.",
  "period_unit": "month",          // minute | hour | day | month | year
  "period_count": 5,
  "items": [
    { "ref": "i1", "kind": "vm", "label": "web-01", "quantity": 1,
      "config": { "plan_id": 2, "public_ip": true } },
    { "ref": "r1", "kind": "vpn_network", "label": "Contadores", "config": {} }
  ],
  "links": [
    { "source_ref": "r1", "target_ref": "i2", "relation": "vpn_reaches_vm" }
  ]
}
```

> **`kind` y `config` son deliberadamente abiertos.** La ruta valida el sobre
> (`ref`, `kind`, `quantity`) y delega el `config` al esquema que declara cada
> concepto en `services/cotizables.js`. Por eso esta ruta no nombra ningún
> `kind`: sumar uno nuevo no la toca.

> **`/preview` devuelve 200 aunque el presupuesto sea inválido**, con los
> problemas en `problems[]` y `valid: false`. El simulador tiene que poder pintar
> el informe con el error marcado mientras el usuario lo arregla; un 400 le
> borraría la pantalla a mitad de armarla. Quien rechaza es `POST /quotes`.

> **`config` con recursos a mano (sin `plan_id`) exige `plans.manage`**, igual
> que el alta de VM. Se comprueba antes de calcular: no tiene sentido devolver el
> precio de algo que no se va a poder pedir.

> **Una máquina sin `public_ip` necesita al menos un enlace `vpn_reaches_vm`
> entrante.** Es el espejo de la regla de `/vpn`: una VM en NAT compartida no es
> alcanzable desde internet, así que sin VPN se cotizaría una máquina a la que
> nadie puede entrar.

`GET /:id` devuelve el presupuesto con `payload` (para duplicarlo) y `report`
(el informe), **rearmado desde lo que quedó congelado en las filas y no
recalculado contra los precios de hoy**: `PATCH` sólo acepta `title` y `notes`
por el mismo motivo.

`GET /:id/pdf` responde `application/pdf` con `Content-Disposition: attachment`.
El idioma sale del `Accept-Language` del pedido.

### 3.16 Capacidad del host — `/host`

| Verbo | Ruta | Permiso |
|---|---|---|
| `GET` | `/host/capacity` | `vms.create` |
| `PUT` | `/host/capacity` | `settings.manage` |
| `GET` | `/host/isos` | `vms.create` |

Un solo endpoint con dos respuestas. Todos reciben `enabled`, `can_create` y
`disponible {vcpus, memory_mb, disk_gb}`, que es lo que el asistente necesita
para deshabilitar un plan y explicar por qué. `host`, `comprometido` y `topes`
**sólo llegan con `settings.manage`**: cuánto tiene el servidor en total es
información de infraestructura, igual que `free_ips` en `/network/options`.

El alta y la edición de VMs rechazan con `409` y `message_key`
`errors.capacity.{vcpus,memory,disk,diskFree}`, nombrando lo pedido y lo
disponible. `details.capacity` trae todos los motivos, no sólo el primero.

`disk_gb` y `disk_free_gb` son medidas **distintas**: la primera suma lo
prometido y la segunda mira bytes reales del filesystem. Un pedido puede fallar
por cualquiera de las dos con la otra en verde.

### 3.17 Recarga de saldo — `/payments`

| Verbo | Ruta | Permiso |
|---|---|---|
| `GET` | `/payments/methods` | `payments.create` |
| `POST` | `/payments` | `payments.create` |
| `GET` | `/payments` | `payments.read.own` \| `.all` |
| `GET` | `/payments/:id` | `payments.read.own` \| `.all` |
| `POST` | `/payments/webhook/mercadopago` | **ninguno** (firma HMAC) |

`GET /methods` devuelve `enabled: false` cuando no hay `MP_ACCESS_TOKEN` o
`credit_price` está en 0; el panel entonces no muestra la compra.

`POST /` recibe **sólo** `{ credits }`. El importe lo calcula el servidor con el
`credit_price` vigente, que además se **congela** en la fila del pago. Devuelve
`init_point`, la URL de Mercado Pago.

`GET /:id` **reconcilia**: si la fila sigue `pending`, consulta el estado real
contra Mercado Pago —por id si lo tiene, y por `external_reference` si el aviso
nunca llegó—. Es lo que rescata un webhook perdido.

El webhook es el único endpoint público que mueve dinero. Valida la firma
`x-signature` (HMAC-SHA256 sobre `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`),
vuelve a pedirle el estado a Mercado Pago en vez de creerle al cuerpo, y aprueba
con un `UPDATE` condicional que hace la acreditación idempotente frente a los
reintentos. Ver el README.

`POST /promo-codes/redeem` (permiso `promo.redeem`) canjea un código desde la
cuenta y acredita en el acto. No depende de que haya pasarela configurada.

---

### 3.18 Redes internas — `/vpc`

Qué máquinas de un mismo dueño se ven entre sí. **Dos VMs no se alcanzan por ser de la misma cuenta**: hace falta que compartan una red interna. Es gratis y no toca `billing`.

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/vpc/networks` | `vpc.read.own` \| `.all` |
| POST | `/vpc/networks` | `vpc.manage.own` \| `.all` |
| GET | `/vpc/networks/:id` | ídem lectura |
| PATCH | `/vpc/networks/:id` | ídem escritura |
| DELETE | `/vpc/networks/:id` | ídem escritura |

**`GET /vpc/networks`** — las propias, o todas con `.all`. Acepta `?vm_id=N` para contestar «a qué redes pertenece esta máquina», que es lo que muestra el detalle de una VM; hereda el filtro por dueño, así que preguntar por una VM ajena devuelve vacío. Cada fila trae `vm_count`.

**`POST /vpc/networks`** — `{ "name": "Producción", "vm_ids": [1, 2] }`. `vm_ids` es opcional: una red puede nacer vacía. 409 si el dueño ya tiene una red con ese nombre.

**`PATCH /vpc/networks/:id`** — `{ "name"?, "enabled"?, "vm_ids"? }`. **`vm_ids` reemplaza la lista entera**: `[]` deja la red sin alcance y omitirlo no la toca.

Las máquinas elegidas tienen que ser **del dueño de la red** y tener `private_ip`. Un solo mensaje de error para los tres casos posibles (no existe, no es del dueño, no tiene red privada), a propósito: distinguirlos convertiría el endpoint en una forma de enumerar IDs de VM ajenas.

Sacar una máquina de una red, deshabilitarla o borrarla **corta las conexiones ya establecidas** entre las máquinas afectadas, en los dos sentidos — salvo los pares que otra red interna del mismo dueño siga uniendo. Sin eso, rehacer los sets solo decidiría sobre conexiones nuevas y un SSH en curso sobreviviría al cambio.

Una red interna **no tiene subred ni interfaz**, a diferencia de una VPN: no reparte direcciones ni reserva un bloque. Las máquinas siguen en el mismo bridge con su `/32`; lo único que decide la lista es qué `/32` entra en el set `origenes_vm<N>` de quién.

**Borrado automático**: los mismos casos que una red VPN — la ruta `DELETE`, el barrido de VMs de prueba cuando a un trial se le borra la última máquina, y `scripts/limpiar-redes-vpn-huerfanas.js`. Transferir una VM a otra cuenta la saca de todas las redes internas del dueño anterior.

---

## 4. Modelo de datos

35 tablas en `luchovm`, en `utf8mb4_unicode_ci` (la base fue creada con `utf8_bin`/utf8mb3, así que cada migración declara el charset explícitamente en vez de heredarlo).

> Ojo: cuatro tablas creadas sin declarar collation —`app_settings`,
> `network_settings`, `billing_settings` y las de knex— quedaron con el default
> de MariaDB 11 (`utf8mb4_uca1400_ai_ci`). Un JOIN por columnas de texto entre
> esas y las demás da `Illegal mix of collations`.

```
roles ──< role_permissions >── permissions
  │
  └──< users ──< credit_transactions
         │  └──< refresh_tokens
         │  └──< audit_log (actor)
         │
         └──< vms >── ip_pool        (relación bidireccional)
                 └── os_templates
```

| Tabla | Rol |
|---|---|
| `roles`, `permissions`, `role_permissions` | RBAC; se resincronizan desde `src/config/rbac.js` |
| `users` | Cuentas. `credits` DECIMAL(12,6). `status` es `active`/`suspended`/`pending`; `theme`, `locale` y `avatar_key` son preferencias del panel. `is_trial` (DEFAULT `true`) marca a quien todavía no pagó: lo apaga el primer pago aprobado o un administrador a mano, y solo aplica a cuentas de rol `user` |
| `user_avatars` | Foto de perfil (MEDIUMBLOB). Tabla aparte para que un `select *` sobre `users` no arrastre el blob |
| `auth_tokens` | Verificación de correo y recuperación de contraseña. Guarda el sha256, nunca el token |
| `promo_codes` / `promo_redemptions` | Códigos de saldo de regalo y sus canjes. El canje guarda una copia del texto del código, así sobrevive al borrado. `use_index` numera los canjes de una misma cuenta y sostiene el UNIQUE que hace cumplir `max_uses_per_user` |
| `email_templates` | Plantillas de correo editables, por clave e idioma |
| `mail_queue` | Cola de envío con reintentos. `variables` puede contener un token, así que ningún endpoint la expone |
| `support_tickets` / `..._messages` / `..._attachments` | Soporte. Los mensajes son append-only y los adjuntos van como blob |
| `plans` | Catálogo de planes: recursos y `price_per_hour`. `enabled` lo saca del catálogo; `trial_allowed` (DEFAULT `true`) lo deja visible pero no elegible por una cuenta de prueba |
| `billing_settings` | Fila única: precios por unidad, moneda, `price_unit` (en qué unidad de tiempo se escriben y se muestran los precios), umbral de suspensión |
| `credit_transactions` | Libro mayor del saldo: el porqué de cada movimiento |
| `refresh_tokens` | Sesiones; se guarda el SHA-256, nunca el token |
| `os_templates` | Catálogo qcow2 |
| `ip_pool` | Las 17 `/32` públicas, con `gateway` y `mtu`. Dos van `reserved` y nunca se entregan: la del propio host (nginx, API y endpoint VPN) y la de salida NAT compartida. **Cuál es la de salida no se guarda acá**: sale de `network_bridges.nat_gateway_ip`, que es su fuente de verdad, y el listado la marca con un `nat_egress` calculado |
| `vms` | Estado lógico; `managed=0` para las adoptadas. `created_by_trial` marca las nacidas en una cuenta de prueba y `trial_delete_after` es su fecha de borrado, escrita al suspenderlas por deuda. Las dos las limpia el primer pago aprobado |
| `audit_log` | Bitácora |
| `app_settings` | Fila única. Política de cuentas (`registration_enabled`, `allowed_email_domains`, `trial_max_vms`, `trial_delete_after_hours`) más `panel_name`, `logo_url` y `support_email`, lo único que la API expone **sin autenticar** (`GET /settings/public`), porque el login y la pantalla de cuenta suspendida los necesitan antes de que exista un token — o justo cuando dejó de existir |
| `capacity_settings` | Fila única: los topes de hierro del host. El disco lleva **dos**: `max_disk_gb` acota lo prometido y `min_free_disk_gb` mira bytes reales. Ver el README. **Los límites de las cuentas de prueba NO viven acá**: su `enabled` los apagaría en silencio, así que van en `app_settings` |
| `payments` | Recargas de saldo. `credit_price` congelado, `UNIQUE(provider, external_id)` contra el reintento del webhook y `credit_transaction_id` como prueba de que se acreditó una sola vez |
| `network_bridges` | Los bridges del host y su `mode` (`dedicated_ip` / `nat_shared`). El usuario nunca los elige: manda un booleano y el backend resuelve |
| `network_settings` | Fila única: `cutover_active` (deny-by-default), `dedicated_ip_enabled` (la oferta de IP pública) y `operation_mode` + su configuración de red (proveedor / laboratorio) |
| `vm_port_forwards` | Puertos publicados por VM. `unique(vm_id, private_port, protocol)` |
| `vpn_networks` / `vpn_peers` / `vpn_network_vms` | Redes WireGuard de acceso, sus integrantes y a qué VMs llega cada una. Las claves privadas van cifradas con `VPN_KEY_SECRET` |
| `vpc_networks` / `vpc_network_vms` | Redes internas: qué máquinas de un mismo dueño se ven entre sí. **Sin `subnet_cidr` ni tarifa**, a diferencia de las VPN: no reparte direcciones ni agrupa ningún recurso escaso, así que no hay bloque que reservar ni nada que cobrar |
| `support_ticket_messages` / `support_ticket_attachments` | Mensajes (append-only) y adjuntos de cada ticket |
| `quotes` / `quote_items` / `quote_item_links` | Presupuestos. `kind` es `varchar` y no `enum` a propósito: sumar un concepto nuevo es una entrada en el registro de cotizables, no una migración |
| `knex_migrations` / `knex_migrations_lock` | Estado de las migraciones. Las gestiona knex, no se tocan a mano |

---

## 5. Notas de infraestructura

Estos valores están en `.env` y los consume `src/config/index.js`:

| Variable | Valor | Por qué |
|---|---|---|
| `VM_BRIDGE` | `wanip` | Bridge sin puertos físicos donde viven las VMs |
| `VM_GATEWAY` | `10.0.0.3` | Dirección del host en ese bridge; las VMs la usan on-link |
| `VM_MTU` | `1400` | Impuesto por el túnel WireGuard `wg0`, que además hace MSS clamp a 1360 |
| `TEMPLATES_PATH` | `/var/lib/libvirt/templates` | Pool libvirt `templates` |
| `IMAGES_PATH` | `/var/lib/libvirt/images` | Pool libvirt `default`, discos de VMs |
| `TRIAL_SWEEP_INTERVAL_MS` | `3600000` | Cada cuánto se buscan VMs de prueba vencidas. El plazo no está acá: lo fija el panel |

### Ciclos periódicos

Todos viven en `src/server.js`. Los que borran o suspenden van con `setTimeout` **encadenado** y no
con `setInterval`: si una pasada tarda más que el intervalo, encadenado se corre menos seguido, y
con `setInterval` dos pasadas concurrentes se pisarían sobre la misma fila.

| Ciclo | Cadencia | Qué hace |
|---|---|---|
| Cobro | 1 min | Prorratea al segundo, suspende por deuda y reanuda a quien recargó |
| Cola de correo | 20 s | Envía lo encolado, con reintentos |
| Reconcile de red y VPN | 15 min | nftables y peers de WireGuard contra la base |
| Checkouts vencidos | 1 h | Marca `expired` lo que la pasarela ya no acepta |
| **VMs de prueba vencidas** | **1 h** | **Borra** las que pasaron su `trial_delete_after` |
| Poda de tokens | 24 h | Limpia tokens y correo viejo |

El barrido de VMs de prueba es la **única acción destructiva automática** del panel, y por eso:

- Toma la fecha de `vms.trial_delete_after`, escrita al suspender por deuda. La cadencia solo
  decide cuánto tarda en ejecutarse algo ya vencido, no cuándo vence.
- **Revalida cada VM contra la base dentro del bucle**: entre el `SELECT` y el borrado el dueño
  pudo recargar, y borrarla igual sería destruir algo que la persona acaba de pagar por conservar.
- Filtra por `managed = 1` — las VMs adoptadas del host no las creó el panel — y saltea las que
  tienen una operación en curso.
- Un `try` **por VM**: una en pleno alta devuelve 409 y sin eso cancelaría el borrado de las demás.
- Audita con `actor_user_id` NULL y `details.reason = 'trial_expired'`. Sin el motivo, una baja
  automática se lee igual que una que pidió el usuario.
- Manda `vm.trialDeleted`, y el aviso **previo** salió en la suspensión con la fecha exacta
  (`service.suspendedTrial`).

`TRIAL_SWEEP_INTERVAL_MS=0` apaga el barrido: es el freno de mano de una emergencia. Es distinto de
poner `trial_delete_after_hours` en 0 desde el panel — aquel dice «no le pongas fecha a ninguna VM
nueva», este dice «no ejecutes las fechas que ya están puestas».

Las 17 IPs públicas **no forman un rango contiguo**: son `/32` ruteadas individualmente al bridge desde los `PostUp` de `/etc/wireguard/wg0.conf`. Dieciséis figuran ahí como `ip route add … dev wanip` y son entregables; la restante (`38.180.185.97`) figura como `ip addr add … dev wanip` porque es una dirección **del host** —ahí escuchan nginx, la API y el endpoint UDP de la VPN—, y por eso está en el pool como `reserved`. `scripts/import-ips.js --from-wireguard` reconoce las dos formas y carga cada una con el estado que le corresponde.

### El pool de IPs y `wg0.conf` son dos cosas distintas

| | Quién manda | Quién lo cambia |
|---|---|---|
| **Pool del panel** | Tabla `ip_pool` | El panel (`POST /ip-pool`) o `scripts/import-ips.js` |
| **Ruteo real** | `/etc/wireguard/wg0.conf` | A mano, fuera del panel |

El panel **nunca lee ni escribe** `wg0.conf`. Que una IP esté en el pool no implica que el host la tenga ruteada: por eso `POST /ip-pool` devuelve un `warning` recordando agregar la ruta.

`scripts/import-ips.js` es un ayudante manual para la carga inicial o para lotes grandes:

```bash
npm run ips:import -- --ips 1.2.3.4,5.6.7.8 --apply
npm run ips:import -- --from-file ips.txt --apply
npm run ips:import -- --from-wireguard          # simulación
npm run ips:import -- --from-wireguard --apply  # deriva el lote de wg0.conf
```

Sin `--apply` solo muestra qué haría. Es **puramente aditivo**: nunca modifica ni borra lo que ya está en la base, así que una IP dada de baja desde el panel no reaparece.
