import { json, persistAndRespond, preflight } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { loadCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Current state. Also applies any reminders / no-response timers that are due by now. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await loadCampaign(id);
  if (!c) return json({ ok: false, message: "Campaign not found (it may have expired)." }, 404);
  advance(c, elapsedMinutes(c));
  return persistAndRespond(c);
}

