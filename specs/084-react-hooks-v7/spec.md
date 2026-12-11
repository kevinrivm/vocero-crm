# 084 — Reglas de React Hooks v7 (React Compiler) en verde

**Status**: Fases 1 (PR A) y 2 (PR B, rama `refactor/084-set-state-in-effect`)
hechas: las cuatro reglas de React Hooks v7 en `error`, sin bloque `shortcut:`
y con dos excepciones razonadas. El piloto del compilador (Fase 3), pendiente.
Sin migración.

## Problema

La subida a Next 16 (commit `chore: Next.js 15.5.28 → 16.5.1`) trae
`eslint-config-next` 16, que activa `eslint-plugin-react-hooks` v7. La v7 suma
las reglas del React Compiler, y en este repo marcan 60 sitios existentes:

| Regla | Sitios | Qué marca |
|---|---|---|
| `react-hooks/set-state-in-effect` | 45 en 33 archivos | `setState` síncrono dentro de un efecto: un render extra en cascada |
| `react-hooks/refs` | 11 en 7 archivos | leer o escribir `ref.current` durante el render |
| `react-hooks/purity` | 3 en 2 archivos | `Date.now()` durante el render |
| `react-hooks/immutability` | 1 | modificar un valor que React trata como inmutable |

Para que la subida no cambiara comportamiento, las cuatro quedaron en `warn`
en `eslint.config.mjs`, con un comentario `shortcut:`. Es una excepción
temporal: este spec es cómo se cierra.

## Por qué importa (aun sin el compilador)

- **refs / immutability**: React 19 puede renderizar y descartar el render
  (transiciones, Suspense, StrictMode). Una ref escrita en el render puede
  quedar con el valor de un render que nunca se pintó; los oyentes del SSE,
  los atajos del teclado y las respuestas asíncronas de la bandeja la leen.
- **purity**: `Date.now()` en el render da otra salida en cada render y puede
  no coincidir entre servidor y cliente (hidratación).
- **set-state-in-effect**: casi siempre es un render de más, no un bug. Baja
  prioridad, pero es el grueso.

## Decisiones

- **No se enciende el React Compiler** para cerrar esto. Es un plugin de
  Babel (builds más lentos aun con Turbopack), salta los componentes que
  rompen las reglas, y la guía de Next 16 pide no encenderlo solo para
  completar una subida. Se evalúa al final (Fase 3), con números.
- **«Última versión» de un callback** que se llama desde un oyente puesto en un
  efecto → `useEffectEvent` (estable desde React 19.2; aquí 19.3.1).
- **«Última versión» de un valor** que se lee desde código asíncrono (fetch,
  temporizadores) → la ref se actualiza en `useLayoutEffect`, no en el render.
  Corre antes que cualquier efecto pasivo y que cualquier evento del
  navegador, así que lo que lee la ref no cambia en la práctica.
- **Una ref que solo sirve para leer el estado actual desde un callback** →
  se quita y el callback depende del estado (`useCallback` con sus deps).
- **La hora en el render** → se toma cuando llegan los datos (en el callback
  del fetch) o del estado que ya existe; nunca `Date.now()` en el render.
- Al cerrar cada fase, sus reglas vuelven a `error`. Al cerrar la Fase 2 se
  borra el bloque `shortcut:` de `eslint.config.mjs`.

## Fase 1 — PR A: refs, purity e immutability (15 sitios)

| Sitio | Qué hay | Arreglo |
|---|---|---|
| `src/components/use-events.ts:71` | `handlersRef.current = handlers` en el render; los oyentes del SSE lo leen | `useEffectEvent` que despacha al handler del evento |
| `src/components/esperando/estado.ts:44` | `ref.current = alCambiar` (`useCambiosDeAjuste`) | `useEffectEvent` |
| `src/components/esperando/aviso-esperando.tsx:69` | `sonidoRef.current = ajuste.sonido`, leído en el efecto del aviso | `useEffectEvent` que suena si el ajuste lo pide |
| `src/components/inbox/conversation-list.tsx:170,172,249` | `selectedRef`, `onSelectRef`, `visibleRef` escritas en el render para el oyente de Alt+J/K | el oyente del teclado lee lo actual con `useEffectEvent`; salen las tres refs |
| `src/components/inbox/inbox-client.tsx:103` | `selectedIdRef.current = selectedId`; ~15 callbacks asíncronos preguntan «¿sigue abierta esta conversación?» | se actualiza en `useLayoutEffect` |
| `src/components/inbox/inbox-client.tsx:130` | `unaALaVez(refetchConversations)` en `useMemo`: la función toca `lastFetchRef` | según lo que quede tras lo anterior; si el linter lo sigue marcando, se arma el envoltorio fuera del render |
| `src/components/settings/embedded-signup.tsx:101` | `hecho.current = onConnected` | se actualiza en `useLayoutEffect` (se llama desde un callback asíncrono, no desde un efecto) |
| `src/components/bookings/bookings-client.tsx:133,173` | `rangeRef` para que `reload` lea el rango visible; el `coalesce` del SSE la arrastra | sale la ref: `reload` depende de `rangeKey`. Al cambiar de rango se cancela la recarga pendiente del rango viejo; la navegación ya carga el nuevo |
| `src/components/bookings/bookings-client.tsx:389` | `tzOffsetLabel(…, new Date(now ?? Date.now()))` | sin `now` todavía, el desfase del día visible (`anchor`) |
| `src/components/bookings/bookings-client.tsx:425` | `nowMs={now ?? Date.now()}` en el cajón | `now ?? 0`: el efecto de montaje pone `now` antes de que el cajón importe |
| `src/components/agent/brain-status-card.tsx:39` | `now = Date.now()` por defecto | `agent-client` guarda la hora al recibir el estado y la pasa; `now` pasa a obligatorio |
| `src/components/inbox/audio-player.tsx:223` | `sonando = audio`: variable de módulo escrita desde el componente | se encapsula en funciones del módulo (`tomarTurno`) para que el componente no la reasigne |

### Lo que salió distinto del plan

- `inbox-client.tsx:130`: `lastFetchRef` se escribía y nadie la leía. Se borró.
- `bookings-client.tsx:173`: el `coalesce` del SSE se armaba en un `useMemo`
  con una función que usa una ref. Ahora se arma en un efecto y se guarda en
  una ref; los handlers del SSE la llaman.
- `audio-player.tsx`: también `audio.playbackRate = velocidad` pasó a
  `tomarTurno`, porque el elemento sale de un `useCallback` y el linter lo
  trata como inmutable.

### Verificación

Gate verde (typecheck, lint con 0 errores, build, 1761 unitarias). Arneses,
cada uno con BD y servidor limpios, iguales que en la rama de Next 16:
`e2e-selftest` 280/280, `e2e-atajos` 25/25, `e2e-avisos-y-conexion` 24/24,
`e2e-notas-de-voz` 41/41, `e2e-esperando` 43/43 (con `API_V1=on`),
`e2e-embedded-signup` 88/88, `e2e-calendario` 54/54.

`e2e-atajos` falla a veces en «la búsqueda deja las tres», también en la rama
de Next 16, y por eso no lo causa esta fase: si la búsqueda de mensajes
contesta dentro de los 400 ms que espera el guion, su sección «Mensajes
encontrados» suma tres renglones más a `ul > li button`.

Hecho cuando: las tres reglas en `error` sin hallazgos, gate verde
(`pnpm typecheck && pnpm lint && pnpm build && pnpm test`) y el arnés
`pnpm test:e2e` en verde, con atención a la bandeja (SSE, atajos, fila de
envíos), la agenda y la conexión con Meta.

## Fase 2 — PR B: `set-state-in-effect` (45 sitios)

Dos familias (clasificación por patrón; se confirma sitio por sitio):

- **~19 «cargar al montar»** (`useEffect(() => { void refetch() }, [refetch])`).
  Arreglo: un hook compartido de carga (p. ej. `useCarga(url)`) que pone el
  estado en el callback del fetch, no en el cuerpo del efecto. Un solo sitio
  que probar en vez de 19.
- **~26 «sincronizar o reiniciar estado»** (`if (defaultOpen) setOpen(true)`,
  reiniciar un formulario al cambiar de id). Arreglo según el caso: derivar el
  valor en el render, reiniciar con `key`, o mover el `setState` al handler
  que provoca el cambio.

Hecho cuando: la regla en `error`, sin bloque `shortcut:`, gate y arnés en
verde.

### Sitios

| Sitio | Código |
|---|---|
| `src/components/activar-avisos.tsx:15` | `useEffect(() => setPermiso(permisoAvisos()), []);` |
| `src/components/agent/agent-client.tsx:83` | `void refetch();` |
| `src/components/agent/agent-client.tsx:301` | `useEffect(() => setForm(profile), [profile]);` |
| `src/components/app-nav.tsx:141` | `if (!bandejaMontada()) void pedirLista();` |
| `src/components/app-nav.tsx:144` | `useEffect(() => setSonido(sonidoActivado()), []);` |
| `src/components/app-shell.tsx:74` | `setNavOpen(false);` |
| `src/components/atajos-globales.tsx:89` | `setConversaciones(vigente);` |
| `src/components/atajos-globales.tsx:115` | `useEffect(() => setActivo(0), [q]);` |
| `src/components/banda-sin-conexion.tsx:32` | `setAhora(Date.now());` |
| `src/components/bookings/booking-drawer.tsx:54` | `setError(null);` |
| `src/components/bookings/bookings-client.tsx:109` | `setShowCancelled(readPref(CANCELLED_KEY) === "1");` |
| `src/components/bookings/bookings-client.tsx:166` | `if (rangeKey) void load(rangeKey);` |
| `src/components/esperando/aviso-esperando.tsx:106` | `if (aviso && vigentes && vigentes.length === 0) setAviso(nul` |
| `src/components/inbox/audio-player.tsx:120` | `useEffect(() => setVelocidad(velocidadGuardada()), []);` |
| `src/components/inbox/composer.tsx:153` | `setModo("responder");` |
| `src/components/inbox/contact-panel.tsx:151` | `setNotesLoaded(false);` |
| `src/components/inbox/contact-panel.tsx:159` | `void refreshLive();` |
| `src/components/inbox/emoji-picker.tsx:47` | `if (disabled) setOpen(false);` |
| `src/components/inbox/inbox-client.tsx:92` | `setPanelOpen(localStorage.getItem("vocero.panelOpen") !== "f` |
| `src/components/inbox/inbox-client.tsx:157` | `void refetchConversations();` |
| `src/components/inbox/inbox-client.tsx:216` | `useEffect(() => setPedida(conversationParam), [conversationP` |
| `src/components/inbox/inbox-client.tsx:224` | `setPedida(null);` |
| `src/components/inbox/inbox-client.tsx:230` | `if (match) select(match.id);` |
| `src/components/inbox/message-thread.tsx:480` | `setResaltado(irA.messageId);` |
| `src/components/inbox/reacciones.tsx:120` | `setPos(null);` |
| `src/components/inbox/resultados-mensajes.tsx:58` | `setEstado({ fase: "cargando" });` |
| `src/components/lab/lab-client.tsx:94` | `void refetchRuns();` |
| `src/components/lab/lab-client.tsx:98` | `if (selectedRunId) void refetchDetail(selectedRunId);` |
| `src/components/pipeline/lead-drawer.tsx:68` | `useEffect(() => setAnuncio(null), [contactId]);` |
| `src/components/pipeline/lead-drawer.tsx:71` | `setEditandoMonto(false);` |
| `src/components/pipeline/pipeline-client.tsx:81` | `void refetch();` |
| `src/components/settings/channels-client.tsx:102` | `void refetch();` |
| `src/components/settings/connector-credentials.tsx:103` | `setConnection(null);` |
| `src/components/settings/embedded-signup.tsx:111` | `void cargar();` |
| `src/components/settings/entregas-card.tsx:46` | `void cargar();` |
| `src/components/settings/instagram-client.tsx:94` | `void refetch();` |
| `src/components/settings/llaves-api-client.tsx:71` | `void cargar();` |
| `src/components/settings/messenger-client.tsx:95` | `void refetch();` |
| `src/components/settings/oauth-apps.tsx:46` | `void cargar();` |
| `src/components/settings/quick-replies-client.tsx:39` | `void cargar();` |
| `src/components/settings/team-client.tsx:37` | `void refetch();` |
| `src/components/settings/templates-client.tsx:157` | `void refetch().then(() => sync({ silent: true }));` |
| `src/components/settings/templates-client.tsx:260` | `if (defaultOpen) setOpen(true);` |
| `src/components/settings/tiktok-client.tsx:61` | `void refetch();` |
| `src/components/settings/whatsapp-wizard.tsx:78` | `void refetch();` |

### Lo que se hizo

La regla vuelve a `error` y sale el bloque `shortcut:` de `eslint.config.mjs`.
El plan de un hook de carga se mantuvo, pero al revisar sitio por sitio la
clasificación cambió:

- **Cargar al montar → `useCargar(cargar)`** (`src/components/use-cargar.ts`).
  En todos, el estado se pone DESPUÉS de un `await`: no hay render en cascada,
  pero la regla no ve el `await` dentro de la función. El hook deja escrito
  ese contrato en un solo sitio. Los efectos que juntaban una carga con otra
  cosa (limpieza al desmontar, el webhook de Canales, el detalle del
  Laboratorio, la lista del menú, plantillas + sincronizar) se separaron.
  `channels-client` empieza con `loading = true`: su carga sí lo encendía
  antes del `await`.
- **Valores del navegador al montar → `useEnCliente()`** y **el reloj de
  la Agenda → `useReloj(ms)`** (`src/components/use-navegador.ts`), los dos
  sobre `useSyncExternalStore`: el mismo doble pintado de la hidratación, sin
  `setState`. El permiso de avisos, el sonido, la velocidad del audio, el panel
  de la Bandeja y las preferencias y la vista de la Agenda pasan a «lo elegido
  ?? lo leído al montar». `useReloj` redondea al minuto (la línea de «ahora»
  ya se movía de minuto en minuto).
- **Reiniciar con un prop → ajustar el estado en el render** (el patrón de
  la documentación de React: guardar el prop anterior y comparar), o mover el
  `setState` al handler que causa el cambio (`atajos-globales`: el buscador
  reinicia la selección al teclear). En `contact-panel` el reinicio era
  redundante: el panel ya se monta con `key` por conversación.
- **Derivar en vez de sincronizar**: los resultados de la búsqueda de
  mensajes guardan su `q` (`cargando` = la respuesta no es de esta búsqueda);
  el resaltado del salto a un mensaje (079) se deriva y un temporizador lo
  vence; `reacciones` ya no limpia la posición al cerrar; la banda «sin
  conexión» usa un solo temporizador hasta los 4 s en vez de mirar el reloj
  cada segundo; en la Agenda, `loading` sale de comparar el rango visible con
  el cargado (las recargas del SSE y de «Reintentar» siguen encendiéndolo).
- **Excepción con su razón (2)**: en `inbox-client`, abrir la conversación que
  pide la URL o un aviso espera a que la lista la traiga, y `select` pide
  mensajes y marca leído. No cabe en el render, y cambiar cómo la Bandeja
  elige conversación queda fuera de esta limpieza. Llevan
  `eslint-disable-next-line` con el porqué.

Cambios de comportamiento, todos menores: el cajón del Pipeline ya no vuelve
a pedir la ficha al cambiar el monto; un error de carga de la Agenda se ve
solo en el rango que falló; el resaltado de un clic en una cita gana al del
salto si coinciden.

## Fase 3 — Piloto del React Compiler (opcional)

Solo con las Fases 1 y 2 cerradas. Encender `reactCompiler` en modo
`annotation` para una pantalla (la bandeja), medir tiempo de build y renders
(React DevTools Profiler) antes y después, y decidir con esos números.

## Riesgos

- La bandeja es lo más delicado: el SSE, los atajos y la fila de envíos
  dependen del «valor actual». Cada cambio se prueba con el arnés completo.
- `useEffectEvent` solo se puede llamar desde efectos (o desde oyentes que
  ellos ponen), nunca desde handlers de eventos de React ni en el render. Donde
  el valor se lee desde un callback normal se usa la ref con
  `useLayoutEffect`.
