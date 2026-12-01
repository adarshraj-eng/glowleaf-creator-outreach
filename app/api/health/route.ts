import { errorResponse, json, preflight } from "@/lib/api";
import { getConnection, oauthConfig } from "@/lib/gmail";
import { storageKind } from "@/lib/store";

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * `storage` is "redis" when Upstash Redis env vars are set (shared, durable state), else "memory" (per instance).
 * `email` is "gmail" when a Gmail account is connected, "gmail-not-connected" when Google sign-in is set up but
 * nobody has connected yet, else "simulated".
 */
export async function GET() {
  try {
    const email = !oauthConfig() ? "simulated" : (await getConnection()) ? "gmail" : "gmail-not-connected";
    return json({ ok: true, service: "glowleaf-creator-outreach", time: new Date().toISOString(), storage: storageKind(), email });
  } catch (e) {
    return errorResponse(e, "health check");
  }
}
