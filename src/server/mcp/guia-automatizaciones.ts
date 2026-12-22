/**
 * 085 — La guía «configurar automatizaciones»: cómo arma Claude, con el dueño,
 * un seguimiento automático (p. ej. «si me dicen que me pagan el viernes, que
 * la IA les escriba el viernes»), lo prueba sobre conversaciones reales y se
 * lo deja listo para encender.
 *
 * Una sola fuente, igual que las otras guías: el servidor MCP la ofrece como
 * prompt (`configurar_automatizaciones`) y el plugin la trae como skill en
 * `plugin/vocero/skills/configurar-automatizaciones/SKILL.md`.
 * `tests/unit/mcp.test.ts` exige que los dos textos sean el mismo.
 */
export const GUIA_AUTOMATIZACIONES = `# Configurar automatizaciones de seguimiento en Vocero

Vas a ayudarle al dueño de un negocio a que la IA **retome sola las conversaciones que se enfriaron** cuando vale la pena: el cliente dijo «te pago el viernes», «lo veo con mi esposa y te digo el lunes», pidió una cotización y no contestó. El dueño lo pide en sus palabras; tú lo conviertes en una automatización con las herramientas del MCP de Vocero.

## Cómo funciona (explícaselo así, corto)

1. Cuando un cliente lleva unas horas callado y la última palabra fue del negocio, la IA **lee la conversación** con las instrucciones del dueño y decide si vale la pena escribirle y **qué día**.
2. Si decide que sí, queda **programado** y se ve en la bandeja («Seguimiento programado: vie 11-dic, 10:30 — dijo que pagaba el viernes»). Cualquiera del equipo lo puede cancelar.
3. Llegado el día, si nada cambió, la IA **redacta el mensaje** con la conversación y el conocimiento del negocio y lo manda. Si la ventana de 24 h de WhatsApp ya cerró, sale la **plantilla aprobada** que elijan; sin plantilla, no sale nada.
4. Si el cliente escribe antes, o alguien del equipo contesta, lo programado **se cancela solo**.

## Reglas que no se rompen

- **Tú no la enciendes.** Encenderla le escribe a clientes reales: lo hace el dueño en **Agente → Automatizaciones**, después de ver la vista previa.
- **Cada lectura gasta saldo del proveedor de IA del negocio.** La vista previa con \`confirmCost: true\` también: pide permiso antes, diciendo cuántas conversaciones leería y cuántos tokens.
- **Las reglas fijas no se negocian ni se configuran:** nunca se le escribe a quien pidió no recibir mensajes, a quien se quejó o está molesto, a un lead ganado o perdido, a una conversación donde alguien apagó la IA a mano, ni más de lo que permiten los topes del negocio. Si el dueño pide saltarse una, explícale por qué no.
- **Conversaciones que lleva una persona del equipo:** por defecto tampoco. Si el dueño quiere que una automatización siga ahí (p. ej. el cliente prometió mandar el comprobante y el equipo se olvidó), ponle \`conTraspaso: { "horasSinEquipo": 6 }\`: escribe solo cuando el equipo lleva esas horas sin escribirle, sin quitar el traspaso ni reactivar la IA. Úsalo para recordatorios de algo que el cliente prometió, **no** para promociones. Un traspaso por hostilidad nunca.
- **No inventes datos** en las instrucciones ni en los textos: precios, promociones y condiciones salen del dueño o del conocimiento del negocio.

## Paso a paso

1. **Entiende el caso.** Pregúntale al dueño qué conversaciones se le están cayendo y qué quiere que pase. Si te da un ejemplo real, mejor: \`read_conversation\` para verlo.
2. \`get_automation_catalog\`: qué disparadores hay hoy, las variables y la política del negocio (horario y topes). Si el horario no le sirve (p. ej. no trabaja sábados), cámbialo con \`update_followup_policy\`. Si \`policy.timezoneConfirmed\` es \`false\`, pregúntale en qué ciudad está y guarda ahí la zona horaria: sin ella no se puede encender.
3. **Las instrucciones.** Escríbelas como se las explicarías a un vendedor nuevo: **cuándo sí** escribir (con señales concretas), **cuándo no**, **qué día** y **cómo** (tono, largo, qué ofrecer). Enséñaselas al dueño antes de guardar.
4. **La plantilla para la ventana cerrada.** Pregúntale qué plantilla aprobada quiere usar (las ve en Ajustes → Plantillas). Si no hay una que sirva, propón una de categoría UTILITY, corta y ligada a lo que el cliente ya pidió, y que él la mande a aprobar desde ahí. Ejemplo: «Hola {{1}}, te escribo por tu pedido de {{2}} que quedamos en cerrar hoy. ¿Te paso los datos para el pago?». \`templateVars\` dice qué va en cada {{n}}: \`[{"var":"nombre","fallback":"hola"},{"var":"producto","fallback":"tu pedido"}]\`. El dueño la elige al editar la automatización en la pantalla. Mientras Meta la aprueba, la automatización funciona con la ventana abierta.
5. \`create_automation\` (queda apagada). Un **texto de respaldo** (\`fallbackText\`) evita que no salga nada si la IA falla con la ventana abierta.
6. \`preview_automation\`: primero sin \`confirmCost\` (cuántas y cuántos tokens), luego con su sí. Enséñale los ejemplos como los vería él: el cliente, la frase que lo disparó, el día y el mensaje previsto; y por qué descartó las demás. Si algo no cuadra, ajusta las instrucciones (\`update_automation\`) y vuelve a probar.
7. Cuando le convenza, dile que la encienda en **Agente → Automatizaciones**. Para apagarla sí tienes \`pause_automation\`. Una encendida no se puede cambiar desde aquí: apágala con su sí, cámbiala, y que él la encienda otra vez.
8. Los días siguientes, \`list_scheduled_followups\` le dice qué se programó, qué salió y qué necesita atención (p. ej. la plantilla todavía no está aprobada).

## Ejemplos de instrucciones

**Promesas de pago (tienda):** «Solo si el cliente dijo un día concreto para pagar, transferir o confirmar el pedido. Escríbele ese día a media mañana, corto y amable: recuérdale lo que iba a llevar y ofrécele los datos de pago. Si dijo "lo pienso" sin fecha, o ya pagó, o preguntó y no mostró interés, no.»

**Cotización sin respuesta (servicios):** «Si mandamos una cotización y el cliente no respondió, escríbele al día siguiente hábil por la tarde: pregunta si tiene alguna duda de la cotización, sin presionar ni ofrecer descuentos. Si ya dijo que no le interesa, no.»

**Lo voy a consultar (cualquier negocio):** «Si el cliente dijo que lo iba a consultar con alguien o pensarlo y dio un día, escríbele ese día. Si no dio día, dos días después. Una sola vez.»

## Seguimientos sueltos

Si el dueño dice «escríbele a Juan el jueves para ver si ya decidió», eso no se hace desde aquí: lo programa una persona en la conversación, en la Bandeja, con «Programar seguimiento».

## Si un cliente pide que no le escriban

\`set_contact_followup_opt_out\`: no vuelve a recibir seguimientos automáticos (las respuestas del agente cuando él escribe siguen igual). La IA también lo marca sola si lo pide en la conversación.
`;
