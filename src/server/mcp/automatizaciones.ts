/**
 * 085 — Herramientas MCP de Automatizaciones: que el dueño le pida a Claude
 * «si alguien me dice que me paga el viernes, que la IA le escriba ese día» y
 * Claude la arme y la pruebe sobre conversaciones reales.
 *
 * Igual que las demás, cada una es una llamada a la API v1 con la misma llave.
 * Solo existen con la bandera `AUTOMATIZACIONES`. Encender una y programar un
 * seguimiento suelto le escriben a clientes reales, y el MCP del raíz no le
 * escribe a nadie (`permitidaPara`): eso lo hace una persona en la pantalla, o
 * un programa por la API v1 con una llave que tenga `send`.
 */
import * as automations from "@/app/api/v1/automations/route";
import * as catalog from "@/app/api/v1/automations/catalog/route";
import * as policy from "@/app/api/v1/automations/policy/route";
import * as automation from "@/app/api/v1/automations/[id]/route";
import * as preview from "@/app/api/v1/automations/[id]/preview/route";
import * as pause from "@/app/api/v1/automations/[id]/pause/route";
import * as followups from "@/app/api/v1/followups/route";
import * as cancel from "@/app/api/v1/followups/[id]/cancel/route";
import * as optOut from "@/app/api/v1/contacts/[id]/followup-opt-out/route";
import type { Herramienta, Llamada } from "./herramientas";

type Args = Record<string, unknown>;
const h = (fn: unknown) => fn as Llamada["handler"];
const id = { type: "string", description: "Id de la automatización (empieza con au_)" };

function solo(args: Args, claves: string[]) {
  const out: Args = {};
  for (const k of claves) if (k in args && args[k] !== undefined) out[k] = args[k];
  return out;
}

const CAMPOS = {
  name: { type: "string", maxLength: 80, description: "Para reconocerla, p. ej. «Promesas de pago»" },
  triggerParams: {
    type: "object",
    description: "Parámetros del disparador (ver get_automation_catalog). Para silencio: { horas } = cuántas horas callado el cliente antes de juzgar (3 por defecto).",
  },
  objective: {
    type: "string",
    maxLength: 500,
    description: "Qué busca, en una frase: «cerrar la venta cuando el cliente prometió pagar o decidir»",
  },
  instructions: {
    type: "string",
    maxLength: 4000,
    description:
      "En lenguaje natural, CUÁNDO sí escribir y cuándo no, y cómo. Lo lee la IA que juzga cada conversación y la que redacta el mensaje. Ej.: «Solo si el cliente dijo un día concreto para pagar o decidir. Si dijo que lo piensa sin fecha, no. Escribe ese día a media mañana, corto y sin presión.»",
  },
  maxDaysAhead: { type: "integer", minimum: 1, maximum: 30, description: "Hasta cuántos días adelante puede programar la IA (14 por defecto)" },
  templateId: {
    type: ["string", "null"],
    description: "Id de una plantilla APROBADA que sale si la ventana de 24 h ya cerró. Sin plantilla, con la ventana cerrada no sale nada.",
  },
  templateVars: {
    type: "array",
    maxItems: 10,
    description: "Qué va en {{1}}, {{2}}… de la plantilla, en orden; tantas entradas como variables tenga. var ∈ nombre, negocio, producto, monto, texto_fijo (este con value). fallback = qué poner si falta el dato.",
    items: {
      type: "object",
      properties: {
        var: { type: "string", enum: ["nombre", "negocio", "producto", "monto", "texto_fijo"] },
        fallback: { type: "string" },
        value: { type: "string" },
      },
      required: ["var"],
      additionalProperties: false,
    },
  },
  fallbackText: {
    type: ["string", "null"],
    maxLength: 1000,
    description: "Texto de respaldo con la ventana abierta si la IA no puede redactar; {nombre} se cambia por el nombre del cliente",
  },
  conTraspaso: {
    type: ["object", "null"],
    description:
      "También escribe en una conversación que ya tiene una persona del equipo, cuando el equipo lleva horasSinEquipo sin escribirle (p. ej. recordar el comprobante prometido). null = nunca, como siempre. No para promociones. Nunca escribe si alguien apagó la IA a mano, ni tras un traspaso por hostilidad.",
    properties: { horasSinEquipo: { type: "integer", minimum: 2, maximum: 23 } },
    required: ["horasSinEquipo"],
    additionalProperties: false,
  },
};

export const HERRAMIENTAS_AUTOMATIZACIONES: Herramienta[] = [
  {
    name: "get_automation_catalog",
    title: "Ver qué automatizaciones se pueden armar",
    description:
      "Los disparadores disponibles (con sus parámetros), las variables para plantillas, los límites de la plataforma y la política del negocio (horario y topes de mensajes por contacto). Léelo ANTES de crear una automatización. Las reglas fijas no se pueden apagar: nunca se le escribe a quien pidió no recibir mensajes, a quien se quejó, a una conversación que lleva una persona, ni a un lead ganado o perdido.",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    armar: () => ({ handler: h(catalog.GET), method: "GET", path: "/api/v1/automations/catalog" }),
  },
  {
    name: "list_automations",
    title: "Ver las automatizaciones",
    description:
      "Las automatizaciones del negocio: encendida o no, sus instrucciones, plantilla, cuántos seguimientos tiene programados y cuántos salieron o se descartaron en 7 días, y `readiness` (lo que le falta para funcionar bien: llave de IA, plantilla aprobada, texto de respaldo).",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    armar: () => ({ handler: h(automations.GET), method: "GET", path: "/api/v1/automations" }),
  },
  {
    name: "get_automation",
    title: "Ver una automatización",
    description: "Una automatización con sus números y su `readiness`.",
    scope: "read",
    inputSchema: { type: "object", properties: { automationId: id }, required: ["automationId"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    armar: (a) => ({ handler: h(automation.GET), method: "GET", path: "/api/v1/automations/{id}", params: { id: String(a.automationId) } }),
  },
  {
    name: "create_automation",
    title: "Crear una automatización",
    description:
      "Crea una automatización APAGADA (no le escribe a nadie todavía). Hoy el disparador disponible es `silencio`: cuando el cliente lleva unas horas callado y la última palabra fue del negocio, la IA lee la conversación y decide si vale la pena retomarla y qué día (de una lista que le da el sistema). Escribe las instrucciones con lo que el dueño te dijo, en sus palabras. Después corre preview_automation para enseñarle al dueño qué habría hecho sobre sus conversaciones reales, y dile que la encienda en Agente → Automatizaciones.",
    scope: "configure",
    inputSchema: {
      type: "object",
      properties: { ...CAMPOS, trigger: { type: "string", enum: ["silencio"], description: "Qué la despierta" } },
      required: ["name", "trigger", "objective", "instructions"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    armar: (a) => ({
      handler: h(automations.POST),
      method: "POST",
      path: "/api/v1/automations",
      body: {
        timing: "ia",
        ...solo(a, ["name", "trigger", "triggerParams", "objective", "instructions", "maxDaysAhead", "templateId", "templateVars", "fallbackText", "conTraspaso"]),
      },
    }),
  },
  {
    name: "update_automation",
    title: "Cambiar una automatización",
    description: "Cambia instrucciones, objetivo, plantilla, variables, texto de respaldo o parámetros. No la enciende ni la apaga. Solo manda los campos que cambian. Si está encendida responde 409 `esta_encendida`: con el sí del dueño apágala con pause_automation, haz el cambio, y que él la vuelva a encender.",
    scope: "configure",
    inputSchema: {
      type: "object",
      properties: { automationId: id, ...CAMPOS },
      required: ["automationId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    armar: (a) => ({
      handler: h(automation.PATCH),
      method: "PATCH",
      path: "/api/v1/automations/{id}",
      params: { id: String(a.automationId) },
      body: solo(a, ["name", "triggerParams", "objective", "instructions", "maxDaysAhead", "templateId", "templateVars", "fallbackText", "conTraspaso"]),
    }),
  },
  {
    name: "delete_automation",
    title: "Borrar una automatización",
    description: "Borra una automatización (con su historial de seguimientos). Pide confirmación al dueño. Si solo quiere que deje de funcionar, usa pause_automation.",
    scope: "configure",
    inputSchema: { type: "object", properties: { automationId: id }, required: ["automationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    armar: (a) => ({ handler: h(automation.DELETE), method: "DELETE", path: "/api/v1/automations/{id}", params: { id: String(a.automationId) } }),
  },
  {
    name: "update_followup_policy",
    title: "Cambiar el horario y los topes de seguimientos",
    description:
      "La política del negocio para TODAS las automatizaciones: en qué horario y qué días pueden salir mensajes (hora del negocio) y cuántos como máximo por contacto al día y en 7 días. También la zona horaria del negocio (la misma de la agenda y de Resultados): sin confirmarla, no se puede encender ninguna. Pregúntale al dueño en qué ciudad está; no la supongas.",
    scope: "configure",
    inputSchema: {
      type: "object",
      properties: {
        hoursStart: { type: "string", description: "HH:MM, p. ej. 09:00" },
        hoursEnd: { type: "string", description: "HH:MM, p. ej. 20:00" },
        days: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 }, description: "1 = lunes … 7 = domingo" },
        maxPerDay: { type: "integer", minimum: 1, maximum: 1 },
        maxPerWeek: { type: "integer", minimum: 1, maximum: 3 },
        timezone: { type: "string", description: "Zona IANA, p. ej. America/Bogota" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    armar: (a) => ({
      handler: h(policy.PUT),
      method: "PUT",
      path: "/api/v1/automations/policy",
      body: solo(a, ["hoursStart", "hoursEnd", "days", "maxPerDay", "maxPerWeek", "timezone"]),
    }),
  },
  {
    name: "preview_automation",
    title: "Probar una automatización sobre conversaciones reales",
    description:
      "Corre el juicio de la automatización sobre conversaciones recientes del negocio SIN programar ni enviar nada, y devuelve cuántas habría retomado, ejemplos (el cliente, la frase que la disparó, el día y el texto previsto) y por qué descartó las demás. Primero llámala sin confirmCost: dice cuántas conversaciones leería y cuántos tokens gastaría del proveedor de IA del negocio. Con el sí del dueño, repite con confirmCost: true.",
    scope: "configure",
    inputSchema: {
      type: "object",
      properties: {
        automationId: id,
        days: { type: "integer", minimum: 1, maximum: 30, description: "Conversaciones de los últimos N días (7 por defecto)" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Cuántas como máximo (30 por defecto)" },
        confirmCost: { type: "boolean", description: "true = correr el juicio de verdad (gasta saldo)" },
      },
      required: ["automationId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true },
    armar: (a) => ({
      handler: h(preview.POST),
      method: "POST",
      path: "/api/v1/automations/{id}/preview",
      params: { id: String(a.automationId) },
      body: solo(a, ["days", "limit", "confirmCost"]),
    }),
  },
  {
    name: "pause_automation",
    title: "Apagar una automatización",
    description:
      "Apaga la automatización: deja de juzgar conversaciones nuevas. Mientras esté apagada tampoco sale lo que ya estaba programado; con cancelScheduled: true se cancela de una vez.",
    scope: "configure",
    inputSchema: {
      type: "object",
      properties: { automationId: id, cancelScheduled: { type: "boolean", description: "Cancelar también lo ya programado" } },
      required: ["automationId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    armar: (a) => ({
      handler: h(pause.POST),
      method: "POST",
      path: "/api/v1/automations/{id}/pause",
      params: { id: String(a.automationId) },
      body: solo(a, ["cancelScheduled"]),
    }),
  },
  {
    name: "list_scheduled_followups",
    title: "Ver los seguimientos",
    description:
      "Los seguimientos del negocio: los programados (a quién, cuándo en hora del negocio, por qué y la frase del cliente que lo disparó), los que salieron, los cancelados y los que necesitan atención (con el motivo). Por defecto no trae los descartados por la IA; pide status=descartado para verlos.",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "Uno o varios separados por coma: programado, enviado, cancelado, atencion, fallido, incierto, descartado, omitido" },
        conversationId: { type: "string" },
        automationId: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    armar: (a) => ({
      handler: h(followups.GET),
      method: "GET",
      path: "/api/v1/followups",
      query: {
        status: typeof a.status === "string" ? a.status : undefined,
        conversationId: typeof a.conversationId === "string" ? a.conversationId : undefined,
        automationId: typeof a.automationId === "string" ? a.automationId : undefined,
        limit: typeof a.limit === "number" ? String(a.limit) : undefined,
      },
    }),
  },
  {
    name: "cancel_followup",
    title: "Cancelar un seguimiento",
    description: "Cancela un seguimiento programado (sf_…). Si ya salió, no se puede.",
    scope: "operate",
    inputSchema: {
      type: "object",
      properties: { followupId: { type: "string", description: "sf_…" } },
      required: ["followupId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    armar: (a) => ({ handler: h(cancel.POST), method: "POST", path: "/api/v1/followups/{id}/cancel", params: { id: String(a.followupId) } }),
  },
  {
    name: "set_contact_followup_opt_out",
    title: "No escribirle a un contacto",
    description:
      "Marca que a este contacto NO se le manden seguimientos automáticos, p. ej. porque pidió que no le escriban. Cancela lo que tenga programado. Quitar la marca lo hace una persona en la Bandeja. No afecta a las respuestas del agente cuando el cliente escribe.",
    scope: "operate",
    inputSchema: {
      type: "object",
      properties: { contactId: { type: "string", description: "ct_…" } },
      required: ["contactId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    armar: (a) => ({
      handler: h(optOut.PUT),
      method: "PUT",
      path: "/api/v1/contacts/{id}/followup-opt-out",
      params: { id: String(a.contactId) },
      body: { optOut: true },
    }),
  },
];
