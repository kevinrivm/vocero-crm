"use client";

import { useEffect } from "react";

/**
 * Corre `cargar` al montar y cada vez que cambia (es un `useCallback`).
 *
 * Solo para cargas que ponen estado DESPUÉS de un `await` (pedir y luego
 * guardar): eso no provoca un render en cascada, pero
 * `react-hooks/set-state-in-effect` no ve el `await` dentro de la función y
 * marcaría el efecto (084). Si `cargar` pone estado antes de su primer
 * `await`, esto no es para ella.
 */
export function useCargar(cargar: () => Promise<unknown>): void {
  useEffect(() => {
    void cargar();
  }, [cargar]);
}
