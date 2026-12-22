# E2E — Qué puede cambiar un miembro del equipo

Automatizado en `scripts/e2e-permisos-miembro.mjs`
(`pnpm test:e2e:permisos`). La lista completa de rutas que escriben, y de quién
es cada una, vive en `tests/unit/permisos-miembro.test.ts`: una ruta nueva sin
decidir rompe la suite.

## Preparación

- App viva con la configuración estándar de `scripts/lib/cerebro-falso.mjs`
  (mocks y `AGENDA=on`) y `DATABASE_URL` en el entorno del guion.
- Base limpia: la demostración solo se carga sobre una base vacía.
- Entran tres personas: la dueña, un `admin` y un `member`. El rol `admin` se
  pone en la base, porque Ajustes → Equipo solo da de alta miembros.

## Solo quien configura (propietario o administrador)

1. Comportamiento y encendido del agente, conocimiento, sugerencias del
   Laboratorio, etapas, horario de la agenda, crear plantillas, importar
   contactos, correr el Laboratorio y cargar los datos de demostración.
   ✅ El miembro recibe 403 `forbidden` en cada una y la base queda igual.
   ✅ La dueña y el `admin` sí pueden.
2. En pantalla, el miembro no ve los botones de esas acciones; los campos del
   agente y de la agenda salen apagados, con el aviso de quién los cambia.
   ✅ Igual en español y en portugués. El `admin` ve todo.

## Todo el equipo

3. El miembro lee las mismas pantallas, sincroniza plantillas, da de alta un
   contacto y mueve un trato.
