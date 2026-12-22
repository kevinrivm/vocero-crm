import { TeamClient } from "@/components/settings/team-client";
import { getSessionOrNull } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function TeamSettingsPage() {
  const session = await getSessionOrNull();
  return <TeamClient esPropietario={session?.role === "owner"} />;
}
