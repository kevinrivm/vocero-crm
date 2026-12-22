# E2E — Qué puede cambiar un miembro del equipo

Automatizado en `scripts/e2e-permisos-miembro.mjs`
(`pnpm test:e2e:permisos`). La lista completa de rutas que escriben, y de quién
es cada una, vive en `tests/unit/permisos-miembro.test.ts`: una ruta nueva sin
decidir rompe la suite.

## Preparación

- App viva con la configuración estándar de `scripts/lib/cerebro-falso.mjs`
  (mocks y `AGENDA=on`) y `DATABASE_URL` en el entorno del guion.
- Base limpia: la demostración solo se carga sobre una base vacía.
- Entran tres personas: la dueña y dos miembros. A uno la dueña lo nombra
  administrador en Ajustes → Equipo.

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

## Nombrar y quitar administradores (solo el propietario)

4. La dueña abre Ajustes → Equipo y pulsa «Hacer administrador».
   ✅ La fila dice «Administrador» y esa persona ya configura sin volver a
   iniciar sesión. El administrador y el miembro ven los roles, sin botones ni
   el formulario de alta. Igual en portugués.
5. Un administrador o un miembro intenta cambiar un rol → 403. La dueña intenta
   dar el rol de propietario (422), cambiar el suyo (409) o el de alguien de
   otra organización (404).
   ✅ Nadie cambia de rol. Las rutas de Better Auth
   (`/api/auth/organization/*`) responden 404 para todos.
6. Desde el celular, la dueña pulsa «Quitar administrador».
   ✅ Con la misma sesión, esa persona recibe 403 en todo lo que configuraba.
   Su llave de API y su MCP dejan de configurar y siguen leyendo.
