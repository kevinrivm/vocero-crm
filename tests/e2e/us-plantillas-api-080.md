# Guion E2E — 080: escribir primero desde un programa

Automatizado en `scripts/e2e-plantillas-api-080.mjs`
(`pnpm test:e2e:plantillas-api`). Requiere la app viva con `API_V1=on` y
`WA_MOCK_ENABLED=true`.

## Preparación

1. La dueña entra y conecta WhatsApp (wa-mock).
2. Crea dos llaves: una solo con `operate` y otra con `operate` + `send`.
3. Da de alta una plantilla de tres variables y la aprueba Meta (wa-mock);
   otra queda sin aprobar.
4. Crea un contacto por la v1, sin conversación.

## Pasos y resultado esperado

| # | Paso | Resultado |
|---|---|---|
| 1 | `POST /api/v1/templates/send` con la llave sin `send` | 403 `insufficient_scope` |
| 2 | Con `contactId` y la llave con `send` | 200 `{messageId, conversationId}`; sale una plantilla a Meta con las tres variables en orden; queda en el hilo ya sustituida; la IA sigue encendida y no cuenta como salida del equipo |
| 3 | El cliente contesta y se repite con `contactId` | 409 `window_open`; no sale nada a Meta |
| 4 | Con `conversationId` | 200; la IA sigue encendida |
| 5 | La misma plantilla desde la Bandeja | 200 y la IA se pausa (`manual_reply`, 068) |
| 6 | Abrir desde la ficha de un contacto nuevo | 200 con las mismas llaves de antes; cuenta como salida del equipo (076) |
| 7 | La ficha con la ventana abierta o un contacto inventado | 409 `window_open` / 404 |

## Caminos infelices (v1)

- Sin destino o con `contactId` y `conversationId` a la vez: 422.
- Contacto, conversación o plantilla inventados: 404, nunca 500.
- Plantilla sin aprobar: 422.
- Falta una variable: 422 y el mensaje dice cuál (`{{3}}`).
