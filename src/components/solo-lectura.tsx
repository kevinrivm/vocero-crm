"use client";

import { Lock } from "lucide-react";
import { useI18n } from "@/components/i18n-provider";

/**
 * Aviso para quien puede ver una pantalla de configuración pero no cambiarla
 * (rol `member`). El servidor contesta 403 igual: esto solo evita ofrecer un
 * botón que no va a funcionar.
 */
export function SoloLectura({ className }: { className?: string }) {
  const { t: tr } = useI18n();
  return (
    <p
      role="note"
      data-solo-lectura
      className={`flex items-center gap-2 rounded-lg border bg-subtle px-3 py-2 text-sm text-text-2 ${className ?? ""}`}
    >
      <Lock aria-hidden className="h-4 w-4 shrink-0 text-text-3" strokeWidth={1.7} />
      {tr("Solo el propietario o un administrador puede cambiar la configuración")}
    </p>
  );
}
