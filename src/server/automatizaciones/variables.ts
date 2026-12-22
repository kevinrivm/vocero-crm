import { primerNombre } from "@/lib/respuestas-rapidas";
import type { VariableDePlantilla } from "./catalogo";

/**
 * 085 — Los valores de `{{n}}` de una plantilla, del catálogo de variables.
 * Puro. Si alguna queda vacía y no tiene respaldo, no se manda nada: una
 * plantilla con un hueco es peor que no escribir.
 */

/** Nombres de perfil que no son un nombre. */
const NOMBRES_DE_RESPALDO = new Set(["contacto de whatsapp"]);

export type DatosParaVariables = {
  contacto: string | null;
  negocio: string | null;
  producto: string | null;
  montoCentavos: number | null;
  moneda: string | null;
};

export function nombreLimpio(nombre: string | null | undefined): string {
  if (!nombre || NOMBRES_DE_RESPALDO.has(nombre.trim().toLowerCase())) return "";
  return primerNombre(nombre);
}

function monto(centavos: number | null, moneda: string | null): string {
  if (centavos == null) return "";
  const n = (centavos / 100).toLocaleString("es-MX", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return `$${n}${moneda ? ` ${moneda.toUpperCase()}` : ""}`;
}

export function resolverVariables(
  mapeo: readonly VariableDePlantilla[],
  datos: DatosParaVariables
): { ok: true; valores: string[] } | { ok: false; faltante: string } {
  const valores: string[] = [];
  for (const v of mapeo) {
    let valor = "";
    if (v.var === "nombre") valor = nombreLimpio(datos.contacto);
    else if (v.var === "negocio") valor = (datos.negocio ?? "").trim();
    else if (v.var === "producto") valor = (datos.producto ?? "").trim();
    else if (v.var === "monto") valor = monto(datos.montoCentavos, datos.moneda);
    else if (v.var === "texto_fijo") valor = (v.value ?? "").trim();
    if (!valor) valor = (v.fallback ?? "").trim();
    if (!valor) return { ok: false, faltante: v.var };
    valores.push(valor.slice(0, 200));
  }
  return { ok: true, valores };
}

/**
 * Pura: el texto de respaldo tal como sale. `{nombre}` es el primer nombre;
 * sin nombre (o con uno que es un teléfono) se quita limpio, sin dejar
 * espacios dobles ni «Hola ,».
 */
export function textoDeRespaldo(texto: string, nombre: string | null | undefined): string {
  const primero = nombreLimpio(nombre);
  const patron = /\{\s*nombre\s*\}/giu;
  if (primero) return texto.replace(patron, () => primero).trim();
  return texto
    .split("\n")
    .map((linea) =>
      linea
        .replace(/[ \t]*\{\s*nombre\s*\}/giu, "")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/[ \t]+([,.;:!?])/g, "$1")
        // «{nombre}, ¿pudiste…?» → «¿pudiste…?»
        .replace(/^[ \t]*[,;:][ \t]*/, "")
        .trimEnd()
    )
    .join("\n")
    .trim();
}
