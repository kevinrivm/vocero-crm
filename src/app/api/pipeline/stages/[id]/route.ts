import { withConfigAuth } from "@/lib/api-config";
import * as http from "@/server/http/pipeline-stage";

export const dynamic = "force-dynamic";

export const PATCH = withConfigAuth(http.PATCH);
export const DELETE = withConfigAuth(http.DELETE);
