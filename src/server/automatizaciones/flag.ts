/**
 * 085 — Si esta instancia tiene Automatizaciones (seguimientos que la IA
 * programa leyendo la conversación).
 *
 * Mismo patrón que los módulos opcionales (ADR-001, `AGENDA`, `API_V1`): el
 * código viaja en main, la migración se aplica siempre y una variable de
 * despliegue decide si EXISTE. Apagada, sus rutas dan 404, la pantalla no la
 * menciona, el MCP no enseña sus herramientas y el motor ni arranca.
 *
 * Se lee de `process.env` directo, como `agendaEnabled()`: preguntar si una
 * superficie existe no puede depender de que TODO el entorno valide.
 */
const ON_VALUES = new Set(["on", "1", "true", "si", "sí", "yes"]);

export function parseAutomatizacionesFlag(raw: string | undefined): boolean {
  return ON_VALUES.has((raw ?? "").trim().toLowerCase());
}

export function automatizacionesEnabled(): boolean {
  return parseAutomatizacionesFlag(process.env.AUTOMATIZACIONES);
}

/** Envuelve una ruta: con la bandera apagada no existe (404), ni para pedir sesión. */
export function soloConAutomatizaciones<Args extends unknown[]>(
  ruta: (...args: Args) => Promise<Response>
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    if (!automatizacionesEnabled()) return new Response(null, { status: 404 });
    return ruta(...args);
  };
}
