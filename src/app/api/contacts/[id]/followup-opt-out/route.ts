import { withAuth } from "@/lib/api";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const PUT = soloConAutomatizaciones(withAuth(h.OPT_OUT));
export const GET = soloConAutomatizaciones(withAuth(h.GET_OPT_OUT));
