import { withAuth } from "@/lib/api";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const GET = soloConAutomatizaciones(withAuth(h.LIST_FOLLOWUPS));
export const POST = soloConAutomatizaciones(withAuth(h.SCHEDULE));
