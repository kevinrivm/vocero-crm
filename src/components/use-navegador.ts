"use client";

import { useCallback, useSyncExternalStore } from "react";

// 084 — Lo que solo existe en el navegador (localStorage, permisos, el reloj)
// se lee sin efectos: el servidor y la hidratación ven el valor del servidor y,
// justo después, React vuelve a pintar con el del navegador. Es el mismo doble
// pintado que hacía `useEffect(() => setX(leer()), [])`, sin el setState.

const sinCambios = () => () => {};

/** false en el servidor y al hidratar; true después. */
export function useEnCliente(): boolean {
  return useSyncExternalStore(sinCambios, () => true, () => false);
}

/**
 * La hora, redondeada hacia abajo a `cadaMs` y renovada cada `cadaMs`. null en
 * el servidor y al hidratar. El redondeo hace que la lectura sea estable entre
 * dos avisos, como pide `useSyncExternalStore`.
 */
export function useReloj(cadaMs: number): number | null {
  const suscribir = useCallback(
    (avisar: () => void) => {
      const t = setInterval(avisar, cadaMs);
      return () => clearInterval(t);
    },
    [cadaMs]
  );
  return useSyncExternalStore(
    suscribir,
    () => Math.floor(Date.now() / cadaMs) * cadaMs,
    () => null
  );
}
