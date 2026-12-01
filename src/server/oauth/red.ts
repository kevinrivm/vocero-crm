import { BlockList, isIP } from "node:net";

/**
 * Hasta dónde puede conectarse el CRM cuando descarga algo cuya dirección
 * escribió un tercero (el documento de metadatos de una app OAuth). Se descarga
 * DESDE DENTRO de la red de la instancia, donde viven Postgres y el cerebro:
 * solo direcciones públicas, comprobando la dirección RESUELTA.
 */

// Una lista por versión: un BlockList compara cualquier IPv4 como IPv4 mapeada
// contra sus reglas IPv6, así que con una sola, la regla `::ffff:0:0/96`
// bloquearía todo Internet.
const NO_PUBLICAS_V4 = new BlockList();
const NO_PUBLICAS_V6 = new BlockList();
for (const [red, prefijo] of [
  ["0.0.0.0", 8], // «esta» red
  ["10.0.0.0", 8], // privada
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (y el servicio de metadatos de las nubes)
  ["172.16.0.0", 12], // privada (la red de Docker)
  ["192.0.0.0", 24], // asignaciones de protocolo
  ["192.0.2.0", 24], // documentación
  ["192.88.99.0", 24], // relé 6to4
  ["192.168.0.0", 16], // privada
  ["198.18.0.0", 15], // pruebas de rendimiento
  ["198.51.100.0", 24], // documentación
  ["203.0.113.0", 24], // documentación
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reservada y difusión
] as const) {
  NO_PUBLICAS_V4.addSubnet(red, prefijo, "ipv4");
}
for (const [red, prefijo] of [
  ["::", 128], // sin especificar
  ["::1", 128], // loopback
  ["::ffff:0:0", 96], // IPv4 mapeada: esconde una IPv4 cualquiera
  ["64:ff9b::", 96], // NAT64: ídem
  ["100::", 64], // descarte
  ["2001:db8::", 32], // documentación
  ["2002::", 16], // 6to4: lleva una IPv4 dentro
  ["fc00::", 7], // local única
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (obsoleta)
  ["ff00::", 8], // multicast
] as const) {
  NO_PUBLICAS_V6.addSubnet(red, prefijo, "ipv6");
}

/** Pura: ¿es esta dirección IP alcanzable en Internet y solo ahí? */
export function direccionPublica(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return false;
  return version === 4 ? !NO_PUBLICAS_V4.check(ip, "ipv4") : !NO_PUBLICAS_V6.check(ip, "ipv6");
}
