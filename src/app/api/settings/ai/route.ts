import { withAuth } from "@/lib/api";
import * as http from "@/server/http/settings-ai";
import { withConfigAuth } from "@/lib/api-config";

export const dynamic = "force-dynamic";

export const GET = withAuth(http.GET);
export const PUT = withConfigAuth(http.PUT);
export const DELETE = withConfigAuth(http.DELETE);
