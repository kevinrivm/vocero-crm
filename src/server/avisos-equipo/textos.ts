import type { Locale } from "@/lib/i18n/locale";
import { normalizeRecipient } from "@/lib/meta/client";

/** 086 — Qué dice cada aviso y a qué número va. Puro: sin base ni red. */

export type TipoDeAviso = "traspaso" | "espera" | "cita_nueva" | "cita_movida";

/** La plantilla lleva tres huecos: motivo, cliente y enlace. */
export const VARIABLES_DEL_AVISO = 3;
export const MAX_NUMEROS = 5;
export const NOMBRE_PLANTILLA = "aviso_equipo";

/** Meta rechaza un cuerpo que empieza o termina en variable, o con poco texto fijo. */
export const PLANTILLA: Record<Locale, { language: string; body: string; examples: string[] }> = {
  es: {
    language: "es_MX",
    body: "Aviso de tu bandeja de WhatsApp: {{1}}.\n\nCliente: {{2}}\nAbre la conversación aquí: {{3}}\n\nResponde desde la bandeja; este número solo envía avisos.",
    examples: ["Pidió hablar con una persona", "Ana López", "https://crm.ejemplo.com/inbox?conversation=cv_123"],
  },
  "pt-BR": {
    language: "pt_BR",
    body: "Aviso da sua caixa de entrada do WhatsApp: {{1}}.\n\nCliente: {{2}}\nAbra a conversa aqui: {{3}}\n\nResponda pela caixa de entrada; este número só envia avisos.",
    examples: ["Pediu para falar com uma pessoa", "Ana Lopes", "https://crm.exemplo.com/inbox?conversation=cv_123"],
  },
};

const MOTIVOS: Record<Locale, Record<string, string>> = {
  es: {
    cliente: "Pidió hablar con una persona",
    modelo: "El agente necesita que lo atienda una persona",
    error: "El agente no pudo responder",
    sin_respuesta: "El agente no pudo responder",
    ventana: "Se cerró el plazo para responderle con texto libre",
    hostilidad: "Conversación delicada: el agente se retiró",
    otro: "Necesita a una persona",
    espera: "Lleva {min} minutos esperando respuesta",
    cita_nueva: "Agendó una cita para el {cuando}",
    cita_movida: "Movió su cita al {cuando}",
    prueba: "Mensaje de prueba",
    sin_nombre: "Sin nombre",
  },
  "pt-BR": {
    cliente: "Pediu para falar com uma pessoa",
    modelo: "O agente precisa que uma pessoa atenda",
    error: "O agente não conseguiu responder",
    sin_respuesta: "O agente não conseguiu responder",
    ventana: "O prazo para responder com texto livre terminou",
    hostilidad: "Conversa delicada: o agente se retirou",
    otro: "Precisa de uma pessoa",
    espera: "Está há {min} minutos esperando resposta",
    cita_nueva: "Agendou um horário para {cuando}",
    cita_movida: "Mudou o horário para {cuando}",
    prueba: "Mensagem de teste",
    sin_nombre: "Sem nome",
  },
};

export function motivo(locale: Locale, clave: string, valores: Record<string, string | number> = {}): string {
  const texto = MOTIVOS[locale][clave] ?? MOTIVOS[locale].otro!;
  return texto.replace(/\{(\w+)\}/g, (t, k: string) => (k in valores ? String(valores[k]) : t));
}

/** Meta rechaza (132018) un parámetro con saltos, tabuladores o 4+ espacios seguidos. */
export function limpiarParametro(texto: string, max = 160): string {
  const plano = texto.replace(/\s+/g, " ").trim();
  const letras = [...plano];
  return letras.length > max ? `${letras.slice(0, max - 1).join("").trimEnd()}…` : plano;
}

export function describirCliente(locale: Locale, nombre: string | null, extracto?: string | null): string {
  const quien = limpiarParametro(nombre ?? "", 60) || motivo(locale, "sin_nombre");
  const dijo = limpiarParametro(extracto ?? "", 90);
  return dijo ? `${quien}: «${dijo}»` : quien;
}

/**
 * Un número con código de país, o null. Diez dígitos se rechazan a propósito:
 * «55 1234 5678» de Ciudad de México sin el 52 es un número de Brasil.
 */
export function normalizarNumero(raw: string): string | null {
  const digitos = raw.replace(/[\s().+-]/g, "").replace(/^00/, "");
  if (!/^\d{11,15}$/.test(digitos)) return null;
  return normalizeRecipient(digitos);
}

export const enmascarar = (numero: string) => `••• ${numero.slice(-4)}`;
