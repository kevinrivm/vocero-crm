# Guion E2E — #196: mensajes borrados en WhatsApp

Automatizado en `scripts/e2e-mensaje-eliminado.mjs`
(`pnpm test:e2e:mensaje-eliminado`, configuración estándar de la 036).

Meta avisa del borrado con un mensaje `type: "revoke"` que trae
`revoke.original_message_id`. Solo llega a números en coexistencia (app de
WhatsApp Business + Cloud API), cuando quien mandó el mensaje lo borra en los
2 días siguientes. Llega también como eco cuando alguien del negocio borra
desde el teléfono un mensaje suyo.

## El cliente borra

1. Entran dos mensajes del cliente; el agente contesta.
2. Llega un `revoke` del segundo.
   ✅ Solo ese queda con `deletedAt`; el primero sigue igual.
   ✅ No se crea ningún mensaje (ni vacío), no suma no leídos y no despierta
   al cerebro.
3. El mismo `revoke` otra vez → no cambia la hora. Un `revoke` de un `wamid`
   que el CRM no tiene → 200, sin efecto. Un `revoke` de otro número sobre un
   mensaje ajeno → ignorado.
4. La búsqueda de mensajes ya no lo encuentra.

## El negocio borra desde el teléfono

5. Eco de un texto del negocio y luego su `revoke`.
   ✅ El saliente queda borrado y la lista dice «🚫 Mensaje eliminado».
6. Un eco de `revoke` sobre un mensaje del cliente → ignorado.

## La bandeja

7. Abrir el hilo.
   ✅ Las burbujas borradas dicen «Este mensaje fue eliminado», sin el
   contenido ni la cita, y sin menú de citar, reenviar, copiar o reaccionar.
   ✅ «Ver lo que decía» le enseña al equipo el texto original (el renglón se
   conserva: el equipo pudo haberlo leído y contestado).
8. Con el hilo abierto llega otro `revoke`.
   ✅ La burbuja cambia en vivo (`message.deleted` por SSE), sin recargar.
