# Avisos al equipo por WhatsApp

> Módulo opcional (086), apagado por defecto. Se enciende con `AVISOS_EQUIPO=on`.

Con el número del negocio en la API, el equipo solo se entera de que alguien lo
necesita si tiene la Bandeja abierta. Con esto le llega un WhatsApp a su propio
teléfono, con el motivo, el nombre del cliente y el enlace a la conversación.

## Encenderlo

1. `AVISOS_EQUIPO=on` en el entorno, y redespliega. `/api/health` lo confirma en
   `features.avisosEquipo`.
2. En **Ajustes → Avisos**, *Crear plantilla*. Queda en revisión de Meta; al
   aprobarse, su estado se actualiza en Ajustes → Plantillas.
3. Agrega hasta cinco números **con código de país** (52 y diez dígitos en
   México), distintos al que atiende a los clientes, y guarda.
4. *Enviar prueba* manda uno a cada número guardado. Después enciende los avisos.

Solo el dueño y los administradores ven esta pantalla: trae teléfonos del equipo.

## Cuándo avisa

| Motivo | Cuándo |
|---|---|
| Un cliente necesita a una persona | El agente traspasó la conversación: lo pidió el cliente, no pudo responder, o quiere cancelar una cita (el agente no cancela) |
| Lleva 15 minutos esperando | Nadie del equipo le contestó. La misma regla del aviso «Esperando a una persona» |
| El agente agendó o movió una cita | Con `AGENDA=on`. Lo que agenda una persona no avisa |

Cada hecho avisa **una vez** a cada número, aunque el cliente escriba diez
mensajes. Un traspaso que nadie atiende avisa dos veces: al ocurrir y a los 15
minutos. Tomar la conversación a mano no avisa, y el Laboratorio tampoco.

## Costo y límites

- Fuera de la ventana de 24 h Meta solo acepta plantillas, y las cobra según el
  país y la categoría. Consulta su tarifa antes de encenderlos.
- Como mucho 50 avisos por número cada 24 horas; el resto queda «No se envió».
- El barrido corre cada minuto: un aviso puede tardar hasta un minuto en salir.
- Lo ocurrido antes de encenderlos, o hace más de dos horas, no se avisa.
- Si Meta no responde se intenta tres veces. Si el proceso muere a medio envío, el
  aviso queda «Sin confirmar» y no se repite: sería cobrarlo dos veces.

## Lo que hay que saber

- **Contestar el aviso no le llega al cliente.** Le escribe al número del negocio
  y entra a la Bandeja como cualquier contacto. Se responde desde el enlace.
- El texto del cliente va apagado por defecto: se vería en la pantalla bloqueada.
- Los avisos no crean contactos ni conversaciones: se ven en Ajustes → Avisos.
- Para usar otra plantilla, tiene que estar aprobada y llevar tres variables:
  motivo, cliente y enlace, en ese orden.
