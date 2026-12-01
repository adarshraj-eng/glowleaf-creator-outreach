import { errorResponse, json, notFound, preflight, view } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { syncInbox } from "@/lib/mailer";
import { withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Current state. For real-email campaigns, first reads new creator replies from Gmail; then applies any reminders /
 * no-response timers that are due by now.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const res = await withCampaign(id, async (c) => {
      await syncInbox(c, elapsedMinutes(c));
      advance(c, elapsedMinutes(c));
      return () => json(view(c));
    });
    return res ?? notFound();
  } catch (e) {
    return errorResponse(e, "campaign lookup");
  }
}
