import { errorResponse, json, notFound, preflight, readTickMinutes, view } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { hasRealRecipients } from "@/lib/mailer";
import { loadCampaign, withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Fast-forward the campaign clock. Body (JSON, optional): { minutes } (default 30). Used for demos and tests. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    // Campaigns that email real people run on the real clock with real replies: no fast-forward or simulated
    // creators. Campaigns whose creators all use test addresses (example.com etc.) are simulated, so both work.
    if (hasRealRecipients(await loadCampaign(id))) {
      return json({ ok: false, message: "This campaign emails real people, so it runs on the real clock: replies are read from the inbox." }, 409);
    }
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
