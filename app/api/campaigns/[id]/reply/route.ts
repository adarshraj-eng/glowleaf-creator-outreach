import { json, preflight, view } from "@/lib/api";
import { elapsedMinutes, receiveReply, type Reply } from "@/lib/engine";
import { loadCampaign, saveCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * A creator's email reply.
 * Body (JSON): { body, from?, subject?, invite_id?, creator_id? }
 * Matched by invite_id, then the [INV-xxx] tag in the subject, then the sender's email.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await loadCampaign(id);
  if (!c) return json({ ok: false, message: "Campaign not found (it may have expired)." }, 404);
  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const body = typeof raw?.body === "string" ? raw.body : typeof raw?.text === "string" ? raw.text : "";
  if (!raw || !body) return json({ ok: false, message: 'Send JSON like { "invite_id": "INV-001", "body": "Yes!" }.' }, 400);
  const reply: Reply = {
    body,
    from: typeof raw.from === "string" ? raw.from : undefined,
    subject: typeof raw.subject === "string" ? raw.subject : undefined,
    invite_id: typeof raw.invite_id === "string" ? raw.invite_id : undefined,
    creator_id: typeof raw.creator_id === "string" ? raw.creator_id : undefined,
  };
  const result = receiveReply(c, reply, elapsedMinutes(c));
  await saveCampaign(c);
  return json({ ...view(c), reply_result: result });
}
