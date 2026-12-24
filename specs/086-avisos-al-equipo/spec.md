# 086 — Avisos al equipo por WhatsApp

**Status**: Implementada, con unitarias y arnés `e2e-avisos-equipo`. Migración
`0039_avisos_equipo`. Falta probarla con un número real de Meta.

## Problema

Al pasar el número a la API, el dueño deja de recibir los mensajes en su teléfono.
Los avisos del navegador (2.4.0) y el de clientes esperando (077) exigen tener la
app abierta. Un cliente que pide a una persona a media tarde se queda esperando.

## Historias

- **H1.** Como dueño, recibo en otro WhatsApp que un cliente me necesita, con el
  enlace a su conversación.
- **H2.** Como dueño, elijo qué me avisa y a qué números, y lo pruebo antes.
- **H3.** Como dueño, veo si un aviso no salió y por qué.

## Decisiones

- **WhatsApp y no push ni correo.** No agrega terceros (constitución II): sale por
  el número ya conectado.
- **Siempre con plantilla.** El equipo casi nunca tiene ventana de 24 h abierta;
  dos caminos de envío duplicarían los fallos.
- **No es un `message`.** Va directo por `callGraphSend`: no crea contacto, lead ni
  conversación con el equipo. Vive en `team_alert`.
- **Un candado por hecho y número.** `UNIQUE(organization_id, event_key, phone)`.
  La fila se reclama antes de enviar; lo que muere a medias queda `incierto` y no
  se reintenta, porque cada envío se cobra.
- **Traspaso y espera se detectan en el barrido**, no en cada ruta que traspasa:
  son varias, y así ninguna se queda sin aviso. Las citas sí se anotan donde
  ocurren, porque `updated_at` también cambia por otras razones.
- **La espera es la de la 077** (`esperaDesdeSql`, `UMBRAL_AVISO_MIN`): una regla.
- **Diez dígitos se rechazan.** Sin código de país, un número de Ciudad de México
  es uno válido de Brasil.
- **Leer los ajustes exige poder configurar.** Son teléfonos personales.

## Fuera de alcance

- Contestarle al cliente respondiendo el aviso.
- Horario de silencio y turnos por persona.
- Cancelaciones hechas por el equipo: el agente no cancela, traspasa.
