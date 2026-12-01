import { json, preflight } from "@/lib/api";

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export async function GET() {
  return json({ ok: true, service: "glowleaf-creator-outreach", time: new Date().toISOString() });
}
