# 085 — Seguimientos automáticos

**Status**: Implementada. Unitarias y arnés `e2e-automatizaciones` en verde con la
bandera encendida y apagada. Migración `0037_automatizaciones`.

Puerto de las automatizaciones agénticas de Vocero Cloud (allá, sus specs 253 y
259), adaptado a una instancia = un negocio.

## Problema

Los clientes dicen «te pago el viernes», «lo veo con mi socio», y se callan. El
agente solo contesta cuando le escriben y nadie del equipo se acuerda de retomar.
Esas ventas se pierden por olvido, no por precio.

## Historias

- **H1.** Como dueño, describo en mis palabras cuándo retomar una conversación
  fría y la IA lo hace el día que toca.
- **H2.** Como dueño, antes de encenderla veo qué habría hecho con mis
  conversaciones reales, sin que le escriba a nadie.
- **H3.** Como parte del equipo, veo en la Bandeja lo programado, lo cancelo, y
  programo uno a mano.
- **H4.** Como cliente, si digo que no me escriban, no me vuelven a escribir.

## Decisiones

- **Formulario, no lienzo.** Lo fijo (disparador, horario, topes, plantilla) es un
  catálogo; lo demás son instrucciones en texto. Hoy el único disparador que se
  crea es `silencio`; `cita` y `etapa` están reservados en el esquema.
- **No es un turno del agente.** La 036 sacó al agente del proceso y esto no lo
  devuelve: nunca contesta un entrante, solo retoma cuando el negocio habló al
  último, con la llave de Ajustes → IA. Funciona con el Agente apagado.
- **La IA propone, el código decide.** El juicio trae el día y la frase literal
  del cliente; un día fuera de la lista o una frase que no está en el chat se
  descarta. Las reglas de `reglas.ts` se revisan al juzgar y otra vez al enviar.
- **Un candado por evento.** `scheduled_followup.event_key` es único y se reclama
  antes de gastar en el modelo; hay a lo más un seguimiento activo por
  conversación (índice parcial). El envío se reclama en una transacción: si el
  proceso muere a medio envío queda `incierto`, sin reintento.
- **Se revisa dos veces al enviar**, antes y después de redactar: la IA tarda
  segundos y en ese rato el cliente puede escribir. Se compara contra el último
  mensaje que se leyó al decidir (`seen_inbound_at`), no contra la hora en que se
  guardó la fila.
- **La zona horaria se confirma.** Con `AGENDA` apagada no había dónde ponerla y
  todo negocio quedaba en Ciudad de México. Se guarda en `calendar_settings`, de
  donde ya la leen la agenda y Resultados, y sin ella no se enciende ni se
  programa.
- **Un tropiezo de la IA no quema la conversación.** Un 429, un 5xx o un timeout
  liberan el evento y pausan 5 minutos; a la tercera se descarta esa.
- **Detrás de `AUTOMATIZACIONES`** (ADR-001): apagada, 404, sin barrido y sin
  pantallas; la migración se aplica igual.
- **Los permisos.** Crear, cambiar, encender y mover el horario: dueño o
  administrador. Programar, cancelar y «No escribirle»: cualquiera del equipo.
- **El MCP no enciende ni programa.** En el raíz el MCP no le escribe a clientes;
  en Cloud esas dos herramientas sí existen. Por lo mismo, ni el MCP ni la API v1
  cambian una encendida, y el MCP solo pone «No escribirle», no lo quita.

## Qué cambia frente a Cloud

- La bandera es de la instancia (`AUTOMATIZACIONES`), no una lista de negocios.
- La vista previa estima tokens, no dólares: aquí cada quien elige proveedor.
- No hay historial de versiones de la configuración ni la marca `needs_human`:
  «en manos de una persona» es `handoff_at`.
- Nuevo aquí: a la hora de enviar se vuelve a revisar el horario (se aplaza) y se
  cancela lo que venció hace más de un día (`caducado`); la pantalla crea y
  edita, y se programa a mano desde la Bandeja; portugués.

## Fuera de alcance

Disparadores por cita o por etapa, secuencias de varios mensajes, y programar a
mano en un chat que lleva una persona (409).

## Verificación

`tests/unit/automatizaciones.test.ts`, `tests/unit/mcp.test.ts` y
[tests/e2e/us-automatizaciones.md](../../tests/e2e/us-automatizaciones.md). Guía de
uso: [docs/automatizaciones.md](../../docs/automatizaciones.md).
