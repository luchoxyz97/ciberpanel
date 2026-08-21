/**
 * Abrir la consola de una VM en una ventana propia.
 *
 * Vive suelto y no dentro del detalle de la VM porque también lo usa el
 * listado, y ese import cruzado ataba las dos páginas: cargar la lista bajaba
 * las 870 líneas del detalle, y ninguna de las dos podía cargarse de forma
 * diferida sin arrastrar a la otra.
 *
 * El nombre de ventana por VM es lo que hace que abrir la consola de la misma
 * máquina dos veces reutilice la ventana en vez de apilar copias.
 */
export function openConsoleWindow (vmId: number, kind: 'console' | 'serial' | 'rdp' = 'console') {
  window.open(
    `/console/${vmId}?kind=${kind}`,
    `vpscp-console-${vmId}`,
    'width=1280,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes'
  )
}
