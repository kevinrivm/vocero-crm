/**
 * 086 — Si esta instancia le avisa al equipo por WhatsApp.
 *
 * Mismo patrón que `AUTOMATIZACIONES`: el código viaja en main, la migración
 * se aplica siempre y la variable decide si EXISTE. Apagada, sus rutas dan
 * 404, Ajustes no la menciona y el barrido ni arranca.
 */
const ON_VALUES = new Set(["on", "1", "true", "si", "sí", "yes"]);

export function parseAvisosEquipoFlag(raw: string | undefined): boolean {
  return ON_VALUES.has((raw ?? "").trim().toLowerCase());
}

export function avisosEquipoEnabled(): boolean {
  return parseAvisosEquipoFlag(process.env.AVISOS_EQUIPO);
}

/** Envuelve una ruta: con la bandera apagada no existe (404), ni para pedir sesión. */
export function soloConAvisosEquipo<Args extends unknown[]>(
  ruta: (...args: Args) => Promise<Response>
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    if (!avisosEquipoEnabled()) return new Response(null, { status: 404 });
    return ruta(...args);
  };
}
