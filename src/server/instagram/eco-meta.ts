/** Extrae el destinatario y la hora de un eco del propio negocio. */
export function leerEcoMeta(
  evento: {
    sender?: { id?: string };
    recipient?: { id?: string };
    timestamp?: number;
    message?: { is_echo?: boolean };
  },
  cuenta: string,
  horaDeEntrega?: number,
  ahora = Date.now()
) {
  const recipientId = evento.recipient?.id;
  if (evento.message?.is_echo !== true || evento.sender?.id !== cuenta ||
      typeof recipientId !== "string" || !recipientId || recipientId === cuenta) return null;
  const hora = evento.timestamp ?? horaDeEntrega;
  const at = new Date(typeof hora === "number" && Number.isFinite(hora) && hora > 0 ? Math.min(hora, ahora) : ahora);
  return { recipientId, at };
}
