import { errorResponse, json, preflight, readRoster, scriptedReplies, startFromInput, view } from "@/lib/api";
import { advance, receiveReply } from "@/lib/engine";
import { simulateCreators } from "@/lib/demo";
import { saveCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * One-shot run for automated checks: upload a roster, optionally script the creators' replies,
 * and get the finished campaign back (all emails sent, manager summary included).
 *
 *   JSON:      { creators: [...], invitations: [...], replies: [{ invite_id, body, at_minute? }], simulate?: true }
 *   multipart: file=<roster.xlsx>, replies=<JSON string>, simulate=true
 *
 * Reply entries accept the same keys as POST /api/campaigns/:id/reply. Entries that are not objects or have no
 * text are skipped and listed in `skipped_replies`.
 *
 * The clock then runs to the end of the 2-hour window so silent creators get their reminder and
 * are closed as NO_RESPONSE.
 */
export async function POST(req: Request) {
  try {
    const input = await readRoster(req);
    const c = await startFromInput(input);
    delete c.options.real_email; // one-shot test runs never send real email (protects the daily quota)
    if (c.status === "REJECTED") {
      await saveCampaign(c);
      return json(view(c), 422);
    }
    const { items, skipped } = scriptedReplies(input.extra.replies, c);
    for (const { reply, at } of items) receiveReply(c, reply, at);
    if (input.extra.simulate === true) simulateCreators(c);
    if (input.extra.finalize !== false) advance(c, c.options.window_minutes);
    await saveCampaign(c);
    const out = view(c, c.created_at_ms + c.options.window_minutes * 60000);
    return json(skipped.length ? { ...out, skipped_replies: skipped } : out);
  } catch (e) {
    return errorResponse(e, "run");
  }
}
