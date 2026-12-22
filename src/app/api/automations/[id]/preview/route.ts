import { withConfigAuth } from "@/lib/api-config";
import { soloConAutomatizaciones } from "@/server/automatizaciones/flag";
import * as h from "@/server/http/automatizaciones";

export const dynamic = "force-dynamic";

export const POST = soloConAutomatizaciones(withConfigAuth(h.PREVIEW));
