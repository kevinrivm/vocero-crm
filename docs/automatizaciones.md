# Seguimientos automáticos

> Módulo opcional (085), apagado por defecto. Se enciende con `AUTOMATIZACIONES=on`.

Un cliente escribe «te pago el viernes» y se calla. El viernes alguien tendría
que acordarse de escribirle, y casi nunca pasa. Con esto, cuando una
conversación se enfría, la IA la lee, decide si vale la pena retomarla y qué
día, y ese día le escribe. Si el cliente vuelve antes, no sale nada.

No es un editor de flujos: el dueño escribe en sus palabras cuándo sí y cuándo
no, y la IA decide con eso dentro de unas reglas fijas que ninguna instrucción
puede saltarse. Tampoco es el agente: el agente (Nea u otro) contesta cuando el
cliente escribe; esto habla primero, y no necesita un agente conectado.

## Encenderlo

1. `AUTOMATIZACIONES=on` en el entorno, y redespliega. `/api/health` lo confirma
   en `features.automatizaciones`.
2. Un proveedor de IA en **Ajustes → IA** (o las variables `OPENROUTER_*`): con
   su saldo se leen las conversaciones y se redactan los mensajes.
3. Tu **zona horaria**, en Agente → Automatizaciones → *Cambiar horario*. Sin
   confirmarla no se enciende nada: «de 9 a 20» en la zona equivocada es escribirle
   a alguien de madrugada. Es la misma de la agenda y de Resultados.
4. En **Agente → Automatizaciones**, *Nueva automatización*. Nace apagada, con
   unas instrucciones de ejemplo que puedes dejar o cambiar.
5. **Vista previa**: cuenta las conversaciones recientes que revisaría y estima
   los tokens; al confirmar, las lee y te enseña a quién le habría escrito, qué
   día y con qué texto. No le escribe a nadie.
6. Enciéndela con su interruptor. Solo el dueño y los administradores pueden
   crear, cambiar o encender; el resto del equipo la ve.

## Qué pasa por dentro

1. Cada minuto el CRM busca conversaciones donde la última palabra fue del
   negocio y el cliente lleva N horas sin contestar (3 por defecto, 23 como mucho:
   después la ventana de 24 h ya se cerró).
2. La IA lee los últimos mensajes con tus instrucciones y contesta «nada» o
   «programar», con el día, el motivo y **la frase literal** del cliente en que
   se basa. Si la frase no está en el chat o el día no es uno de los permitidos,
   se descarta: no se confía en lo que la IA invente.
3. En la Bandeja aparece «Seguimiento programado» arriba del chat, con el
   motivo, la frase y un botón para cancelarlo.
4. Ese día, dentro del horario, se revisa todo otra vez. Con la ventana de 24 h
   abierta la IA redacta el mensaje (y si falla, sale tu texto de respaldo). Con
   la ventana cerrada sale la **plantilla aprobada** que elegiste. Sin plantilla
   no sale: queda en «Necesitan atención».
5. Redactar tarda unos segundos. Justo antes de mandar se revisa todo una vez más:
   si el cliente escribió, alguien contestó o la apagaste en ese rato, no sale.

## Lo que nunca hace

- Escribirle a un contacto marcado **No escribirle**. Se marca a mano en el
  panel del contacto, o solo, si el cliente pide que no le escriban.
- Escribirle a un contacto archivado.
- Escribirle a un lead ganado o perdido, ni en una conversación del Laboratorio.
- Escribir en un chat que lleva una persona o con la IA en pausa a mano. La
  casilla *También en chats que lleva una persona* lo permite cuando el equipo
  lleva las horas que digas sin escribir; nunca si la IA se pausó a mano ni si
  el traspaso fue por un cliente molesto.
- Salir fuera del horario del negocio (9:00 a 20:00, lunes a sábado; se cambia
  abajo de la tarjeta), ni más de uno al día y dos por semana a cada cliente.
- Mandar un mensaje atrasado más de un día porque el servidor estuvo apagado.
- Mandar dos veces el mismo: si el proceso se cae a medio envío, queda
  «incierto» y no se reintenta. Igual si WhatsApp no contesta. Aparece en
  «Necesitan atención» para que revises el chat.

Se cancela solo si el cliente escribe, si alguien del equipo contesta o apaga la
IA en ese chat sin fecha, si el
lead se cierra, si se borra la conversación o si se apaga la automatización.

## Programar uno a mano

En la Bandeja, panel del contacto → **Programar seguimiento**: día, hora y para
qué. Ese día la IA lee el chat y escribe con ese motivo, con las mismas reglas.
Si para entonces la ventana de 24 h estará cerrada, elige antes una plantilla en
Agente → Automatizaciones → *Seguimientos a mano*.

En un chat que lleva una persona no se puede programar (409
`en_manos_de_persona`): devuélvelo a la IA primero.

## API y MCP

Con `API_V1=on`, las mismas operaciones están en `/api/v1/automations` y
`/api/v1/followups` (contrato en `/api/v1/openapi.json`). Encender una
automatización o programar un seguimiento le escribe a clientes, así que pide el
permiso `send`.

Desde el MCP, Claude o ChatGPT pueden crearla, probarla con la vista previa,
pausarla y cancelar lo programado, con la guía `configurar_automatizaciones`.
**No** pueden encenderla ni programar: el MCP no le escribe a tus clientes. El
último paso lo da una persona en la pantalla. Tampoco pueden cambiar una que ya
está encendida (409 `esta_encendida`, también por la API): se apaga, se cambia y
el dueño la vuelve a encender. Ni quitarle a un contacto el «No escribirle».

## Si algo no sale

| Lo que dice | Qué hacer |
|---|---|
| Falta un proveedor de IA activo | Ajustes → IA. Si la llave se quedó sin saldo, el CRM espera 30 minutos y vuelve a intentar |
| Falta confirmar la zona horaria | Agente → Automatizaciones → *Cambiar horario* |
| La IA falló o tardó | Nada: se reintenta a los 5 minutos, tres veces por conversación |
| La ventana está cerrada y no hay plantilla | Elige una plantilla aprobada en la automatización |
| Falta un dato de la plantilla | Pon un texto en «Si no se sabe, pon» |
| No aparece ninguno programado | Usa la vista previa: dice por qué descartó cada una |

## Apagarlo

Quita la variable y redespliega: la tarjeta, las rutas y el barrido desaparecen,
y lo programado no sale. Las tablas se quedan; si la enciendes otra vez, lo que
venció hace más de un día se cancela solo.
