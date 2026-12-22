# Nombres de contacto en Instagram con Meta directo

Especificación de regularización posterior a la implementación del ajuste de nombres. Parte del segundo hallazgo de [#60](https://github.com/kevinrivm/vocero-crm/issues/60) y [#59](https://github.com/kevinrivm/vocero-crm/pull/59).

Al recibir un DM de Meta directo, la bandeja muestra el nombre de perfil o `@usuario` cuando la cuenta puede consultarlo. Los contactos nuevos y el nombre provisional de perfil **Contacto de Instagram** son elegibles. Cualquier nombre guardado por una persona se conserva, incluso si coincide con el provisional o se edita mientras llega la respuesta de Meta.

La ruta graba `meta_instagram_firmado` tras comprobar el HMAC del cuerpo original con el App Secret. El trabajador decide si puede enriquecer usando esa procedencia persistida. Los eventos históricos `meta_instagram` y la salida de compatibilidad para eventos sin organización conservan la ingesta habitual con respaldo. Un campo del JSON o la configuración posterior del secreto carecen de efecto sobre esa autorización.

La consulta usa el IGSID del remitente del DM y el token de Instagram de la cuenta destinataria. Pide `name,username`, con un plazo de 750 ms, cuerpo de hasta 4 KiB y un máximo de cuatro intentos por entrega. Un contacto no resuelto puede reintentarse después de cinco minutos en el mismo proceso. Si falla, el DM entra con el nombre disponible. Zernio conserva su flujo habitual. [API de perfiles de Meta](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api/user-profile)

## Comprobación reproducible

Desde la raíz de Vocero, con el lockfile instalado:

```sh
pnpm exec vitest run tests/unit/instagram-profile.test.ts tests/unit/instagram-contact-name.test.ts tests/unit/instagram-webhook-signature.test.ts tests/unit/webhook-eventos.test.ts
pnpm typecheck
pnpm build
```

- Las pruebas sintéticas comprueban la firma del cuerpo, la procedencia al guardar y al reintentar, el límite de entrada y la degradación. La actualización condiciona la escritura al nombre provisional y a `nameSource=perfil` dentro de la organización.
- En una instancia con una cuenta de prueba autorizada, un tester inicia un DM por Instagram. Comprobar en la bandeja que aparece su nombre o usuario. Cambiarlo manualmente, enviar otro DM de prueba y comprobar que se conserva la edición. Con Graph simulado y respuesta `429`, comprobar que el DM aparece aunque no haya nombre de perfil.
