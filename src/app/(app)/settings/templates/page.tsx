import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { TemplatesClient } from "@/components/settings/templates-client";

export const dynamic = "force-dynamic";

export default async function TemplatesSettingsPage() {
  const session = await getSessionOrNull();
  return <TemplatesClient puedeConfigurar={canConfigure(session?.role)} />;
}
