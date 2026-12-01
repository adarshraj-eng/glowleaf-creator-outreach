import { EMPTY_REPLY_MESSAGE, errorResponse, json, notFound, preflight, readReplyRequest, toReply, view } from "@/lib/api";
import { elapsedMinutes, receiveReply } from "@/lib/engine";
import { checkPasscode } from "@/lib/gmail";
import { syncInbox } from "@/lib/mailer";
import { loadCampaign, withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * A creator's email reply.
 * Body (JSON): { body, from?, subject?, invite_id?, creator_id? }. The text may also come as text / message / reply /
 * content / email_body / html; the invite ID as inviteId / invite / id; the sender as sender / email. A raw
 * text/plain body is the reply itself (?invite_id=INV-001&from=... in the query string).
 * Matched by invite_id, then the [INV-xxx] tag in the subject, then the sender's email.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    // On a real-email campaign, only the owner (passcode) may enter a reply by hand.
    if ((await loadCampaign(id))?.options.real_email) {
      const pc = await checkPasscode(req);
      if (!pc.ok) return json({ ok: false, message: pc.message }, pc.status);
    }
    const fields = await readReplyRequest(req);
    const res = await withCampaign(id, async (c) => {
      if (fields.error) return json({ ok: false, message: fields.error }, 400);
      if (!fields.text?.trim()) return json({ ok: false, message: EMPTY_REPLY_MESSAGE }, 400);
      await syncInbox(c, elapsedMinutes(c)); // replies already in Gmail come first
      const result = receiveReply(c, toReply(c, fields, fields.text), elapsedMinutes(c));
      return () => json({ ...view(c), reply_result: result });
    });
    return res ?? notFound();
  } catch (e) {
    return errorResponse(e, "reply");
  }
}
