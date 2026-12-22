import { withAuth } from "@/lib/api";
import { withConfigAuth } from "@/lib/api-config";
import * as http from "@/server/http/calendar-settings";

export const dynamic = "force-dynamic";

export const GET = withAuth(http.GET);
export const PUT = withConfigAuth(http.PUT);
