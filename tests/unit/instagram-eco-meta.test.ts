import { describe, expect, it } from "vitest";
import { leerEcoMeta } from "@/server/instagram/eco-meta";

const ahora = Date.UTC(2026, 11, 6, 15);
const cuenta = "ig-cuenta";
const evento = {
  sender: { id: cuenta }, recipient: { id: "igsid-cliente" },
  timestamp: ahora - 2_000, message: { is_echo: true },
};

describe("ecos nativos de Meta Instagram", () => {
  it("resuelve al destinatario del mensaje saliente y conserva la hora del evento", () => {
    expect(leerEcoMeta(evento, cuenta, ahora - 1_000, ahora)).toEqual({
      recipientId: "igsid-cliente", at: new Date(ahora - 2_000),
    });
  });

  it("descarta entradas, emisores de otra cuenta y ecos sin destinatario válido", () => {
    expect(leerEcoMeta({ ...evento, message: {} }, cuenta)).toBeNull();
    expect(leerEcoMeta({ ...evento, sender: { id: "otra-cuenta" } }, cuenta)).toBeNull();
    expect(leerEcoMeta({ ...evento, recipient: { id: cuenta } }, cuenta)).toBeNull();
    expect(leerEcoMeta({ ...evento, recipient: undefined }, cuenta)).toBeNull();
  });

  it("usa la hora de entrega para un eco sin timestamp y acota un reloj futuro", () => {
    expect(leerEcoMeta({ ...evento, timestamp: undefined }, cuenta, ahora - 3_000, ahora)?.at).toEqual(new Date(ahora - 3_000));
    expect(leerEcoMeta({ ...evento, timestamp: ahora + 300_000 }, cuenta, undefined, ahora)?.at).toEqual(new Date(ahora));
  });

  it("usa la hora local cuando falta un reloj válido del proveedor", () => {
    expect(leerEcoMeta({ ...evento, timestamp: NaN }, cuenta, undefined, ahora)?.at).toEqual(new Date(ahora));
  });
});
