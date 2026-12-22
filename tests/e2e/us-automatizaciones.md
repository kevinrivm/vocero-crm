# E2E — 085: seguimientos automáticos

Automatizado en `scripts/e2e-automatizaciones.mjs` (`pnpm test:e2e:automatizaciones`).
El mismo guion sirve para los dos modos: mira `/api/health` y corre el que toque.

## Preparación

- App viva (`next dev`) con los mocks (`WA_MOCK_ENABLED=true`,
  `META_GRAPH_BASE_URL` → wa-mock, `OPENROUTER_BASE_URL` → ai-mock).
- `AUTOMATIZACIONES=on` para el modo encendido; sin ella, el apagado.
- `API_V1=on` para los casos de la API y el MCP (sin ella se saltan).
- `DATABASE_URL` en el entorno del guion: el paso del tiempo se simula moviendo
  horas en la base, y `POST /api/dev/automatizaciones-tick` corre una vuelta.
- Base limpia. No hace falta el cerebro falso: el Agente queda apagado.

El ai-mock juzga por lo que dijo el cliente: «te pago el viernes» → programar ese
día; «ya no me escribas» → no contactar; `[dia-inventado]` → un día que no
existe en la lista.

## Encendida

0. **Configuración.** Nace apagada. 422 para un horario al revés, un disparador
   que no existe y variables que no cuadran con la plantilla. 409 con el nombre
   repetido y sin proveedor de IA. Sin zona horaria
   confirmada, 409 `sin_zona_horaria`. Un miembro la ve, pero todo cambio le da 403.
1. **Promesa de pago.** Se programa una sola vez, para el viernes y con la frase
   del cliente. Antes no sale nada. Llegada la hora, con dos vueltas a la vez,
   sale un solo mensaje redactado por la IA y llega a Meta.
2. **El cliente escribe antes** → cancelado (`cliente_escribio`).
3. **El equipo contesta** → cancelado (`persona_contesto`).
   **Mientras la IA piensa** (el ai-mock tarda 4 s): si el cliente escribe o la
   apagan mientras se redacta, no sale; si escribe mientras se lee el chat, no se
   programa.
4. **Ventana cerrada.** Sin plantilla, «atención» y nada sale. Con plantilla,
   sale con el nombre y el producto en sus huecos.
5. **«Ya no me escribas».** Descartado; el contacto queda «No escribirle» y ni a
   mano se le puede programar.
6. **Lo que nunca sale.** Un día inventado, un contacto archivado, un chat que lleva una persona, el
   Laboratorio, un chat donde la respuesta del negocio falló, un lead ganado.
7. **Fuera de horario** se aplaza; **un día tarde** caduca.
8. **A mano por la API.** 201, el segundo 409, una fecha pasada 422, cancelar, cancelar otra vez 409.
9. **Vista previa.** Sin confirmar solo cuenta; confirmada juzga; en ningún caso
   escribe filas ni mensajes.
10. **Chats del equipo (`conTraspaso`).** Con el equipo callado 10 h sale sin
    quitar el traspaso; con el equipo reciente, en pausa a mano o por hostilidad,
    no.
11. **API v1 y MCP.** Encender pide `send`; una encendida no se cambia (409). El MCP no trae `enable_automation`
    ni `schedule_followup`.
12. **Navegador.** Crear con plantilla, vista previa, encender (avisa que le
    escribe a clientes reales), apagar, cambiar el horario; en la Bandeja,
    programar, cancelar y «No escribirle»; lo que hace el motor aparece y
    desaparece sin recargar; en el teléfono no se desborda; en portugués no
    queda español; un miembro no ve los botones.
13. **La IA tropieza (503).** No se descarta ni se insiste: pausa de 5 minutos, y a
    la tercera se descarta esa y siguen las demás.

## Apagada

Toda la superficie responde 404; con una automatización encendida en la base de
antes, el motor no lee ni escribe a nadie; Agente no trae la tarjeta ni la
Bandeja la sección.
