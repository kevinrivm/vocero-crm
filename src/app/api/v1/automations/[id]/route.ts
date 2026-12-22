import { withApiKey } from "@/server/api-v1/handler";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const GET = soloConAutomatizaciones(withApiKey("read", h.GET_ONE));
export const PATCH = soloConAutomatizaciones(withApiKey("configure", h.PATCH_API));
export const DELETE = soloConAutomatizaciones(withApiKey("configure", h.DELETE));
