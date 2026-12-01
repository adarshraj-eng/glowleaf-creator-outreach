import { json, preflight, readRoster, startFromInput, view } from "@/lib/api";
import { advance, receiveReply } from "@/lib/engine";
import { simulateCreators } from "@/lib/demo";
import { saveCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type ScriptedReply = { at_minute?: number; invite_id?: string; creator_id?: string; from?: string; subject?: string; body?: string };

/**
 * One-shot run for automated checks: upload a roster, optionally script the creators' replies,
 * and get the finished campaign back (all emails sent, manager summary included).
 *
 *   JSON:      { creators: [...], invitations: [...], replies: [{ invite_id, body, at_minute? }], simulate?: true }
 *   multipart: file=<roster.xlsx>, replies=<JSON string>, simulate=true
 *
 * The clock then runs to the end of the 2-hour window so silent creators get their reminder and
 * are closed as NO_RESPONSE.
 */
export async function POST(req: Request) {
  const input = await readRoster(req);
  const c = await startFromInput(input);
  if (c.status === "REJECTED") {
    await saveCampaign(c);
    return json(view(c), 422);
  }
  const replies = Array.isArray(input.extra.replies) ? (input.extra.replies as ScriptedReply[]) : [];
  const ordered = replies
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.at_minute ?? a.i * 2 + 3) - (b.r.at_minute ?? b.i * 2 + 3));
  for (const { r, i } of ordered) {
    if (!r.body) continue;
    receiveReply(
      c,
      { body: r.body, invite_id: r.invite_id, creator_id: r.creator_id, from: r.from, subject: r.subject },
      r.at_minute ?? i * 2 + 3,
    );
  }
  if (input.extra.simulate === true) simulateCreators(c);
  if (input.extra.finalize !== false) advance(c, c.options.window_minutes);
  await saveCampaign(c);
  return json(view(c, c.created_at_ms + c.options.window_minutes * 60000));
}
