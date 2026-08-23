# API REST — El ciber

Base URL: `https://api-vms.luchoxyz97.com/api` (en la red interna,
`http://192.168.15.2:8081/api` — el backend **no escucha en loopback**, así que
un `curl` a `127.0.0.1` da «connection refused» y parece que el servicio está
caído cuando no lo está).

Todos los endpoints listados están implementados y en uso. La lista la verifica
un test contra el router: ver la nota de la sección 3.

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
| 409 | `CONFLICT` + `message_key` | Un límite de negocio: el presupuesto de la clase o la capacidad del host |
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

`?page=1&limit=25` (máximo `limit=100`; la bitácora usa 50 por defecto).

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

Los mensajes que sólo alcanza un superadmin operando infraestructura siguen en
español: traducirlos es sumar una clave en `src/i18n/messages.js`, sin cambio de
contrato.

---

## 2. Roles y permisos

Tres roles jerárquicos, con `level` numérico:

| Rol | `slug` | `level` | Permisos |
|---|---|---|---|
| Usuario | `user` | 10 | 5 |
| Administrador | `admin` | 50 | 23 |
| Super Administrador | `superadmin` | 100 | 36 (todos) |

> **El usuario del ciber tiene cinco permisos, y eso es a propósito.** No puede
> crear ni administrar VMs: su máquina se la entrega una sesión, no él. Por eso
> `/` entero está detrás de `vms.read.all` y un cliente que entra ahí rebota a
> `/ciber` — sin ese corte, las pantallas del panel se le romperían de a una,
> con listados vacíos y botones que dan 403, en vez de decirle que no es su lugar.

**Regla de jerarquía**: nadie puede crear, promover ni editar a un usuario de nivel igual o superior al propio. El `superadmin` está exento. Además, solo un `superadmin` puede crear Administradores (`roles.assign.admin`).

### Catálogo de permisos

| Permiso | user | admin | superadmin |
|---|:-:|:-:|:-:|
| `users.read` |  | ✔ | ✔ |
| `users.write` |  | ✔ | ✔ |
| `users.delete` |  |  | ✔ |
| `payments.create` | ✔ | ✔ | ✔ |
| `payments.read.own` | ✔ | ✔ | ✔ |
| `payments.read.all` |  | ✔ | ✔ |
| `billing.manage` |  |  | ✔ |
| `settings.manage` |  |  | ✔ |
| `roles.read` |  | ✔ | ✔ |
| `roles.assign.admin` |  |  | ✔ |
| `templates.read` |  |  | ✔ |
| `templates.write` |  | ✔ | ✔ |
| `vms.read.own` |  |  | ✔ |
| `vms.read.all` |  | ✔ | ✔ |
| `vms.create` |  |  | ✔ |
| `vms.update.own` |  |  | ✔ |
| `vms.update.all` |  | ✔ | ✔ |
| `vms.delete.own` |  |  | ✔ |
| `vms.delete.all` |  | ✔ | ✔ |
| `vms.power.own` |  |  | ✔ |
| `vms.power.all` |  | ✔ | ✔ |
| `vms.reinstall.own` |  |  | ✔ |
| `vms.reinstall.all` |  | ✔ | ✔ |
| `vms.password.reset.own` |  |  | ✔ |
| `vms.password.reset.all` |  | ✔ | ✔ |
| `vms.media.manage.own` |  |  | ✔ |
| `vms.media.manage.all` |  | ✔ | ✔ |
| `vms.transfer` |  | ✔ | ✔ |
| `console.own` | ✔ | ✔ | ✔ |
| `console.all` |  | ✔ | ✔ |
| `audit.read` |  | ✔ | ✔ |
| `network.resync` |  | ✔ | ✔ |
| `support.read.own` | ✔ | ✔ | ✔ |
| `support.write.own` | ✔ | ✔ | ✔ |
| `support.read.all` |  | ✔ | ✔ |
| `support.manage` |  | ✔ | ✔ |
CONTEO user=5 lvl10 admin=23 lvl50 superadmin=36 lvl100

Los permisos `.own` / `.all` se distinguen en los handlers: sin `vms.read.all`,
el listado de VMs queda filtrado al propio usuario.

`billing.manage` cubre las tres operaciones que mueven plata o tiempo: ajustar el
saldo de una cuenta, correr la caducidad de una sesión y poner una máquina «sin
cargo». Las tres van auditadas con el antes y el después — regalar tiempo tiene
consecuencia económica, y en dos meses «¿por qué esta cuenta no vencía?» tiene
que tener respuesta.

---

## 3. Endpoints

> Esta lista la verifica `backend/test/apiDocumentada.test.js`: compara los
> renglones de estas tablas contra los `router.<verbo>()` reales. Agregar o
> borrar una ruta sin tocar este archivo **rompe los tests**, que es exactamente
> el momento en que hay que acordarse. El repo ya tuvo un `openapi.yaml` con un
> aviso arriba que decía «desactualizado, no le creas» — que es la forma educada
> de decir que la documentación se murió.

### 3.1 Salud

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /health` | público |

```json
{ "data": { "status": "ok", "env": "production", "database": "up" } }
```

### 3.2 Autenticación y cuenta — `/auth`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `POST /auth/register` | público |
| ✅ | `POST /auth/verify` | público |
| ✅ | `POST /auth/verify/resend` | público |
| ✅ | `POST /auth/forgot` | público |
| ✅ | `POST /auth/reset` | público |
| ✅ | `POST /auth/password` | autenticado |
| ✅ | `POST /auth/login` | público |
| ✅ | `POST /auth/refresh` | público |
| ✅ | `POST /auth/logout` | público |
| ✅ | `GET /auth/me` | autenticado |
| ✅ | `PATCH /auth/me` | autenticado |
| ✅ | `PUT /auth/me/avatar` | autenticado |
| ✅ | `DELETE /auth/me/avatar` | autenticado |

### 3.3 Roles y permisos

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /roles` | `roles.read` |
| ✅ | `GET /permissions` | `roles.read` |

### 3.4 Usuarios — `/users`

`POST /users/:id/minutos` habla en **segundos**, no en minutos: la pantalla ofrece cuatro ruedas —días, horas, minutos, segundos— y el segundo es la unidad chica de todas. Manda `segundos` (suma o resta, con signo) o `segundos_totales` (fija el saldo exacto), nunca las dos.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /users` | `users.read` |
| ✅ | `POST /users` | `users.write` |
| ✅ | `GET /users/:id` | autenticado |
| ✅ | `PATCH /users/:id` | `users.write` |
| ✅ | `DELETE /users/:id` | `users.delete` |
| ✅ | `GET /users/:id/usage` | autenticado |
| ✅ | `POST /users/:id/minutos` | `billing.manage` |

### 3.5 Sesiones del ciber — `/sesiones`

El corazón del producto. `/mia` es lo único que consulta la pantalla del cliente: devuelve la sesión viva o, si no hay, el saldo y las imágenes que **esta** cuenta puede pedir —ya filtradas por su clase, para no ofrecer un botón que va a dar 403.

`/:id/ajustar` corre la caducidad: manda `minutos` (con signo) o `vence_at` (la fecha exacta). `/:id/sin-cargo` congela el vencimiento **sin borrarlo**; quitarlo sobre una fecha ya pasada termina la sesión en el acto y la respuesta lo dice en `terminada`.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /sesiones/mia` | autenticado |
| ✅ | `POST /sesiones` | autenticado |
| ✅ | `POST /sesiones/:id/terminar` | autenticado |
| ✅ | `POST /sesiones/:id/extender` | autenticado |
| ✅ | `POST /sesiones/:id/energia` | autenticado (dueño de la sesión) |
| ✅ | `POST /sesiones/:id/ajustar` | `billing.manage` |
| ✅ | `POST /sesiones/:id/sin-cargo` | `billing.manage` |
| ✅ | `GET /sesiones/colas` | autenticado |

**`/energia`** prende, reinicia o apaga la máquina de la sesión **sin
terminarla**. No mira permisos —el cliente del ciber no tiene ninguno sobre
VMs, a propósito— sino que la sesión sea suya y esté activa. Existe porque
apagar la máquina desde adentro dejaba una sesión viva, el reloj corriendo y una
consola en negro, sin más salida que terminar y perder el tiempo que quedaba.
Apagar **no** para el reloj: el tiempo se cobra por tener la máquina reservada,
no por tenerla encendida.

### 3.5 bis Vidriera — `/vidriera`

Lo que el ciber ofrece, **sin sesión**: los sistemas disponibles, cuánto dura la sesión gratis, los bloques de tiempo con su precio y el tamaño de máquina de cada clase. Es lo único que la página de inicio necesita, y existe para que los precios que anuncia la puerta del negocio salgan de las mismas tres pantallas donde se editan —«Tiempo», «Topes» y «Plantillas»— y no de una constante en el frontend que se desincroniza sin que nadie se entere.

No publica **nada de ocupación**: ni máquinas libres, ni memoria, ni cola. Eso es estado del host y desde afuera se leería como el tamaño del negocio.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /vidriera` | público |

### 3.6 Tiempo y paquetes — `/tiempo`

`/bloques` es el catálogo del cliente (sólo los activos); `/bloques/todos` es el ABM y trae también los apagados. Un paquete **se borra sólo si nunca se vendió**: `payments.bloque_id` apunta a esas filas, así que con al menos un pago asociado el `DELETE` responde `409` con `vendido` en los detalles y hay que apagarlo —que es lo que desaparece del catálogo del cliente y deja el historial legible.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /tiempo/bloques` | autenticado |
| ✅ | `GET /tiempo/bloques/todos` | `settings.manage` |
| ✅ | `POST /tiempo/bloques` | `settings.manage` |
| ✅ | `PATCH /tiempo/bloques/:id` | `settings.manage` |
| ✅ | `DELETE /tiempo/bloques/:id` | `settings.manage` |
| ✅ | `GET /tiempo/saldo` | autenticado |
| ✅ | `POST /tiempo/codigos/canjear` | autenticado |
| ✅ | `GET /tiempo/codigos` | `settings.manage` |
| ✅ | `POST /tiempo/codigos` | `settings.manage` |
| ✅ | `PATCH /tiempo/codigos/:id` | `settings.manage` |
| ✅ | `GET /tiempo/codigos/:id/canjes` | `settings.manage` |

**Códigos de tiempo.** Un texto que se canjea por minutos. Entran al banco como
los comprados: se canjean en la próxima máquina, la hacen **paga** —fila paga,
presupuesto pago, con extensión— y vuelven si la sesión se termina antes.

Eso no rompe la regla del banco. Lo que nunca acredita es una **sesión gratis**
al terminarse, porque ahí el agujero sería pedir una, cortarla al minuto dos y
acumular. Un código lo emite un administrador, tiene tope de usos y vence: no hay
bucle que explotar.

`POST /tiempo/codigos/canjear` no lleva permiso especial: es la operación de un
cliente sobre su propia cuenta, como comprar. El `userId` sale del **token** y
nunca del body — aceptarlo del cliente sería dejar acreditar minutos en la cuenta
de otro.

El **texto de un código no se puede editar** (`PATCH` no lo acepta): puede estar
impreso en un volante. Para cambiarlo se crea otro y se apaga este.

> **El tope por cuenta lo hace cumplir la base.** No hay `SELECT COUNT(*)`
> seguido de `INSERT`: entre los dos hay una ventana, y dos pedidos simultáneos
> con el mismo código la cruzan — que es exactamente lo que va a pasar cuando el
> código circule por WhatsApp. Se inserta con el `use_index` que corresponde y se
> deja que el UNIQUE `(codigo_id, user_id, use_index)` rechace el duplicado.

### 3.7 Clases de servicio — `/clases`

El presupuesto de hierro de cada clase, que es de donde sale el largo de cada cola. La cola no se configura: se deduce del presupuesto y de la demanda.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /clases` | `settings.manage` |
| ✅ | `PUT /clases/:clave` | `settings.manage` |

### 3.8 Máquinas — `/vms`

`POST /vms/:id/vencimiento` es el reloj de la máquina: `expira_at` (o `null` para
que no venza) y `sin_cargo`. Se aplica **en caliente** —son dos columnas, no
tocan el XML ni el disco— y una fecha ya pasada, sin `sin_cargo`, **borra la
máquina en el acto**, con su disco.

Se rechaza con 409 sobre una VM importada del host: el panel no sabe dónde está
su disco, así que el borrado le destruiría el dominio y fallaría en silencio al
no encontrar el qcow2. Se rechaza **al poner la fecha** y no salteándola en el
barrido — una fecha que se guarda y no hace nada es peor que un error, porque
quien la puso se queda creyendo que la máquina vence.

`POST /vms/:id/iso` funciona también sobre una máquina importada del host: cambiar el contenido de la bandeja es `change-media --live` y no toca el XML. Lo que no se hace ahí es fijarle el orden de arranque, y la respuesta lo dice en `arranque_fijado`. `POST /vms/:id/additions` sí exige el XML del panel: agregar una unidad es cambiar el XML.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /vms` | `vms.read.own o vms.read.all` |
| ✅ | `GET /vms/:id` | `vms.read.own o vms.read.all` |
| ✅ | `POST /vms` | `vms.create` |
| ✅ | `PATCH /vms/:id` | `vms.update.own o vms.update.all` |
| ✅ | `POST /vms/:id/edit-preview` | `vms.update.own o vms.update.all` |
| ✅ | `DELETE /vms/:id` | `vms.delete.own o vms.delete.all` |
| ✅ | `POST /vms/:id/vencimiento` | `billing.manage` |
| ✅ | `POST /vms/:id/reinstall` | `vms.reinstall.own o vms.reinstall.all` |
| ✅ | `POST /vms/:id/iso` | `vms.media.manage.own o vms.media.manage.all` |
| ✅ | `POST /vms/:id/additions` | `vms.media.manage.own o vms.media.manage.all` |
| ✅ | `DELETE /vms/:id/iso` | `vms.media.manage.own o vms.media.manage.all` |
| ✅ | `POST /vms/:id/password/reset` | `vms.password.reset.own o vms.password.reset.all` |
| ✅ | `POST /vms/:id/start` | `vms.power.own o vms.power.all` |
| ✅ | `POST /vms/:id/shutdown` | `vms.power.own o vms.power.all` |
| ✅ | `POST /vms/:id/poweroff` | `vms.power.own o vms.power.all` |
| ✅ | `POST /vms/:id/reboot` | `vms.power.own o vms.power.all` |
| ✅ | `POST /vms/:id/transfer` | `vms.transfer` |
| ✅ | `GET /vms/:id/provisioning` | `vms.read.own o vms.read.all` |
| ✅ | `GET /vms/:id/usage` | `vms.read.own o vms.read.all` |
| ✅ | `GET /vms/:id/network` | `vms.read.own o vms.read.all` |
| ✅ | `POST /vms/:id/network/reapply` | `vms.update.own o vms.update.all` |
| ✅ | `POST /vms/:id/prepare-template` | `templates.write` |
| ✅ | `POST /vms/:id/type` | `console.own o console.all` |
| ✅ | `GET /vms/:id/publish-template/preview` | `templates.write` |
| ✅ | `POST /vms/:id/publish-template` | `templates.write` |
| ✅ | `POST /vms/:id/detect-os` | `vms.read.own o vms.read.all` |
| ✅ | `POST /vms/:id/console/ticket` | `console.own o console.all` |

### 3.9 Host — `/host`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /host/capacity` | `vms.create` |
| ✅ | `PUT /host/capacity` | `settings.manage` |
| ✅ | `GET /host/isos` | `vms.create` |

### 3.10 Plantillas — `/templates`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /templates/isos/:filename/editions` | `templates.write` |
| ✅ | `POST /templates/builds` | `templates.write` |
| ✅ | `GET /templates/builds` | `templates.write` |
| ✅ | `GET /templates/builds/:id` | `templates.write` |
| ✅ | `GET /templates` | `templates.read` |
| ✅ | `GET /templates/:id` | `templates.read` |
| ✅ | `POST /templates` | `templates.write` |
| ✅ | `PATCH /templates/:id` | `templates.write` |
| ✅ | `PUT /templates/:id/planes/:clave` | `templates.write` |
| ✅ | `DELETE /templates/:id` | `templates.write` |

**El plan de una plantilla** es cuánta máquina le toca *en una clase*: `vcpus`,
`memoria_mb` y `disco_gb`. Es una tabla de dos entradas y no un campo de la
plantilla ni de la clase, porque la respuesta correcta depende de las dos —un
Windows 11 con 2 GB no arranca, un XFCE sobre Debian con 8 GB es hierro
regalado, y el mismo Windows tiene que dar menos en la sesión gratis que en la
paga—.

`GET /templates` devuelve `planes: { gratis, paga }` y **siempre con números**:
los propios si la plantilla tiene fila, y si no los heredados de la clase, con
`propio: false` al lado. Devolver `null` dejaría un valor efectivo invisible —la
máquina entrega algo que en ninguna pantalla figura—. El tamaño de la clase no
se edita desde el panel: es el valor de arranque de una imagen recién
publicada, y guardar el plan lo fija.

### 3.11 Pagos — `/payments`

El webhook va **antes** de `authenticate`: lo llama Mercado Pago, que no tiene sesión. Todo lo que entra se recalcula del lado del servidor —el cliente manda qué bloque compra y nada más—, porque aceptar el importe sería dejarlo elegir cuánto paga.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `POST /payments/webhook/mercadopago` | público (lo llama Mercado Pago) |
| ✅ | `GET /payments/methods` | `payments.create` |
| ✅ | `POST /payments` | `payments.create` |
| ✅ | `GET /payments/settings` | `settings.manage` |
| ✅ | `PUT /payments/settings` | `settings.manage` |
| ✅ | `GET /payments` | `payments.read.own o payments.read.all` |
| ✅ | `GET /payments/:id` | `payments.read.own o payments.read.all` |
| ✅ | `POST /payments/:id/reintentar` | `payments.create` |

### 3.12 Soporte — `/support`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /support/tickets` | `support.read.own o support.read.all` |
| ✅ | `POST /support/tickets` | `support.write.own o support.manage` |
| ✅ | `GET /support/tickets/:id` | `support.read.own o support.read.all` |
| ✅ | `POST /support/tickets/:id/messages` | `support.write.own o support.manage` |
| ✅ | `PATCH /support/tickets/:id` | `support.write.own o support.manage` |
| ✅ | `GET /support/tickets/:id/attachments/:attId` | `support.read.own o support.read.all` |

### 3.13 Ajustes y correo — `/settings`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /settings/public` | público |
| ✅ | `GET /settings` | `settings.manage` |
| ✅ | `PUT /settings` | `settings.manage` |
| ✅ | `GET /settings/smtp` | `settings.manage` |
| ✅ | `GET /settings/captcha` | `settings.manage` |
| ✅ | `POST /settings/smtp/test` | `settings.manage` |
| ✅ | `GET /settings/email-templates` | `settings.manage` |
| ✅ | `PUT /settings/email-templates/:key/:locale` | `settings.manage` |
| ✅ | `POST /settings/email-templates/:key/:locale/reset` | `settings.manage` |
| ✅ | `POST /settings/email-templates/preview` | `settings.manage` |

### 3.14 Red — `/network`

Una sola ruta. Regenera la tabla de nftables entera; antes de aplicar corre `nft -c -f`, así un ruleset que no compila no llega nunca al kernel.

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `POST /network/resync` | `network.resync` |

### 3.15 Auditoría — `/audit`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /audit` | `audit.read` |

### 3.16 Fotos de perfil — `/avatars`

| | Endpoint | Permiso |
|---|---|---|
| ✅ | `GET /avatars/:key` | público |

## 4. Modelo de datos

28 tablas en `cibercp`, en `utf8mb4_unicode_ci`. La base se creó con
`utf8_bin`/utf8mb3, así que **cada migración declara el charset explícitamente**
en vez de heredarlo.

> Ojo: cuatro tablas creadas sin declarar collation —`app_settings`,
> `network_settings`, `billing_settings` y las de knex— quedaron con el default
> de MariaDB 11 (`utf8mb4_uca1400_ai_ci`). Un JOIN por columnas de texto entre
> esas y las demás da `Illegal mix of collations`.

```
roles ──< role_permissions >── permissions
  │
  └──< users ──< sesiones >── clases_de_servicio
         │  │        └── vms ── os_templates
         │  └──< payments >── bloques_de_tiempo
         │  └──< refresh_tokens
         └──< audit_log (actor)
```

### Lo del ciber

| Tabla | Rol |
|---|---|
| `clases_de_servicio` | Las dos clases, `gratis` y `paga`, con su **presupuesto de hierro** (`max_sesiones`, `max_vcpus`, `max_memoria_mb`), el tamaño de sus máquinas (`vcpus`, `memoria_mb`, `disco_gb`), cuánto dura una sesión y si se puede extender. De acá sale el largo de cada cola: no hay ninguna columna que la configure |
| `sesiones` | Una VM entregada más un reloj. `vence_at` es la fecha dura; `sin_cargo` la congela **sin borrarla**. Guarda el usuario y la contraseña que se le entregaron —en claro y a propósito: el cliente tiene que poder volver a verlas si se le fue el cartel, y no hay otra vía de entrada a esa máquina |
| `bloques_de_tiempo` | Lo que se vende: nombre, minutos y precio. No se borran, se apagan con `enabled` |
| `codigos_de_tiempo` | Lo que se **regala**: un texto que se canjea por minutos, con tope total, tope por cuenta y vencimiento. `0` en un tope significa «sin límite» |
| `canjes_de_codigo` | Cada canje, con **una copia del texto** del código. Duplicada a propósito: el canje es un movimiento histórico y tiene que poder leerse —«¿de dónde salieron estos 60 minutos?»— después de que alguien borre la campaña |
| `payments` | Cada intento de compra. `bloque_id`, `minutos` y `amount` quedan **congelados** al crear la preferencia: si alguien cambia el precio mientras el pago está en vuelo, se acredita lo que se compró y no lo que dice el catálogo hoy |
| `ips_en_enfriamiento` | La cola de direcciones que esperan antes de volver a entregarse. 120 s |

### Heredado del panel

| Tabla | Rol |
|---|---|
| `roles`, `permissions`, `role_permissions` | RBAC; se resincronizan desde `src/config/rbac.js` |
| `users` | Cuentas. **`minutos`** DECIMAL — el saldo es tiempo, no plata. `status` es `active`/`suspended`/`pending`; `theme`, `locale` y `avatar_key` son preferencias del panel |
| `user_avatars` | Foto de perfil (MEDIUMBLOB). Tabla aparte para que un `select *` sobre `users` no arrastre el blob |
| `auth_tokens` | Verificación de correo y recuperación de contraseña. Guarda el sha256, nunca el token |
| `refresh_tokens` | Sesiones del panel; también el SHA-256 |
| `vms` | Estado lógico de cada máquina. `managed=0` para las que el panel no administra; **`xml_gestionado_por_panel=0`** para las importadas del host, que es la marca que impide reescribirles el XML —y con él, la red—. `expira_at` y `sin_cargo` son su reloj; `mounted_iso` y `additions_montadas`, sus dos bandejas de CD |
| `os_templates` | Catálogo de imágenes qcow2. `en_gratis` y `en_paga` dicen en qué clase se ofrece cada una |
| `network_bridges` | El bridge. Uno solo, y no se administra desde ninguna pantalla: es topología del host |
| `capacity_settings` | Fila única: los topes de hierro del host. El disco lleva **dos**: `max_disk_gb` acota lo prometido y `min_free_disk_gb` mira bytes reales |
| `billing_settings` | Fila única: cómo se cobra (`topup_mode`), la moneda real y la etiqueta |
| `app_settings` | Fila única. `registration_enabled`, `allowed_email_domains`, `panel_name`, `logo_url` y `support_email` — estos tres últimos son lo único que la API expone **sin autenticar**, porque el login los necesita antes de que exista un token |
| `email_templates` | Plantillas de correo editables, por clave e idioma |
| `mail_queue` | Cola de envío con reintentos. `variables` puede contener una contraseña, así que ningún endpoint la expone y se vacía al entregar |
| `support_tickets` / `..._messages` / `..._attachments` | Soporte. Los mensajes son append-only y los adjuntos van como blob |
| `template_builds` | Los armados desatendidos de plantillas Windows |
| `audit_log` | Bitácora de toda acción administrativa |

## 5. Notas de infraestructura

Estos valores están en `.env` y los consume `src/config/index.js`:

| Variable | Valor | Por qué |
|---|---|---|
| `PORT` | `8081` | El panel de hosting usaba el 8080 |
| `DB_NAME` | `cibercp` | |
| `NFT_TABLE_NAME` | `cibercp` | **El más peligroso.** `nftApply` hace `delete table` y redefine: dos paneles con el mismo nombre se borran las reglas mutuamente |
| `NFT_RULES_PATH` | `/etc/cibercp/rules.nft` | |
| `VM_BRIDGE` | `ciberlan` | El único bridge, sin puertos físicos |
| `VM_SUBNET` / `VM_GATEWAY` | `172.21.0.0/24` / `172.21.0.1` | Sólo para el seed que crea la fila; la fuente de verdad es `network_bridges` |
| `VM_MTU` | `1400` | Impuesto por el túnel WireGuard `wg0`, que además hace MSS clamp a 1360 |
| `IMAGES_PATH` | `/var/lib/cibercp/images` | Discos de las VMs |
| `SEED_ISO_PATH` | `…/images/seeds` | Los seed NoCloud, en su propia carpeta para no ensuciar el listado de discos |
| `TEMPLATES_PATH` | `/var/lib/cibercp/templates` | |
| `ENFRIAMIENTO_IP_SEGUNDOS` | `120` | Cuánto espera una dirección antes de volver a entregarse |

> Los defaults de todas esas viven en `config/index.js` y **no se confía en el
> `.env`**. Es deliberado: copiar el `.env` del panel de hosting era el error más
> fácil de cometer al forkear, y el que le habría borrado las reglas de red al
> otro panel.

### Ciclos periódicos

Todos viven en `src/server.js`. Van con `setTimeout` **encadenado** y no con
`setInterval`: si una pasada tarda más que el intervalo, encadenado se corre
menos seguido, y con `setInterval` dos pasadas concurrentes se pisarían sobre la
misma fila.

| Ciclo | Cadencia | Qué hace |
|---|---|---|
| **Sesiones** | **1 min** | Vence lo vencido, recoge lo abandonado y entrega lo que espera en la cola |
| Vencimiento de máquinas | 1 min | Del mismo ciclo. **Borra** las que pasaron su `expira_at`, con su disco |
| Enfriamiento de IPs | 1 min | Del mismo ciclo. Saca de la cola las direcciones que ya cumplieron |
| Cola de correo | 20 s | Envía lo encolado, con reintentos |
| Reconcile de red | 15 min | nftables contra la base |
| Checkouts vencidos | 1 h | Marca `expired` lo que la pasarela ya no acepta |
| Latido de consolas | 30 s | Ping/pong sobre los WebSocket, y corta las de una cuenta suspendida |
| Poda de tokens | 24 h | Limpia tokens y correo viejo |

El de sesiones corre **cada minuto y no cada quince**: el reloj de una sesión es
lo que el cliente está mirando, y una máquina viva cinco minutos después de la
hora es hierro que le estamos negando al que espera en la cola.

### Lo que el panel no administra

`/etc/wireguard/wg0.conf`, las rutas, el ruteo por marca y el firewall del propio
host. El panel escribe **su** tabla de nftables y nada más.

No es pereza: si el túnel que da salida a internet dependiera de que el panel
arranque, un fallo del panel se llevaría puesto el servicio entero — y encima
dejaría sin forma de arreglarlo. Lo mismo con la ruta por defecto: un
reconciliador que «limpia lo que sobra» la borraría, y ahí no se cae el panel,
se cae el servidor.
