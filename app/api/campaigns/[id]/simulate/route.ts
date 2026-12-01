import { json, persistAndRespond, preflight } from "@/lib/api";
import { simulateCreators } from "@/lib/demo";
import { loadCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Let the scripted demo creators reply in their own words, then run the clock to the end of the window. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await loadCampaign(id);
  if (!c) return json({ ok: false, message: "Campaign not found (it may have expired)." }, 404);
  if (c.status === "REJECTED") return json({ ok: false, message: "This campaign was rejected, nothing to simulate." }, 400);
  simulateCreators(c);
  return persistAndRespond(c);
}
