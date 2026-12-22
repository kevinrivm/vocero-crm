import { afterEach, describe, expect, it } from "vitest";
import { extractJson } from "@/lib/ai";
import { ptBR } from "@/lib/i18n/messages";
import {
  POLITICA_DEFECTO,
  crearAutomatizacion,
  mezclarPolitica,
  paramsSilencio,
} from "@/server/automatizaciones/catalogo";
import {
  aplicarHorario,
  dentroDeHorario,
  diasPermitidos,
  etiquetaDia,
  etiquetaLocal,
  horaDeFranja,
} from "@/server/automatizaciones/calendario";
import { automatizacionesEnabled, parseAutomatizacionesFlag, soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import { MOTIVOS_LEGIBLES, dentroDeTopes, motivoLegible, motivoParaNoActuar, type EstadoParaReglas } from "@/server/automatizaciones/reglas";
import { resolverVariables, textoDeRespaldo } from "@/server/automatizaciones/variables";
import { armarPromptJuicio, validarJuicio } from "@/server/automatizaciones/juicio";
import { conocimientoComoTexto, limpiarTexto } from "@/server/automatizaciones/redaccion";

/** 085 — La lógica pura de los seguimientos automáticos. */

const CDMX = "America/Mexico_City";
// Martes 8-dic-2026, 13:00 en CDMX (UTC-6).
const MARTES = new Date("2026-12-08T19:00:00.000Z");

describe("catálogo", () => {
  it("silencio: 3 h por defecto y rango 1–23 (la ventana es de 24)", () => {
    expect(paramsSilencio.parse({}).horas).toBe(3);
    expect(paramsSilencio.safeParse({ horas: 0 }).success).toBe(false);
    expect(paramsSilencio.safeParse({ horas: 24 }).success).toBe(false);
    expect(paramsSilencio.safeParse({ horas: 3, otra: 1 }).success).toBe(false);
  });

  it("texto_fijo pide value; nace con lo de por defecto", () => {
    const ok = crearAutomatizacion.parse({ name: "Promesas", trigger: "silencio" });
    expect(ok.timing).toBe("ia");
    expect(ok.maxDaysAhead).toBe(14);
    expect(
      crearAutomatizacion.safeParse({ name: "x", trigger: "silencio", templateVars: [{ var: "texto_fijo" }] }).success
    ).toBe(false);
  });

  it("la política se valida en conjunto", () => {
    expect(mezclarPolitica(POLITICA_DEFECTO, { hoursStart: "20:00", hoursEnd: "09:00" }).ok).toBe(false);
    expect(mezclarPolitica(POLITICA_DEFECTO, { maxPerDay: 1, maxPerWeek: 3 }).ok).toBe(true);
    const r = mezclarPolitica(POLITICA_DEFECTO, { days: [5, 1, 1] });
    expect(r.ok && r.politica.dias).toEqual([1, 5]);
  });
});

describe("calendario", () => {
  it("etiquetas en español", () => {
    expect(etiquetaDia("2026-12-11")).toBe("vie 11-dic");
    expect(etiquetaLocal(new Date("2026-12-11T17:00:00.000Z"), CDMX)).toBe("vie 11-dic, 11:00");
  });

  it("días permitidos: desde hoy, sin domingos, hasta el tope", () => {
    const dias = diasPermitidos(MARTES, CDMX, POLITICA_DEFECTO, 6).map((d) => d.dia);
    expect(dias).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-14"]);
  });

  it("hoy ya no cuenta si el horario está por cerrar", () => {
    const tarde = new Date("2026-12-09T01:45:00.000Z"); // martes 19:45 CDMX
    expect(diasPermitidos(tarde, CDMX, POLITICA_DEFECTO, 2)[0]!.dia).toBe("2026-12-09");
  });

  it("cambio de mes y de año", () => {
    const fin = new Date("2026-12-31T16:00:00.000Z");
    expect(diasPermitidos(fin, CDMX, POLITICA_DEFECTO, 2).map((d) => d.dia)).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("franja: el viernes a media mañana, en la zona de cada negocio", () => {
    expect(horaDeFranja("2026-12-11", "manana", CDMX, POLITICA_DEFECTO, MARTES).toISOString()).toBe("2026-12-11T16:30:00.000Z");
    expect(horaDeFranja("2026-12-11", "manana", "America/Bogota", POLITICA_DEFECTO, MARTES).toISOString()).toBe("2026-12-11T15:30:00.000Z");
    expect(horaDeFranja("2026-12-11", "tarde", "Europe/Madrid", POLITICA_DEFECTO, MARTES).toISOString()).toBe("2026-12-11T16:00:00.000Z");
  });

  it("franja de hoy que ya pasó: dentro de 10 minutos", () => {
    expect(horaDeFranja("2026-12-08", "manana", CDMX, POLITICA_DEFECTO, MARTES).toISOString()).toBe("2026-12-08T19:10:00.000Z");
  });

  it("fuera de horario o en domingo, al inicio del siguiente día hábil", () => {
    const sabadoNoche = new Date("2026-12-13T03:00:00.000Z"); // sáb 21:00
    expect(aplicarHorario(sabadoNoche, CDMX, POLITICA_DEFECTO).toISOString()).toBe("2026-12-14T15:00:00.000Z");
    const madrugada = new Date("2026-12-10T09:00:00.000Z"); // jue 3:00
    expect(aplicarHorario(madrugada, CDMX, POLITICA_DEFECTO).toISOString()).toBe("2026-12-10T15:00:00.000Z");
    expect(aplicarHorario(MARTES, CDMX, POLITICA_DEFECTO)).toBe(MARTES);
  });
});

describe("reglas fijas", () => {
  const base: EstadoParaReglas = {
    isTest: false,
    channel: "whatsapp",
    handoffAt: null,
    aiEnabled: true,
    aiPausedUntil: null,
    aiPausedByHandAt: null,
    handoffReason: null,
    lastTeamOutAt: null,
    contactoPausado: false,
    conTraspasoHoras: null,
    stageKind: "open",
    optOut: false,
    archivado: false,
    mensajes: 10,
    tieneActivo: false,
  };
  it("cada motivo", () => {
    expect(motivoParaNoActuar(base, "juzgar")).toBeNull();
    expect(motivoParaNoActuar({ ...base, isTest: true }, "juzgar")).toBe("prueba");
    expect(motivoParaNoActuar({ ...base, optOut: true }, "enviar")).toBe("opt_out");
    expect(motivoParaNoActuar({ ...base, archivado: true }, "enviar")).toBe("contacto_archivado");
    expect(motivoParaNoActuar({ ...base, aiEnabled: false, handoffAt: new Date() }, "enviar")).toBe("en_manos_de_persona");
    expect(motivoParaNoActuar({ ...base, stageKind: "won" }, "enviar")).toBe("lead_cerrado");
    expect(motivoParaNoActuar({ ...base, mensajes: 3 }, "juzgar")).toBe("pocos_mensajes");
    expect(motivoParaNoActuar({ ...base, mensajes: 3 }, "enviar")).toBeNull();
    expect(motivoParaNoActuar({ ...base, tieneActivo: true }, "juzgar")).toBe("ya_hay_uno");
    expect(motivoParaNoActuar({ ...base, tieneActivo: true }, "enviar")).toBeNull();
  });

  describe("pausa a mano y conversaciones del equipo", () => {
    const AHORA = new Date("2026-12-15T18:00:00.000Z");
    const hace = (h: number) => new Date(AHORA.getTime() - h * 3_600_000);
    const traspasada = { ...base, aiEnabled: false, handoffAt: hace(10), handoffReason: "manual_reply" };

    it("la pausa a mano corta a TODAS las automatizaciones, con o sin traspaso", () => {
      expect(motivoParaNoActuar({ ...base, contactoPausado: true }, "enviar", AHORA)).toBe("pausa_manual");
      // Indefinida, puesta antes de la 085 (sin la marca): IA apagada sin traspaso.
      expect(motivoParaNoActuar({ ...base, aiEnabled: false }, "enviar", AHORA)).toBe("pausa_manual");
      // Con fecha vigente.
      expect(motivoParaNoActuar({ ...base, aiEnabled: false, aiPausedUntil: new Date(AHORA.getTime() + 60_000) }, "enviar", AHORA)).toBe("pausa_manual");
      // Indefinida ENCIMA de un traspaso: solo la marca la distingue (T2.1).
      expect(
        motivoParaNoActuar({ ...traspasada, aiPausedByHandAt: hace(9), conTraspasoHoras: 6 }, "enviar", AHORA)
      ).toBe("pausa_manual");
    });

    it("una pausa con fecha vencida ya no corta", () => {
      expect(motivoParaNoActuar({ ...base, aiEnabled: false, aiPausedUntil: hace(1) }, "enviar", AHORA)).toBeNull();
    });

    it("traspasada sin conTraspaso: nunca", () => {
      expect(motivoParaNoActuar(traspasada, "enviar", AHORA)).toBe("en_manos_de_persona");
    });

    it("con conTraspaso: se puede si el equipo lleva esas horas sin escribir; el borde exacto vale", () => {
      expect(motivoParaNoActuar({ ...traspasada, conTraspasoHoras: 6 }, "enviar", AHORA)).toBeNull();
      expect(motivoParaNoActuar({ ...traspasada, handoffAt: hace(6), conTraspasoHoras: 6 }, "enviar", AHORA)).toBeNull();
      expect(
        motivoParaNoActuar({ ...traspasada, handoffAt: new Date(hace(6).getTime() + 1), conTraspasoHoras: 6 }, "enviar", AHORA)
      ).toBe("equipo_reciente");
    });

    it("cuenta lo más reciente: el traspaso o la última salida del equipo", () => {
      expect(motivoParaNoActuar({ ...traspasada, lastTeamOutAt: hace(3), conTraspasoHoras: 6 }, "enviar", AHORA)).toBe("equipo_reciente");
      expect(motivoParaNoActuar({ ...traspasada, lastTeamOutAt: hace(8), conTraspasoHoras: 6 }, "enviar", AHORA)).toBeNull();
    });

    it("hostilidad: nunca, ni con conTraspaso", () => {
      expect(motivoParaNoActuar({ ...traspasada, handoffReason: "hostilidad", conTraspasoHoras: 2 }, "enviar", AHORA)).toBe("en_manos_de_persona");
    });

    it("las demás reglas siguen mandando en una conversación del equipo", () => {
      expect(motivoParaNoActuar({ ...traspasada, conTraspasoHoras: 6, optOut: true }, "enviar", AHORA)).toBe("opt_out");
      expect(motivoParaNoActuar({ ...traspasada, conTraspasoHoras: 6, stageKind: "won" }, "enviar", AHORA)).toBe("lead_cerrado");
      expect(motivoParaNoActuar({ ...traspasada, conTraspasoHoras: 6, isTest: true }, "enviar", AHORA)).toBe("prueba");
    });
  });

  it("topes: 1 por día y 2 en 7 días", () => {
    expect(dentroDeTopes([], MARTES, CDMX, POLITICA_DEFECTO)).toBe(true);
    expect(dentroDeTopes([new Date("2026-12-08T15:00:00.000Z")], MARTES, CDMX, POLITICA_DEFECTO)).toBe(false);
    const dos = [new Date("2026-12-03T15:00:00.000Z"), new Date("2026-12-06T15:00:00.000Z")];
    expect(dentroDeTopes(dos, MARTES, CDMX, POLITICA_DEFECTO)).toBe(false);
    expect(dentroDeTopes([new Date("2026-11-20T15:00:00.000Z")], MARTES, CDMX, POLITICA_DEFECTO)).toBe(true);
  });
});

describe("variables", () => {
  const datos = { contacto: "Juan Pérez", negocio: "Ferretería", producto: null, montoCentavos: 450000, moneda: "mxn" };
  it("con respaldo y monto", () => {
    expect(
      resolverVariables([{ var: "nombre" }, { var: "producto", fallback: "tu consola" }, { var: "monto" }], datos)
    ).toEqual({ ok: true, valores: ["Juan", "tu consola", "$4,500 MXN"] });
  });
  it("un hueco sin respaldo no se manda", () => {
    expect(resolverVariables([{ var: "producto" }], datos)).toEqual({ ok: false, faltante: "producto" });
    expect(resolverVariables([{ var: "nombre" }], { ...datos, contacto: "Contacto de WhatsApp" })).toEqual({ ok: false, faltante: "nombre" });
  });
});

describe("juicio", () => {
  const dias = diasPermitidos(MARTES, CDMX, POLITICA_DEFECTO, 14);
  const delCliente = ["Ya me gustó el diseño", "Te pago el viernes, sin falta 🙏"];
  const bueno = {
    accion: "programar",
    dia: "2026-12-11",
    franja: "manana",
    motivo: "dijo que pagaba el viernes",
    senal: "te pago el viernes",
    tipo: "promesa_pago",
    producto: "caja de martillos",
  };

  it("un juicio bueno pasa", () => {
    const j = validarJuicio(bueno, dias, delCliente);
    expect(j.accion).toBe("programar");
    expect(j.accion === "programar" && j.tipo).toBe("promesa_pago");
  });
  it("día fuera de la lista: nada", () => {
    expect(validarJuicio({ ...bueno, dia: "2026-12-13" }, dias, delCliente)).toMatchObject({ accion: "nada", motivo: "juicio_invalido:dia" });
  });
  it("frase que el cliente no dijo: nada", () => {
    expect(validarJuicio({ ...bueno, senal: "te pago mañana" }, dias, delCliente)).toMatchObject({ accion: "nada", motivo: "juicio_invalido:senal" });
  });
  it("la frase se reconoce aunque cambien acentos y mayúsculas", () => {
    expect(validarJuicio({ ...bueno, senal: "TE PAGO EL VIÉRNES" }, dias, delCliente).accion).toBe("programar");
  });
  it("no contactar y queja mandan sobre programar", () => {
    expect(validarJuicio({ ...bueno, no_contactar: true }, dias, delCliente)).toEqual({ accion: "nada", motivo: "no_contactar", noContactar: true });
    expect(validarJuicio({ ...bueno, queja: true }, dias, delCliente)).toMatchObject({ accion: "nada", motivo: "queja" });
  });
  it("forma rota", () => {
    expect(validarJuicio({ accion: "tal vez" }, dias, delCliente)).toMatchObject({ motivo: "juicio_invalido:forma" });
    expect(extractJson("```json\n{\"accion\":\"nada\"}\n```")).toEqual({ accion: "nada" });
    expect(extractJson("claro: {\"accion\":\"nada\"} listo")).toEqual({ accion: "nada" });
    expect(extractJson("no sé") ?? null).toBeNull();
  });
  it("el prompt trae la lista de días y la conversación", () => {
    const p = armarPromptJuicio({
      negocio: "Ferretería",
      agente: "Nea",
      objetivo: "cerrar la venta",
      instrucciones: null,
      ahoraLocal: "mar 8-dic, 13:00",
      dias: dias.slice(0, 2),
      mensajes: [{ autor: "cliente", texto: "te pago el viernes", cuando: "mar 8-dic, 12:00" }],
    });
    expect(p.user).toContain("- 2026-12-08 (martes 8 de dic, hoy)");
    expect(p.user).toContain("cliente: te pago el viernes");
  });
});

describe("redacción", () => {
  it("limpia Markdown y comillas; rechaza vacío o largo", () => {
    expect(limpiarTexto("«Hola **Juan**, ¿te paso los datos?»")).toBe("Hola Juan, ¿te paso los datos?");
    expect(limpiarTexto("## Hola\n[pago](https://x.mx/p)")).toBe("Hola\npago https://x.mx/p");
    expect(limpiarTexto("   ")).toBeNull();
    expect(limpiarTexto("a".repeat(601))).toBeNull();
    expect(limpiarTexto("Lo siento, no puedo ayudar")).toBeNull();
  });
  it("el conocimiento se recorta", () => {
    const t = conocimientoComoTexto([{ kind: "block", content: "x".repeat(30_000), question: null, answer: null }]);
    expect(t.length).toBeLessThan(24_100);
    expect(conocimientoComoTexto([{ kind: "qa", question: "¿Precio?", answer: "4500", content: null }])).toBe("P: ¿Precio?\nR: 4500");
  });
});

describe("quién escribió, para el juicio", () => {
  it("una persona es «equipo»; el asistente y lo automático son «negocio»", async () => {
    const { autorDelMensaje } = await import("@/server/automatizaciones/contexto");
    expect(autorDelMensaje({ direction: "in", origin: "operator", automatico: false })).toBe("cliente");
    expect(autorDelMensaje({ direction: "out", origin: "operator", automatico: false })).toBe("equipo");
    expect(autorDelMensaje({ direction: "out", origin: "manual", automatico: false })).toBe("equipo");
    expect(autorDelMensaje({ direction: "out", origin: "ai", automatico: false })).toBe("negocio");
    expect(autorDelMensaje({ direction: "out", origin: "template", automatico: false })).toBe("negocio");
    expect(autorDelMensaje({ direction: "out", origin: "operator", automatico: true })).toBe("negocio");
  });

  it("el prompt explica los tres autores y, traspasada, la regla del equipo", async () => {
    const { armarPromptJuicio } = await import("@/server/automatizaciones/juicio");
    const e = { negocio: "Ferretería", agente: "Nea", objetivo: null, instrucciones: null, ahoraLocal: "mar 15", dias: [], mensajes: [] };
    expect(armarPromptJuicio(e).user).toContain("«equipo» una persona");
    expect(armarPromptJuicio(e).user).not.toContain("la lleva una persona del equipo");
    expect(armarPromptJuicio({ ...e, traspasada: true }).user).toContain("la lleva una persona del equipo");
  });

  it("conTraspaso: 2 a 23 horas, entero, o null", async () => {
    const { crearAutomatizacion, editarAutomatizacion } = await import("@/server/automatizaciones/catalogo");
    const base = { name: "x", trigger: "silencio" as const };
    expect(crearAutomatizacion.safeParse({ ...base, conTraspaso: { horasSinEquipo: 6 } }).success).toBe(true);
    expect(crearAutomatizacion.safeParse({ ...base, conTraspaso: null }).success).toBe(true);
    expect(crearAutomatizacion.safeParse({ ...base, conTraspaso: { horasSinEquipo: 1 } }).success).toBe(false);
    expect(crearAutomatizacion.safeParse({ ...base, conTraspaso: { horasSinEquipo: 24 } }).success).toBe(false);
    expect(editarAutomatizacion.safeParse({ conTraspaso: { horasSinEquipo: 2.5 } }).success).toBe(false);
  });
});

describe("la bandera AUTOMATIZACIONES", () => {
  const antes = process.env.AUTOMATIZACIONES;
  afterEach(() => {
    if (antes === undefined) delete process.env.AUTOMATIZACIONES;
    else process.env.AUTOMATIZACIONES = antes;
  });

  it("apagada por defecto; un typo no la enciende", () => {
    expect(parseAutomatizacionesFlag(undefined)).toBe(false);
    expect(parseAutomatizacionesFlag("")).toBe(false);
    expect(parseAutomatizacionesFlag("onn")).toBe(false);
    expect(parseAutomatizacionesFlag("off")).toBe(false);
    expect(parseAutomatizacionesFlag(" ON ")).toBe(true);
  });

  it("apagada, la ruta responde 404 sin correr nada", async () => {
    let corrio = 0;
    const ruta = soloConAutomatizaciones(async () => {
      corrio++;
      return Response.json({ ok: true });
    });
    delete process.env.AUTOMATIZACIONES;
    expect(automatizacionesEnabled()).toBe(false);
    expect((await ruta()).status).toBe(404);
    expect(corrio).toBe(0);
    process.env.AUTOMATIZACIONES = "on";
    expect((await ruta()).status).toBe(200);
    expect(corrio).toBe(1);
  });
});

describe("a la hora de enviar", () => {
  it("dentroDeHorario: ni de noche ni en domingo; el cierre ya no cuenta", () => {
    expect(dentroDeHorario(MARTES, CDMX, POLITICA_DEFECTO)).toBe(true);
    expect(dentroDeHorario(new Date("2026-12-09T05:00:00.000Z"), CDMX, POLITICA_DEFECTO)).toBe(false); // mar 23:00
    expect(dentroDeHorario(new Date("2026-12-13T18:00:00.000Z"), CDMX, POLITICA_DEFECTO)).toBe(false); // dom 12:00
  });

  it("el texto de respaldo lleva el primer nombre, o queda limpio sin él", () => {
    expect(textoDeRespaldo("Hola {nombre}, ¿pudiste revisarlo?", "Juan Pérez")).toBe("Hola Juan, ¿pudiste revisarlo?");
    expect(textoDeRespaldo("Hola {nombre}, ¿pudiste revisarlo?", null)).toBe("Hola, ¿pudiste revisarlo?");
    expect(textoDeRespaldo("{nombre}, ¿pudiste revisarlo?", "Contacto de WhatsApp")).toBe("¿pudiste revisarlo?");
  });
});

describe("lo que se le dice a una persona", () => {
  it("los motivos con código salen en palabras; el que escribió la IA, tal cual", () => {
    expect(motivoLegible("variable_faltante:nombre")).toBe("falta un dato de la plantilla y no tiene respaldo");
    expect(motivoLegible("error:proveedor_500")).toBe("la IA no pudo leer la conversación");
    expect(motivoLegible("caducado")).toBe(MOTIVOS_LEGIBLES.caducado);
    expect(motivoLegible("dijo que ya compró en otro lado")).toBe("dijo que ya compró en otro lado");
    expect(motivoLegible(null)).toBeNull();
  });

  it("todo motivo tiene su traducción", () => {
    for (const m of [...Object.values(MOTIVOS_LEGIBLES), motivoLegible("variable_faltante:x")!, motivoLegible("error:x")!]) {
      expect(Object.prototype.hasOwnProperty.call(ptBR, m), m).toBe(true);
    }
  });
});
