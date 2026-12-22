import { describe, expect, it } from "vitest";
import { extraerBorrado } from "@/server/inbox/borrados";
import { tipoDeEntrante } from "@/server/inbox/ingest";
import type { WebhookMessage } from "@/server/inbox/webhook";

/** #196 — Mensajes borrados en WhatsApp (`type: "revoke"`). */
describe("#196 · borrados", () => {
  const base = { id: "wamid.aviso", timestamp: "1795266691", type: "revoke" } as WebhookMessage;

  it("un revoke ya no se ignora: es un borrado", () => {
    expect(tipoDeEntrante("revoke")).toBe("borrado");
  });

  it("lee el wamid borrado y la hora de Meta", () => {
    const b = extraerBorrado({
      ...base,
      revoke: { original_message_id: "wamid.borrado" },
    });
    expect(b).toEqual({
      originalId: "wamid.borrado",
      fecha: new Date(1795266691 * 1000),
    });
  });

  it("sin mensaje original no hay nada que borrar", () => {
    expect(extraerBorrado(base)).toBeNull();
    expect(extraerBorrado({ ...base, revoke: {} })).toBeNull();
  });

  it("solo lee revokes", () => {
    expect(
      extraerBorrado({ ...base, type: "text", revoke: { original_message_id: "w" } })
    ).toBeNull();
  });

  it("sin timestamp válido usa la hora actual", () => {
    const antes = Date.now();
    const b = extraerBorrado({
      ...base,
      timestamp: "x",
      revoke: { original_message_id: "w" },
    });
    expect(b!.fecha.getTime()).toBeGreaterThanOrEqual(antes);
  });
});
