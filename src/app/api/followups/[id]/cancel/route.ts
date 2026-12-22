import { withAuth } from "@/lib/api";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const POST = soloConAutomatizaciones(withAuth(h.CANCEL_FOLLOWUP));
