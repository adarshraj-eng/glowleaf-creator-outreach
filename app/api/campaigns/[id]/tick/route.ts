import { errorResponse, json, notFound, preflight, readTickMinutes, view } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Fast-forward the campaign clock. Body (JSON, optional): { minutes } (default 30). Used for demos and tests. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const tick = await readTickMinutes(req);
    const res = await withCampaign(id, (c) => {
      if ("error" in tick) return json({ ok: false, message: tick.error }, 400);
      c.skew_minutes += tick.minutes;
      advance(c, elapsedMinutes(c));
      return () => json(view(c));
    });
    return res ?? notFound();
  } catch (e) {
    return errorResponse(e, "tick");
  }
}
