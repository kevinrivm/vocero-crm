# 083 — «Conectar con Meta» toma el webhook de la cuenta

**Status**: Implementada; typecheck, lint, pruebas unitarias, build y el arnés
`e2e-embedded-signup` en verde en los dos modos (88/88 y 63/63). Sin migración.

## Problema

Un número conectado antes en otra instancia (Vocero Cloud, otra del raíz, Nea
1.x, el backend de una agencia) deja en la cuenta de WhatsApp un override de
webhook. Desde la 035 el raíz lo respeta al guardar: no pone el del número. Con
«Conectar con Meta» eso dejaba el número «conectado» sin recibir nada, y la
única salida era encontrar «Recuperar el webhook» en otra tarjeta. Caso real
(10-dic-2026): el 9518 venía de la organización aishiatest de Cloud, cuyo
«Desconectar» solo quita el override del número y deja el de la cuenta.

## Decisión

- El alta embebida registra el webhook con `forzar: true`, lo mismo que
  «Recuperar el webhook»: re-suscribe la app sin cuerpo (Meta borra el
  override de la cuenta) y pone el del número. Quien completa la ventana de
  Meta acaba de autorizar esta instancia para esa cuenta: es la decisión
  explícita que la 035 pedía para pisar un override ajeno.
- El resultado trae `webhook.recuperadoDe` con **solo el host** del override
  quitado (la ruta suele llevar un secreto) y la tarjeta lo dice: «Tu cuenta
  mandaba los mensajes a {host}. Desde ahora llegan aquí; si ese servicio ya
  no lo usas, desconecta el número también ahí».
- El guardado manual y «Registrar en Meta» no cambian: siguen respetando el
  override ajeno (modo agencia, cerebro externo).

## Criterios de aceptación

- CA-1: con un override ajeno en la cuenta, el alta (normal o coexistencia) lo
  quita y el número queda con el webhook de la instancia.
- CA-2: la respuesta y la tarjeta nombran solo el host, nunca la ruta.
- CA-3: sin override ajeno, la respuesta no trae `recuperadoDe`.
- CA-4: el guardado manual sigue devolviendo `skipped: "waba_override"`.

## Fuera de alcance

Que el «Desconectar» de Vocero Cloud quite el override de la cuenta: es de su
repositorio.
