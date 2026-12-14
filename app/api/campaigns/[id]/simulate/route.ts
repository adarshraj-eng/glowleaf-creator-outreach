import { errorResponse, json, notFound, preflight, view } from "@/lib/api";
import { simulateCreators } from "@/lib/demo";
import { hasRealRecipients } from "@/lib/mailer";
import { loadCampaign, withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Let the scripted demo creators reply in their own words, then run the clock to the end of the window. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    // Campaigns that email real people run on the real clock with real replies: no fast-forward or simulated
    // creators. Campaigns whose creators all use test addresses (example.com etc.) are simulated, so both work.
    if (hasRealRecipients(await loadCampaign(id))) {
      return json({ ok: false, message: "This campaign emails real people, so it runs on the real clock: replies are read from the inbox." }, 409);
    }
    const res = await withCampaign(id, (c) => {
      if (c.status === "REJECTED") return json({ ok: false, message: "This campaign was rejected, nothing to simulate." }, 400);
      simulateCreators(c);
      return () => json(view(c));
    });
    return res ?? notFound();
  } catch (e) {
    return errorResponse(e, "simulation");
  }
}
