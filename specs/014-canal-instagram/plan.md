# Plan para la coexistencia en Instagram directo

Mantener el webhook y la autenticación HMAC existentes. Validar que la cuenta
conectada sea emisora y resolver el hilo por el destinatario de un eco. Usar
`splitInbound` para normalizar contenido y el índice de `wa_message_id` para
deduplicar con el ID de Meta. Consultar tanto el identificador de salida
histórico de Vocero como el del eco. Registrar mensaje y pausa en una
transacción, acotada por organización y conversación.

El receptor conserva la procedencia de la firma en un formato interno
distinguible de un cuerpo externo. El worker acepta los eventos guardados
antes de la actualización y mantiene el tratamiento previo de sus ecos.
En una actualización con varios workers, detener los de la versión anterior
antes de activar este receptor para que no consuman una fuente desconocida.

Usar el bloqueo de la fila de conversación para ordenar los ecos y el envío
directo de texto hasta que el ID de la plataforma se guarde. Acotar el tiempo
de la llamada a Graph y reevaluar la pausa y la ventana antes de enviar. El
webhook acusa recibo y se procesa en el worker existente. Mantener el formato
SSE y publicar tras confirmar la transacción.

Al recibir un webhook nuevo, usar el mismo reloj para el primer vencimiento
y el reclamo inmediato. Un vencimiento inicial con microsegundos de Postgres
podía dejar un evento disponible recién en el siguiente barrido.

Para delimitar una ráfaga, ordenar el eco nativo por la hora del proveedor.
Aplicar el mismo criterio al rescate de mensajes debidos y a la nota de
atención humana. La fecha de inserción sigue siendo el cursor de la bandeja.

Si Graph acepta un mensaje y Vocero pierde el acuse, el eco puede llegar sin
un MID de salida local con el que compararlo. En ese caso se conserva como
saliente de origen manual y la conversación queda protegida. La garantía de
cancelación comienza cuando la pausa queda guardada. Un envío que ya inició
la llamada a Graph puede completarse.

Probar el flujo con Postgres local y una respuesta de Graph simulada. Cubrir
los dos órdenes de llegada del eco, pausas preexistentes, reactivación,
duplicados, ventana y regresiones. La recepción de ecos de una cuenta real
requiere una integración de Meta autorizada y se verifica por separado.
[Guion local](../../tests/e2e/us-instagram-eco-nativo.md).
