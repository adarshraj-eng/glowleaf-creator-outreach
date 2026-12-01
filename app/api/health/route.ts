import { errorResponse, json, preflight } from "@/lib/api";
import { emailMode } from "@/lib/mailer";
import { storageKind } from "@/lib/store";

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** `storage` is "redis" when Upstash Redis env vars are set (shared, durable state), else "memory" (per instance). */
export async function GET() {
  try {
    return json({ ok: true, service: "glowleaf-creator-outreach", time: new Date().toISOString(), storage: storageKind(), email: emailMode() });
  } catch (e) {
    return errorResponse(e, "health check");
  }
}
