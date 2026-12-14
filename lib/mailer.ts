// Real email through the brand manager's Gmail (Google OAuth), on top of the simulated outbox.
//
// Every email the engine "sends" is always recorded on the campaign. When a campaign is started with real_email on
// (which needs the SEND_PASSCODE) and a Gmail account is connected, each new outbound email is also sent for real
// from that Gmail to the actual recipient, and creator replies in those Gmail threads are read back automatically.
//
// Safety:
//  - opt-in per campaign behind a passcode; POST /api/run never sends
//  - at most MAX_REAL_PER_CAMPAIGN real emails per campaign; the rest are marked "skipped"
//  - called only while holding the campaign lock (lib/store.ts), with a time budget inside the lock window;
//    anything not sent in time stays pending for the next request
//  - a timeout is "unknown" (it may have been sent) and is never resent; a 429 stops further sends

import { accessToken, getThread, rawMessage, sendEmail } from "./gmail";
import { receiveReply } from "./engine";
import { kvGet, kvSet } from "./store";
import type { Campaign } from "./types";

/** Reserved example/test domains never get real email (they would only bounce). */
export function isTestAddress(email: string | undefined): boolean {
  const domain = (email ?? "").split("@")[1]?.trim().toLowerCase() ?? "";
  return !domain || /(^|\.)(example\.(com|org|net)|test|invalid|localhost|example)$/.test(domain);
}

/** Real emails allowed per day across all campaigns (protects the Gmail account from abuse of the public site). */
export const DAILY_LIMIT = Number(process.env.DAILY_EMAIL_LIMIT ?? 150);
const dayKey = () => `mail-day:${new Date().toISOString().slice(0, 10)}`;

export const MAX_REAL_PER_CAMPAIGN = 30;
const SEND_BUDGET_MS = 3000;
const READ_BUDGET_MS = 2500;

/** Deliver every outbound email on the campaign that has not been handled yet. Never throws. */
export async function deliverPending(c: Campaign, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!c.options.real_email) return;
  const pending = c.messages.filter((m) => m.direction === "out" && !m.delivery);
  if (!pending.length) return;

  let auth: { token: string; email: string } | null = null;
  try {
    auth = await accessToken(fetchImpl);
  } catch (err) {
    console.error(`[mailer] ${c.id}: could not get a Gmail access token`, err instanceof Error ? err.message : err);
    // Revoked access is permanent: say so on every waiting email. A network hiccup stays pending for the next request.
    if ((err as { permanent?: boolean }).permanent) {
      for (const m of pending) m.delivery = { status: "failed", error: "Gmail access was revoked; reconnect Gmail" };
    }
    return;
  }
  if (!auth) {
    for (const m of pending) m.delivery = { status: "skipped", error: "No Gmail account is connected" };
    return;
  }

  const used = c.messages.filter((m) => m.delivery && m.delivery.status !== "skipped").length;
  const room = Math.max(0, MAX_REAL_PER_CAMPAIGN - used);
  for (const m of pending.slice(room)) m.delivery = { status: "skipped", error: `Real-email limit of ${MAX_REAL_PER_CAMPAIGN} per campaign reached` };

  let sentToday = Number((await kvGet(dayKey())) ?? 0);
  const started = Date.now();
  for (const m of pending.slice(0, room)) {
    if (Date.now() - started > SEND_BUDGET_MS) break; // the rest go out on the next request
    if (!m.to || isTestAddress(m.to)) {
      m.delivery = { status: "skipped", error: "Test address (example.com etc.): shown here, not emailed" };
      continue;
    }
    if (sentToday >= DAILY_LIMIT) {
      m.delivery = { status: "skipped", error: "Daily real-email limit reached" };
      continue;
    }
    try {
      const sent = await sendEmail(auth.token, rawMessage(auth.email, m.to, m.subject, m.body), fetchImpl);
      m.delivery = { status: "sent", id: sent.id, thread_id: sent.threadId };
      sentToday++;
      await kvSet(dayKey(), String(sentToday), 2 * 86400);
    } catch (err) {
      const e = err as Error & { status?: number; name?: string };
      if (e.name === "TimeoutError" || e.name === "AbortError" || /timed? ?out|aborted/i.test(e.message)) {
        m.delivery = { status: "unknown", error: "No answer from Gmail in time; the email may have been sent" };
      } else {
        // Gmail's per-minute quota is temporary: leave the email pending so the next request (or the 5-minute
        // heartbeat) sends it. Anything else is a real refusal.
        const rateLimited = e.status === 429 || /quota|rate ?limit|too many/i.test(e.message);
        if (rateLimited) {
          console.error(`[mailer] ${c.id}: Gmail rate limit; will retry`, e.message);
          break;
        }
        m.delivery = { status: "failed", error: "Gmail refused the email" };
      }
      console.error(`[mailer] ${c.id}: Gmail send failed`, e.message);
    }
  }
}

/**
 * Read creator replies from the Gmail threads of the emails we sent, and feed each new one to the engine.
 * Returns how many replies were processed. Never throws.
 */
export async function syncInbox(c: Campaign, atMin: number, fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!c.options.real_email || c.status === "REJECTED") return 0;
  const threads = new Map<string, { inviteId: string; email: string }>(); // thread id -> invite and its creator
  for (const m of c.messages) {
    if (m.direction === "out" && m.audience === "creator" && m.invite_id && m.to && m.delivery?.thread_id) {
      threads.set(m.delivery.thread_id, { inviteId: m.invite_id, email: m.to.toLowerCase() });
    }
  }
  if (!threads.size) return 0;
  let auth: { token: string; email: string } | null = null;
  try {
    auth = await accessToken(fetchImpl);
  } catch {
    return 0;
  }
  if (!auth) return 0;
  const seen = new Set(c.gmail_seen ?? []);
  for (const m of c.messages) if (m.delivery?.id) seen.add(m.delivery.id);
  const fresh: { inviteId: string; g: Awaited<ReturnType<typeof getThread>>[number] }[] = [];
  const started = Date.now();
  for (const [threadId, t] of [...threads].slice(0, 30)) {
    if (Date.now() - started > READ_BUDGET_MS) break;
    try {
      for (const g of await getThread(auth.token, threadId, fetchImpl)) {
        if (seen.has(g.id)) continue;
        seen.add(g.id);
        if (g.labelIds?.includes("SENT") || g.labelIds?.includes("DRAFT")) continue; // our own emails
        // Only the invited creator can answer for their invitation: not bounces, not third parties.
        const sender = (/<([^>]+)>/.exec(g.from)?.[1] ?? g.from).trim().toLowerCase();
        if (/^(?:mailer-daemon|postmaster)@/.test(sender) || g.contentType.includes("report")) continue;
        // "you+riya@gmail.com" is the same mailbox as "you@gmail.com" (replies come from the plain address).
        const mailbox = (e: string) => e.replace(/\+[^@]*@/, "@");
        if (mailbox(sender) !== mailbox(t.email)) {
          console.warn(`[mailer] ${c.id}: ignored a message in ${t.inviteId}'s thread from someone other than the creator`);
          continue;
        }
        if (!g.text.trim()) continue;
        fresh.push({ inviteId: t.inviteId, g });
      }
    } catch (err) {
      console.error(`[mailer] ${c.id}: Gmail read failed for a thread`, err instanceof Error ? err.message : err);
    }
  }
  // Apply replies in the order they arrived, each at its own minute, so the timers never run past a reply that was
  // already waiting in Gmail (no reminder or NO_RESPONSE for a creator who had answered).
  fresh.sort((a, b) => a.g.internalDate - b.g.internalDate);
  for (const { inviteId, g } of fresh) {
    const arrived = g.internalDate ? (g.internalDate - c.created_at_ms) / 60000 + c.skew_minutes : atMin;
    receiveReply(c, { invite_id: inviteId, from: g.from, subject: g.subject, body: g.text }, Math.max(0, Math.min(atMin, arrived)));
  }
  c.gmail_seen = [...seen].slice(-500);
  return fresh.length;
}

/** True when the campaign really emails at least one creator (not only example.com-style test addresses). */
export function hasRealRecipients(c: Campaign | null): boolean {
  return Boolean(c?.options.real_email && c.threads.some((t) => !isTestAddress(t.creator.email)));
}
