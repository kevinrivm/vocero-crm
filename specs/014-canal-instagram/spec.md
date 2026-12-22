# 014 — Canal de Instagram en la bandeja

**Carril**: ciclo completo. Criterio objetivo de la constitución (Principio VI):
toca el modelo de datos (migración) **y** un contrato publicado
(`/api/bot/context`, que expone `waIdentity`).

## Problema

Vocero es WhatsApp puro en el modelo de datos, no solo en la UI:
`contact.wa_identity` es NOT NULL y único por organización, `conversation` no
tiene canal, la ingesta solo entiende `whatsapp_business_account` y la salida
va siempre a `POST /{phone_number_id}/messages`. Un negocio que vende por
WhatsApp **y** por Instagram tiene que vivir en dos pantallas, y el pipeline,
la ficha y el agente solo ven la mitad de sus conversaciones.

## Escenarios

1. **Recibir**: un cliente manda un DM al perfil de Instagram del negocio; el
   mensaje aparece en la bandeja de Vocero en segundos, con su distintivo de
   canal, creando contacto y conversación si no existían.
2. **Responder**: el operador responde desde la misma bandeja y el mensaje
   llega al DM.
3. **Convivir**: un WhatsApp al número de la misma instancia sigue entrando y
   saliendo igual que antes, sin regresión.
4. **Reconocer**: el operador distingue de un vistazo qué conversación es de
   qué canal.

## Requisitos

- **FR-101** El contacto y la conversación llevan canal (`whatsapp` |
  `instagram`), con `whatsapp` por defecto para todo lo existente.
- **FR-102** La identidad de un contacto de Instagram es su IGSID, guardada
  como `ig:<IGSID>`, análoga al `bsuid:` que ya existe para WhatsApp sin
  teléfono.
- **FR-103** Dos contactos de canales distintos pueden compartir identidad sin
  colisionar (el índice único incluye el canal).
- **FR-104** Las credenciales de Instagram se guardan cifradas en reposo con el
  mismo AES-256-GCM que las de WhatsApp.
- **FR-105** La ingesta acepta dos fuentes —Zernio y Meta directo— por un
  endpoint con segmento secreto, valida la firma cuando hay secreto y es
  idempotente por id de evento.
- **FR-106** La salida enruta por canal de la conversación; Instagram no tiene
  plantillas, y fuera de la ventana de 24 h usa la etiqueta `HUMAN_AGENT`.
- **FR-107** El Laboratorio sigue sin tocar ninguna API real, tampoco la de
  Instagram (Principio: sandbox duro).
- **FR-108** `/api/bot/context` sigue aceptando y devolviendo `waIdentity` sin
  cambios de nombre: hay cerebros externos que dependen de él.
- **FR-109** Ajustes valida la conexión directa a Meta con el `user_id` de
  `GET /me?fields=user_id,username`, que identifica la cuenta profesional en
  los webhooks. Solo guarda la conexión si ese ID coincide exactamente con el
  ingresado. Acepta el perfil directo o el único perfil de `data` y rechaza
  una respuesta ambigua o sin `user_id`. Si la plataforma devuelve el ID como
  número, se usa su literal completo cuando el runtime lo expone. El formulario
  indica qué campo usar al conectar o corregir una cuenta existente.
  [Guía de Meta](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started).

La corrección del identificador retoma el hallazgo y la propuesta de David Caro.
[Issue #60](https://github.com/kevinrivm/vocero-crm/issues/60) · [PR #59](https://github.com/kevinrivm/vocero-crm/pull/59).

## Criterios de éxito

- Un DM real entra a la bandeja con distintivo de Instagram y crea un solo
  contacto (no uno por mensaje).
- Una respuesta desde la bandeja llega al DM.
- Un WhatsApp real sigue entrando y saliendo en la misma instancia.
- Los gates del repo pasan: typecheck, lint, test, build.

## Constitution Check

- **I. Seguridad de datos**: token cifrado en reposo con la clave existente;
  webhook con segmento secreto + firma HMAC. Sin secretos en logs.
- **II. Frontera de salida única**: el transporte de Instagram vive en
  `src/server/instagram/`, y el ruteo se decide en `prepareSend`, no regado.
- **VI. Specs antes de código**: este documento.
- Sandbox del Laboratorio: la aserción de `isTest` queda ANTES de la
  bifurcación por canal.

## Fuera de alcance

Comentarios, historias, reacciones, automatizaciones de comentario-a-DM,
adjuntos salientes e importación del historial previo. Mensajería de texto,
entrante y saliente, es el alcance.

## Coexistencia con la aplicación de Instagram

**Carril**: ciclo completo. Cambia el tratamiento de los ecos del webhook de
Meta directo. Ver [plan](plan.md) y [tareas](tasks.md).

Una respuesta del negocio desde la aplicación de Instagram o Meta Business
Suite debe aparecer como saliente en el hilo del destinatario. El equipo puede
continuar desde la bandeja. Al guardar un eco nuevo de una persona, se pausa
la IA con las reglas existentes de atención manual y se registra la hora del
equipo. Un eco repetido no modifica el hilo ni el estado. Un eco de un envío
ya registrado por Vocero conserva la clasificación del envío original.

El eco actualiza la última actividad visible con una marca monotónica. La
ventana de servicio y el contador de mensajes no leídos siguen dependiendo de
los mensajes entrantes. Los adjuntos usan la representación y descarga ya
admitidas por el canal. La llegada de un eco no encola un turno del cerebro.
En el despacho y la nota de atención humana, un eco usa la hora del proveedor.
La sincronización de la bandeja conserva la hora de inserción como cursor.

La pausa conserva un traspaso previo o una pausa indefinida. Una llegada
tardía anterior a una reactivación automática registrada no vuelve a pausar.
Cuando un eco de un envío de Vocero llega antes de que Graph devuelva el ID, la
bandeja muestra una sola copia con el origen correcto. Si una pausa se guarda
antes de empezar un envío automático directo, la respuesta queda bloqueada.

El alcance es la coexistencia de Meta directo con el despacho de Vocero. La
firma HMAC habilita los efectos de los ecos sobre la conversación. El receptor
acredita la firma antes de poner el evento en la cola. Las correcciones de
identidad de cuenta y nombres de contacto tienen su propia revisión.

El reporte de David Caro aporta el caso de coexistencia y la diferencia entre
el MID del eco y el de Vocero. La pausa reutiliza la política compartida que
introdujo la especificación 068. [Issue #60](https://github.com/kevinrivm/vocero-crm/issues/60) ·
[PR #59](https://github.com/kevinrivm/vocero-crm/pull/59) · [PR #198](https://github.com/kevinrivm/vocero-crm/pull/198).
