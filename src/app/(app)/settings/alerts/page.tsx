import { notFound } from "next/navigation";
import { AvisosEquipoClient } from "@/components/settings/avisos-equipo-client";
import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { avisosEquipoEnabled } from "@/server/avisos-equipo/flag";

export const dynamic = "force-dynamic";

export default async function AlertsSettingsPage() {
  // Sin la bandera, o para quien no configura, esta pantalla no existe.
  if (!avisosEquipoEnabled() || !canConfigure((await getSessionOrNull())?.role)) notFound();
  return <AvisosEquipoClient />;
}
