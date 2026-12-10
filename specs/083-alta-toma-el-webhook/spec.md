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

### El override es por app (encontrado en vivo)

Al recuperar el webhook del 9518, el override de aishiatest **siguió** en la
cuenta: es de la app de Meta de Vocero Cloud, no de la del raíz, y re-suscribir
la app del raíz sin cuerpo solo limpia la suscripción de esa app. Como el raíz
contaba cualquier override como ajeno, el siguiente «Registrar en Meta» vio el
de Cloud y **quitó el webhook propio del número**. El override solo desvía lo
que recibe la app que lo puso, así que:

- `wabaOverride` ignora el override de otra app. La app del token se toma de la
  configuración en el alta (`appId`) o de `GET /app`, y solo se pregunta cuando
  hay un override que no es el nuestro. Si Meta no dice la app, se cuenta
  cualquiera, como antes. El override ignorado queda en el log, solo el host.
- El wa-mock guarda de qué app es cada suscripción y responde `GET /app`.

## Criterios de aceptación

- CA-1: con un override ajeno en la cuenta, el alta (normal o coexistencia) lo
  quita y el número queda con el webhook de la instancia.
- CA-2: la respuesta y la tarjeta nombran solo el host, nunca la ruta.
- CA-3: sin override ajeno, la respuesta no trae `recuperadoDe`.
- CA-4: el guardado manual sigue devolviendo `skipped: "waba_override"` con
  un override de ESTA app.
- CA-5: el override de OTRA app no cuenta: el número recibe su webhook y no
  hay nada que «recuperar».

## Fuera de alcance

Que el «Desconectar» de Vocero Cloud quite el override de la cuenta: es de su
repositorio.
