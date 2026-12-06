import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { env, recibirEvento } = vi.hoisted(() => ({
  env: { META_WEBHOOK_VERIFY_TOKEN: "verificacion-de-prueba", META_APP_SECRET: "" },
  recibirEvento: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/server/channels/enabled", () => ({ isChannelEnabled: () => true }));
vi.mock("@/server/webhooks/recibir", () => ({ recibirEvento }));
vi.mock("@/server/zernio", () => ({ zernioSignatureFrom: vi.fn() }));
vi.mock("@/server/zernio/dispatch", () => ({ isAuthenticZernioDelivery: vi.fn() }));

import { POST } from "@/app/api/webhooks/ig/[webhookToken]/route";

const secreto = "app-secret-local-de-prueba";
const meta = { object: "instagram", entry: [{ id: "17840000000000000" }], firmaVerificada: true };
const cuerpo = JSON.stringify(meta);
const firma = `sha256=${createHmac("sha256", secreto).update(cuerpo).digest("hex")}`;

function entregar(header?: string, body = cuerpo) {
  const headers = new Headers();
  if (header) headers.set("x-hub-signature-256", header);
  const url = `http://localhost/api/webhooks/ig/${env.META_WEBHOOK_VERIFY_TOKEN}`;
  return POST(new Request(url, { method: "POST", headers, body }), {
    params: Promise.resolve({ webhookToken: env.META_WEBHOOK_VERIFY_TOKEN }),
  });
}

beforeEach(() => {
  env.META_APP_SECRET = secreto;
  recibirEvento.mockReset().mockResolvedValue(Response.json({ received: true }));
});

describe("procedencia de la entrega de Instagram", () => {
  it("marca para persistencia solo después de verificar el HMAC del cuerpo original", async () => {
    expect((await entregar(firma)).status).toBe(200);
    expect(recibirEvento).toHaveBeenCalledWith("meta_instagram_firmado", meta, cuerpo, "ig");
  });

  it("rechaza una firma ausente o de otro cuerpo sin persistir el evento", async () => {
    expect((await entregar()).status).toBe(401);
    expect((await entregar(firma, `${cuerpo} `)).status).toBe(401);
    expect(recibirEvento).not.toHaveBeenCalled();
  });

  it("sin App Secret no toma como prueba el header ni un campo del JSON", async () => {
    env.META_APP_SECRET = "";
    expect((await entregar(firma)).status).toBe(200);
    expect(recibirEvento).toHaveBeenCalledWith("meta_instagram", meta, cuerpo, "ig");
  });
});
