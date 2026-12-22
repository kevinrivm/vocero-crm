import { withAuth } from "@/lib/api";
import { withConfigAuth } from "@/lib/api-config";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const GET = soloConAutomatizaciones(withAuth(h.GET_ONE));
export const PATCH = soloConAutomatizaciones(withConfigAuth(h.PATCH));
export const DELETE = soloConAutomatizaciones(withConfigAuth(h.DELETE));
