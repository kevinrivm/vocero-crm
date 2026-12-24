# E2E — 086: avisos al equipo por WhatsApp

Automatizado en `scripts/e2e-avisos-equipo.mjs` (`pnpm test:e2e:avisos-equipo`).
Mira `/api/health` y corre el modo que toque.

## Preparación

- App viva con los mocks (`WA_MOCK_ENABLED=true`, `META_GRAPH_BASE_URL` → wa-mock).
- `AVISOS_EQUIPO=on`, `AGENDA=on` y `BOT_API_KEY` para el modo encendido.
- `DATABASE_URL` en el entorno del guion, y base limpia.

## Encendida

1. **Configuración.** Sin plantilla aprobada no enciende (409); sin números, 422;
   un número sin código de país, 422. Un miembro recibe 403.
2. **Traspaso.** Con dos vueltas a la vez sale un solo aviso por número, con tres
   variables y el enlace. No crea contactos. Tomarla a mano no avisa.
3. **Espera.** A los 14 minutos no; a los 15 sí, una vez aunque escriba de nuevo.
4. **Citas.** La que reserva el agente avisa.
5. **Lo que no avisa.** Laboratorio, lo anterior a encender, un motivo apagado.
6. **Fallos.** Rechazo posterior de Meta y número por reconectar: «Falló», con
   motivo. Un envío a medias queda «Sin confirmar» y no se repite. Tope diario.
7. **Navegador.** Se guarda y se ve la actividad; sin desborde en el teléfono; en
   portugués no queda español.

## Apagada

Las rutas dan 404, Ajustes no la nombra y el motor no manda nada.
