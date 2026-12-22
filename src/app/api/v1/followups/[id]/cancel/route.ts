import { withApiKey } from "@/server/api-v1/handler";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const POST = soloConAutomatizaciones(withApiKey("operate", h.CANCEL_FOLLOWUP));
