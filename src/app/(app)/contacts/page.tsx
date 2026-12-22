import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { ContactsClient } from "@/components/contacts/contacts-client";

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  const session = await getSessionOrNull();
  return <ContactsClient puedeConfigurar={canConfigure(session?.role)} />;
}
