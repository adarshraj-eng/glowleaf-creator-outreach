import { json, persistAndRespond, preflight } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { loadCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Fast-forward the campaign clock. Body (JSON, optional): { minutes } (default 30). Used for demos and tests. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await loadCampaign(id);
  if (!c) return json({ ok: false, message: "Campaign not found (it may have expired)." }, 404);
  const raw = (await req.json().catch(() => ({}))) as { minutes?: unknown };
  const minutes = Number(raw.minutes ?? 30);
  c.skew_minutes += Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 24 * 60) : 30;
  advance(c, elapsedMinutes(c));
  return persistAndRespond(c);
}
