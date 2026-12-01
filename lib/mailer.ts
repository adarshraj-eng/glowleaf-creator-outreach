// Real email delivery through Resend (https://resend.com), on top of the simulated outbox.
//
// Every email the engine "sends" is always recorded on the campaign. When a campaign is started with
// real_email on AND the server has RESEND_API_KEY set, each new outbound email is also delivered for real.
//
// Without a verified domain, Resend only delivers to the account owner's own address, so every real email
// goes to EMAIL_TEST_RECIPIENT, with the creator or manager it was meant for shown at the top. That address is
// never stored on the campaign or returned by the API.
//
// Safety:
//  - opt-in per campaign; POST /api/run never sends (protects the ~100/day free quota during automated tests)
//  - at most MAX_REAL_PER_CAMPAIGN real emails per campaign; the rest are marked "skipped"
//  - an Idempotency-Key per batch (campaign + message ids), so a repeat of the same batch is dropped by Resend
//  - called only while holding the campaign lock (lib/store.ts), with a timeout well inside the lock budget
//  - a timeout or network error is "unknown" (it may have been sent), never retried; a 429 stops further sends
//
// Env: RESEND_API_KEY (required), EMAIL_TEST_RECIPIENT (required without a domain),
//      EMAIL_FROM (optional, default "Glowleaf Outreach <onboarding@resend.dev>").

import type { Campaign, Message } from "./types";

const RESEND_BATCH = "https://api.resend.com/emails/batch";
const TIMEOUT_MS = 4000;
export const MAX_REAL_PER_CAMPAIGN = 30;

export function emailConfig(): { key: string; to: string; from: string } | null {
  const key = process.env.RESEND_API_KEY?.trim();
  const to = process.env.EMAIL_TEST_RECIPIENT?.trim();
  if (!key || !to) return null;
  return { key, to, from: process.env.EMAIL_FROM?.trim() || "Glowleaf Outreach <onboarding@resend.dev>" };
}

/** "resend" when real delivery is available on this server, else "simulated". Shown by GET /api/health. */
export function emailMode(): "resend" | "simulated" {
  return emailConfig() ? "resend" : "simulated";
}

function render(m: Message): string {
  const who = m.audience === "manager" ? "the brand manager" : "the creator";
  return [
    `[Demo delivery: this email was written for ${who}, ${m.to}. Without a verified domain, Resend only delivers to this test inbox.]`,
    ``,
    m.body,
  ].join("\n");
}

/**
 * Deliver every outbound email on the campaign that has not been handled yet.
 * Never throws: the outcome is recorded on each message (delivery.status) and the campaign carries on.
 */
export async function deliverPending(c: Campaign, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!c.options.real_email) return;
  const pending = c.messages.filter((m) => m.direction === "out" && !m.delivery);
  if (!pending.length) return;
  const cfg = emailConfig();
  if (!cfg) {
    for (const m of pending) m.delivery = { status: "skipped", error: "Real email is not configured on the server" };
    return;
  }
  const used = c.messages.filter((m) => m.delivery && m.delivery.status !== "skipped").length;
  const room = Math.max(0, MAX_REAL_PER_CAMPAIGN - used);
  const batch = pending.slice(0, room);
  for (const m of pending.slice(room)) m.delivery = { status: "skipped", error: `Real-email limit of ${MAX_REAL_PER_CAMPAIGN} per campaign reached` };
  if (!batch.length) return;

  const payload = batch.map((m) => ({ from: cfg.from, to: [cfg.to], subject: m.subject, text: render(m) }));
  try {
    const res = await fetchImpl(RESEND_BATCH, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `${c.id}-${batch.map((m) => m.id).join(".")}`.slice(0, 256),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as { data?: { id?: string }[]; message?: string } | null;
    if (!res.ok || !data || !Array.isArray(data.data)) {
      const why = res.status === 429 ? "Resend rate limit or daily quota reached" : `Resend rejected the email (HTTP ${res.status})`;
      for (const m of batch) m.delivery = { status: "failed", error: why };
      console.error(`[mailer] ${c.id}: ${why}${data?.message ? `: ${data.message}` : ""}`);
      return;
    }
    batch.forEach((m, j) => (m.delivery = { status: "sent", id: data.data?.[j]?.id }));
  } catch (err) {
    // The request may have reached Resend before the timeout, so the outcome is unknown; never resend blindly.
    for (const m of batch) m.delivery = { status: "unknown", error: "No answer from Resend in time; the email may have been sent" };
    console.error(`[mailer] ${c.id}: Resend request failed`, err instanceof Error ? err.message : err);
  }
}
