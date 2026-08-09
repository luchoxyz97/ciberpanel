'use strict'

const fs = require('node:fs')
const path = require('node:path')
const PDFDocument = require('pdfkit')

const { translate } = require('../i18n')
const { HORAS_POR_UNIDAD } = require('../utils/schemas')

/**
 * El presupuesto, en papel.
 *
 * ------------------------------------------------------------------------
 * DEVUELVE UN BUFFER, NO UN STREAM
 * ------------------------------------------------------------------------
 *
 * Son documentos de una a tres paginas, asi que juntarlos en memoria no cuesta
 * nada, y a cambio se gana lo unico que importa: **poder fallar antes de haber
 * mandado un solo byte**. Con `doc.pipe(res)`, un error a mitad del armado deja
 * al cliente con un 200 y un PDF truncado que no abre y no dice por que. Ademas
 * permite mandar `Content-Length`, que es lo que hace que la barra de progreso
 * de la descarga signifique algo.
 *
 * ------------------------------------------------------------------------
 * LA FUENTE VA EMBEBIDA, Y DESDE EL REPO
 * ------------------------------------------------------------------------
 *
 * Helvetica -- una de las 14 estandar de PDF-- alcanza para el castellano: con
 * `WinAnsiEncoding` cubre acentos y la eñe. Pero el titulo del presupuesto, el
 * nombre del panel y los rotulos de cada item son TEXTO LIBRE del usuario, y un
 * solo caracter fuera de Latin-1 rompe el render entero. DejaVu cubre latin,
 * griego y cirilico y saca ese riesgo del medio.
 *
 * Los `.ttf` se versionan en `backend/assets/fonts` y NO se resuelven desde
 * `/usr/share/fonts` del host: depender de las fuentes del sistema es
 * exactamente lo que hace que el PDF salga distinto -- o no salga-- al instalar
 * el panel en otra maquina. Si aun asi faltaran, se cae a Helvetica: se pierden
 * glifos raros, no se pierde el documento.
 */

const FUENTES = path.join(__dirname, '..', '..', 'assets', 'fonts')
const MARGEN = 50
const ANCHO = 595.28 - MARGEN * 2 // A4

/** Gris de las sublineas y las aclaraciones. El mismo del tema del panel. */
const GRIS = '#5F6368'
const TINTA = '#202124'
const LINEA = '#DADCE0'
const ACENTO = '#1A73E8'

function registrarFuentes (doc) {
  const regular = path.join(FUENTES, 'DejaVuSans.ttf')
  const negrita = path.join(FUENTES, 'DejaVuSans-Bold.ttf')

  // Se comprueba que EXISTAN antes de registrarlas, y no se envuelve el
  // `registerFont` en un try: pdfkit no abre el archivo al registrarlo sino la
  // primera vez que se usa la fuente, o sea en medio del documento, donde el
  // respaldo ya no sirve de nada.
  if (fs.existsSync(regular) && fs.existsSync(negrita)) {
    doc.registerFont('cuerpo', regular)
    doc.registerFont('titulo', negrita)
    return true
  }

  console.warn(`[pdf] faltan las fuentes en ${FUENTES}, se usa Helvetica (se pierden los glifos fuera de Latin-1)`)
  doc.registerFont('cuerpo', 'Helvetica')
  doc.registerFont('titulo', 'Helvetica-Bold')
  return false
}

/**
 * Primitiva de formato. **No la llames directo: usa `montoAuto`.**
 *
 * Con un numero fijo de decimales es una trampa, y ya cayo una vez: ver el
 * encabezado de `montoAuto`.
 */
function monto (n, locale, decimales) {
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'es-AR', {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales
  }).format(Number(n) || 0)
}

/**
 * Un importe en CREDITOS: seis decimales, SIEMPRE.
 *
 * ------------------------------------------------------------------------
 * TODO LO QUE SE IMPRIME PASA POR ACA
 * ------------------------------------------------------------------------
 *
 * No es una preferencia estetica. El panel cobra por hora y prorratea por
 * segundo, asi que un presupuesto perfectamente normal --un plan de 10 al mes
 * por UN MINUTO-- vale 0,000411. Con dos decimales fijos ese documento sale con
 * la columna de totales entera en "0,00": el item, el desglose, el total y los
 * creditos a cargar. Un presupuesto que afirma que todo es gratis.
 *
 * Paso exactamente eso: la correccion original toco solo tres sitios y dejo los
 * otros seis con `monto(n, locale)` a dos decimales. Por eso `monto` es privada
 * y sin default: para que un sitio nuevo no pueda quedarse corto por omision.
 *
 * ------------------------------------------------------------------------
 * POR QUE FIJO Y NO ADAPTATIVO, QUE ES LO QUE ERA
 * ------------------------------------------------------------------------
 *
 * Daba seis decimales por debajo de 1 y dos de ahi para arriba. Resolvia el caso
 * de arriba, pero no era la unica regla de su tipo: el panel tenia otra, con
 * OTRO umbral, para los saldos. Dos reglas parecidas conviviendo hicieron que el
 * mismo importe se escribiera de dos formas segun la pantalla que lo mostrara.
 *
 * Seis fijos cubren el caso chico igual de bien --0,000411 se imprime entero-- y
 * ademas no pueden discrepar con nada. Lo que se paga es el otro extremo: un
 * total de 305 se imprime "305,000000". Es el precio de tener una sola regla.
 *
 * Seis y no otro numero porque es la escala de `users.credits` (DECIMAL(12,6)):
 * lo que se imprime es exactamente lo que hay en la base.
 *
 * El mismo criterio vive en `formatearCredito` del frontend, y por eso la
 * pantalla y el papel dicen el mismo numero. Son COPIAS, no un modulo
 * compartido: si se toca una hay que tocar la otra.
 */
function montoAuto (n, locale) {
  return monto(n, locale, 6)
}

/**
 * El importe con la etiqueta de la moneda del lado que corresponde.
 *
 * `billing_settings.currency` es una etiqueta libre, no un codigo ISO: puede
 * decir "creditos" --que va detras del numero-- o "$" --que va delante--. De
 * donde va no se puede deducir mirando el texto sin adivinar, asi que lo dice
 * `currency_position`. Espejo de `montoConMoneda` del frontend.
 */
function conMoneda (n, locale, moneda, posicion) {
  const numero = montoAuto(n, locale)
  if (!moneda) return numero
  return posicion === 'prefix' ? `${moneda} ${numero}` : `${numero} ${moneda}`
}

function fecha (valor, locale) {
  const d = valor instanceof Date ? valor : new Date(valor)
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-AR', { dateStyle: 'long' }).format(d)
}

/** Traduce una clave del catalogo, o devuelve la clave si no esta. */
function t (locale, key, vars) {
  if (!key) return ''
  return translate(locale, key, vars) || key
}

/**
 * El nombre de una unidad de tiempo, en singular o plural.
 *
 * El `translate` del backend no resuelve plurales -- el del frontend si-- asi
 * que el sufijo se elige aca. Con una sola forma, "1 meses" o "5 mes" saldrian
 * impresos en un documento que se le manda a un cliente.
 */
function unidad (locale, unit, count) {
  return t(locale, `quotes.period.${unit}${Number(count) === 1 ? '_one' : '_other'}`)
}

/**
 * El rotulo de un item, ya armado.
 *
 * `describe` guarda CLAVES y variables, no texto, justamente para que este
 * momento -- y solo este-- decida el idioma. Un `breakdown` con "Computo del
 * plan Basico" adentro haria que el PDF en ingles dijera eso mismo.
 */
function rotulo (item, locale) {
  const d = item.describe
  if (!d) return { titulo: item.label, detalle: '' }
  const vars = { ...d.vars }
  // `network` viene como clave, no como texto: es la unica variable que a su vez
  // hay que traducir.
  if (vars.network) vars.network = t(locale, vars.network)
  return {
    titulo: `${item.label} — ${t(locale, d.titleKey, vars)}`,
    detalle: t(locale, d.subtitleKey, vars)
  }
}

/** Regla horizontal. */
function regla (doc, y, color = LINEA) {
  doc.save().moveTo(MARGEN, y).lineTo(MARGEN + ANCHO, y).lineWidth(0.5).strokeColor(color).stroke().restore()
}

/**
 * Si lo proximo no entra, pasa de pagina.
 *
 * pdfkit salta solo cuando escribe texto, pero no cuando se dibujan lineas a
 * mano, asi que las tablas hay que paginarlas a mano o las reglas quedan
 * pintadas sobre el pie.
 */
function asegurarEspacio (doc, alto) {
  if (doc.y + alto > doc.page.height - MARGEN - 30) doc.addPage()
}

async function build ({ quote, report, owner, panelName, supportEmail, locale = 'es' }) {
  const doc = new PDFDocument({ size: 'A4', margin: MARGEN, bufferPages: true })
  registrarFuentes(doc)

  const chunks = []
  const terminado = new Promise((resolve, reject) => {
    doc.on('data', (c) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  const moneda = report.credits.currency || quote.currency
  const posicion = report.credits.currency_position || 'suffix'
  /** Un importe listo para imprimir, con su etiqueta donde va. */
  const importe = (n) => conMoneda(n, locale, moneda, posicion)

  // --- Encabezado ---------------------------------------------------------
  doc.font('titulo').fontSize(18).fillColor(TINTA).text(panelName, MARGEN, MARGEN)
  doc.font('titulo').fontSize(16).fillColor(ACENTO)
    .text(t(locale, 'quotes.pdf.title'), MARGEN, MARGEN, { width: ANCHO, align: 'right' })
  doc.font('cuerpo').fontSize(10).fillColor(GRIS)
    .text(quote.number, MARGEN, MARGEN + 22, { width: ANCHO, align: 'right' })
    .text(fecha(quote.created_at, locale), { width: ANCHO, align: 'right' })

  doc.moveDown(2)
  regla(doc, doc.y)
  doc.moveDown(1)

  // --- Para quién ---------------------------------------------------------
  doc.font('titulo').fontSize(9).fillColor(GRIS).text(t(locale, 'quotes.pdf.for').toUpperCase())
  doc.font('cuerpo').fontSize(11).fillColor(TINTA).text(owner.full_name || owner.email || '—')
  if (owner.email) doc.font('cuerpo').fontSize(10).fillColor(GRIS).text(owner.email)
  if (quote.title) {
    doc.moveDown(0.5)
    doc.font('titulo').fontSize(12).fillColor(TINTA).text(quote.title)
  }

  doc.moveDown(1)
  doc.font('titulo').fontSize(9).fillColor(GRIS).text(t(locale, 'quotes.pdf.period').toUpperCase())
  doc.font('cuerpo').fontSize(11).fillColor(TINTA).text(
    t(locale, 'quotes.pdf.periodValue', {
      count: report.period.count,
      unit: unidad(locale, report.period.unit, report.period.count),
      hours: montoAuto(report.period.hours, locale)
    })
  )

  doc.moveDown(1.2)

  // --- Tabla de ítems -----------------------------------------------------
  //
  // pdfkit no tiene tablas: se dibuja a mano. Las columnas se fijan una vez acá
  // para que el encabezado y las filas no puedan desalinearse.
  const COL_TOTAL = MARGEN + ANCHO
  const COL_HORA = COL_TOTAL - 110
  const COL_CANT = COL_HORA - 50
  const ANCHO_CONCEPTO = COL_CANT - MARGEN - 10

  const encabezado = () => {
    const y = doc.y
    doc.font('titulo').fontSize(8).fillColor(GRIS)
    doc.text(t(locale, 'quotes.pdf.concept').toUpperCase(), MARGEN, y, { width: ANCHO_CONCEPTO })
    doc.text(t(locale, 'quotes.pdf.qty').toUpperCase(), COL_CANT, y, { width: 40, align: 'right' })
    doc.text(t(locale, 'quotes.pdf.perHour').toUpperCase(), COL_HORA - 10, y, { width: 60, align: 'right' })
    doc.text(t(locale, 'quotes.pdf.periodTotal').toUpperCase(), COL_HORA + 55, y, { width: 55, align: 'right' })
    doc.y = y + 14
    regla(doc, doc.y - 3)
    doc.moveDown(0.3)
  }
  encabezado()

  for (const item of report.items) {
    asegurarEspacio(doc, 60)
    const { titulo, detalle } = rotulo(item, locale)
    const y = doc.y

    doc.font('cuerpo').fontSize(10).fillColor(TINTA).text(titulo, MARGEN, y, { width: ANCHO_CONCEPTO })
    doc.font('cuerpo').fontSize(10).fillColor(TINTA)
      .text(String(item.quantity), COL_CANT, y, { width: 40, align: 'right' })
      .text(montoAuto(item.hourly, locale), COL_HORA - 10, y, { width: 60, align: 'right' })
    doc.font('titulo').fontSize(10)
      .text(montoAuto(item.period_total, locale), COL_HORA + 55, y, { width: 55, align: 'right' })

    // La posición vertical la manda la columna del concepto, que es la que
    // puede ocupar dos renglones.
    doc.x = MARGEN
    if (detalle) {
      doc.font('cuerpo').fontSize(9).fillColor(GRIS).text(detalle, MARGEN + 10, doc.y, { width: ANCHO_CONCEPTO })
    }

    // El desglose: sin ver la IP pública separada parece que el plan subió de
    // precio, porque cuesta casi como un plan chico.
    for (const l of item.lines) {
      if (item.lines.length < 2) break
      doc.font('cuerpo').fontSize(9).fillColor(GRIS).text(
        `· ${t(locale, l.labelKey, l.vars)}`, MARGEN + 10, doc.y,
        { width: ANCHO_CONCEPTO, continued: false }
      )
      doc.font('cuerpo').fontSize(9).fillColor(GRIS)
        .text(montoAuto(l.period_total, locale), COL_HORA + 55, doc.y - 11, { width: 55, align: 'right' })
      doc.x = MARGEN
    }

    // A qué llega esta red. Es lo que explica por qué hay una VPN acá adentro.
    const alcanza = item.links.out.filter((l) => l.relation === 'vpn_reaches_vm')
    if (alcanza.length) {
      doc.font('cuerpo').fontSize(9).fillColor(ACENTO).text(
        t(locale, 'quotes.pdf.reaches', { machines: alcanza.map((l) => l.label).join(', ') }),
        MARGEN + 10, doc.y, { width: ANCHO_CONCEPTO }
      )
      doc.x = MARGEN
    }

    doc.moveDown(0.6)
    regla(doc, doc.y - 4, '#EEEEEE')
  }

  // --- Totales ------------------------------------------------------------
  asegurarEspacio(doc, 140)
  doc.moveDown(0.5)
  regla(doc, doc.y)
  doc.moveDown(0.6)

  const filaTotal = (etiqueta, valor, destacada = false) => {
    const y = doc.y
    doc.font(destacada ? 'titulo' : 'cuerpo').fontSize(destacada ? 13 : 10)
      .fillColor(destacada ? TINTA : GRIS)
      .text(etiqueta, MARGEN, y, { width: ANCHO - 150, align: 'right' })
    doc.font('titulo').fontSize(destacada ? 13 : 10).fillColor(destacada ? TINTA : GRIS)
      .text(valor, MARGEN + ANCHO - 145, y, { width: 145, align: 'right' })
    doc.x = MARGEN
    doc.moveDown(0.3)
  }

  filaTotal(t(locale, 'quotes.pdf.hourlyTotal'), importe(report.totals.hourly))
  filaTotal(
    t(locale, 'quotes.pdf.totalFor', {
      count: report.period.count,
      unit: unidad(locale, report.period.unit, report.period.count)
    }),
    importe(report.totals.period_total),
    true
  )

  // --- Créditos a cargar --------------------------------------------------
  doc.moveDown(0.8)
  asegurarEspacio(doc, 70)
  const yCaja = doc.y
  const altoCaja = 46
  // Cuando no falta nada, el cartel lo DICE en vez de mostrar un "0,00" bajo el
  // rotulo "creditos a cargar", que se lee como un error de calculo. Es el mismo
  // texto que muestra el informe en pantalla.
  const hayQueCargar = report.credits.required > 0
  doc.save().roundedRect(MARGEN, yCaja, ANCHO, altoCaja, 4)
    .fillColor(hayQueCargar ? '#FEF7E0' : '#E6F4EA').fill().restore()
  doc.font('titulo').fontSize(9).fillColor(GRIS)
    .text(t(locale, hayQueCargar ? 'quotes.pdf.requiredCredits' : 'quotes.pdf.enoughBalance').toUpperCase(), MARGEN + 12, yCaja + 10)
  doc.font('titulo').fontSize(14).fillColor(TINTA)
    .text(hayQueCargar ? importe(report.credits.required) : '—', MARGEN + 12, yCaja + 23)
  doc.font('cuerpo').fontSize(8).fillColor(GRIS).text(
    t(locale, 'quotes.pdf.balanceNote', { balance: importe(report.credits.balance) }),
    MARGEN + 12, yCaja + 23, { width: ANCHO - 24, align: 'right' }
  )
  doc.y = yCaja + altoCaja + 14
  doc.x = MARGEN

  // --- Equivalencias ------------------------------------------------------
  asegurarEspacio(doc, 70)
  doc.font('titulo').fontSize(9).fillColor(GRIS).text(t(locale, 'quotes.pdf.equivalences').toUpperCase(), MARGEN, doc.y)
  doc.moveDown(0.3)
  const unidades = Object.keys(HORAS_POR_UNIDAD)
  const anchoCol = ANCHO / unidades.length
  const yEq = doc.y
  unidades.forEach((u, i) => {
    doc.font('cuerpo').fontSize(8).fillColor(GRIS)
      .text(unidad(locale, u, 1), MARGEN + i * anchoCol, yEq, { width: anchoCol - 6 })
    doc.font('titulo').fontSize(10).fillColor(TINTA)
      .text(montoAuto(report.totals.equivalencias[u] ?? 0, locale), MARGEN + i * anchoCol, yEq + 11, { width: anchoCol - 6 })
  })
  doc.y = yEq + 30
  doc.x = MARGEN

  // --- Notas y pie --------------------------------------------------------
  if (quote.notes) {
    asegurarEspacio(doc, 60)
    doc.moveDown(0.5)
    doc.font('titulo').fontSize(9).fillColor(GRIS).text(t(locale, 'quotes.pdf.notes').toUpperCase())
    doc.font('cuerpo').fontSize(10).fillColor(TINTA).text(quote.notes, { width: ANCHO })
  }

  doc.moveDown(1)
  asegurarEspacio(doc, 50)
  regla(doc, doc.y)
  doc.moveDown(0.5)
  // Las dos aclaraciones que evitan un malentendido comercial: el precio es el
  // de hoy, y esto no reserva nada.
  doc.font('cuerpo').fontSize(8).fillColor(GRIS).text(
    t(locale, 'quotes.pdf.disclaimer', { date: fecha(quote.created_at, locale) }),
    MARGEN, doc.y, { width: ANCHO }
  )
  if (supportEmail) {
    doc.font('cuerpo').fontSize(8).fillColor(GRIS)
      .text(t(locale, 'quotes.pdf.contact', { email: supportEmail }), { width: ANCHO })
  }

  // Paginación al final, sobre las páginas ya escritas: hacerlo con el evento
  // `pageAdded` numeraría sin saber cuántas son en total.
  //
  // El margen inferior se pone en 0 mientras tanto, y no es un detalle: escribir
  // por debajo del margen hace que pdfkit AGREGUE UNA PÁGINA para acomodar el
  // texto. El resultado era una página fantasma al final, y encima numerada
  // "1 de 1" en las dos -- porque el total se había contado antes de que
  // apareciera. Con el margen en 0 el pie entra donde tiene que entrar y el
  // conteo es el real.
  const rango = doc.bufferedPageRange()
  for (let i = 0; i < rango.count; i++) {
    doc.switchToPage(rango.start + i)
    const margenPrevio = doc.page.margins.bottom
    doc.page.margins.bottom = 0
    doc.font('cuerpo').fontSize(8).fillColor(GRIS).text(
      t(locale, 'quotes.pdf.page', { n: i + 1, total: rango.count }),
      MARGEN, doc.page.height - MARGEN + 6, { width: ANCHO, align: 'center', lineBreak: false }
    )
    doc.page.margins.bottom = margenPrevio
  }

  doc.end()
  return terminado
}

// `montoAuto` se exporta para el test: es donde vive la regla de que ningun
// importe distinto de cero puede imprimirse como "0,00", y esa regla ya se
// rompio una vez.
module.exports = { build, montoAuto, conMoneda }
