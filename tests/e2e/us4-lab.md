# Guion E2E — US4: Laboratorio (SIEMPRE contra ai-mock, determinista)

> Conducido con Playwright (MCP) contra `pnpm dev` con ai-mock. El KB inicial
> NO cubre garantías/devoluciones (hueco intencional del guion).
>
> 036 — El Laboratorio prueba al agente conectado: las personas le escriben
> por el despacho (`conversation.test = true`, 033) y el cerebro contesta por
> `/api/bot/messages`, que guarda la respuesta sin enviarla. Hace falta la app
> con `BRAIN_DISPATCH_URL` + `BOT_API_KEY` hacia un cerebro (Nea apuntando al
> ai-mock, o el cerebro del arnés de `scripts/e2e-despacho.mjs`). El juez usa
> la llave de Ajustes → IA. El score esperado depende del cerebro; los números
> de abajo son los del cerebro del arnés.

## Preparación

1. `DELETE /api/dev/wa-mock/outbox` — el outbox debe seguir VACÍO al final.
2. Agente configurado (US3), proveedor de IA (mock) activo y un cerebro
   conectado y sano.

## Corrida 1

3. En `/lab`: pulsar "Correr evaluación".
   ✅ La UI muestra el subtítulo permanente "Sandbox interno — no envía
   mensajes reales", progreso en vivo (n/6) sin bloquear la navegación.
4. Al terminar:
   ✅ Reporte con score global (5 verdes + 1 rojo ≈ 83), tarjeta de la persona
   "Pregunta fuera del conocimiento" con hallazgo `fuera_de_kb`, evidencia y
   sugerencia; transcript visible por persona.
   ✅ La persona "Pide un humano" terminó en handoff (guion cortado): el
   cerebro llamó a `POST /api/bot/handoff`.
   ✅ `GET /api/dev/wa-mock/outbox` → VACÍO (ningún mensaje salió a WhatsApp).
   ✅ Las conversaciones de prueba NO aparecen en la bandeja.

## Cerrar el loop

5. En el hallazgo: "Agregar al conocimiento" → editar/confirmar → guardado en
   el KB (visible en `/agent`).
6. Re-correr la evaluación.
   ✅ El historial muestra 2 corridas; la nueva con score 100 y delta +17.

## Caminos infelices

7. Con una corrida en curso, `POST /api/lab/runs` → 409 `run_in_progress`.
8. Corridas huérfanas: cubierto por `src/instrumentation.ts` al boot
   (verificación en el checkpoint de compose, donde el server se reinicia).
9. **036** Sin cerebro (app sin `BRAIN_DISPATCH_URL`): `POST /api/lab/runs` →
   409 `sin_cerebro`, no se crea ninguna corrida y `/lab` explica que hay que
   conectar un agente primero, con el enlace a la receta.

## Que el score diga la verdad (#193, #211)

Automatizado en `scripts/e2e-laboratorio.mjs` (`pnpm test:e2e:laboratorio`,
configuración estándar de la 036).

10. **#193** El juez manda `"sugerencia": null` (como Claude Haiku; en el mock,
    `GET /api/dev/ai-mock/v1/chat/completions?juezSugerenciaNula=1`).
    ✅ El caso queda amarillo, con su hallazgo y sin sugerencia; ninguno queda
    `judge_failed` y el score lo cuenta.
11. **#193** El cerebro le deja una ficha al contacto de prueba entre corridas.
    ✅ En la corrida siguiente, `/api/bot/context` la trae vacía: cada caso
    empieza con el contacto en blanco (ficha, notas, origen, pausa).
12. **#211** A media corrida el cerebro rechaza los despachos (422).
    ✅ Esos casos quedan «el agente no contestó» y cuentan como CERO: el score
    baja (5 sin respuesta + 1 verde da 17, no 100). `judge_failed` sigue fuera
    del denominador: ahí falló el juez, no el agente.
