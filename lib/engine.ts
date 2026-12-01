// The outreach engine: a small state machine per invitation.
// All hard rules are enforced here in code, not left to a language model:
//   - never offer or agree to more than the creator's approved maximum fee
//   - a deal exists only when a creator clearly says yes to a specific fee
//   - exclusivity / ad reuse / other out-of-brief asks go to the manager, never agreed or refused
//   - one clarifying email, then an unclear reply counts as a no
//   - one reminder, then NO_RESPONSE; nobody who opts out is emailed again
//   - nothing goes to creators when the roster is invalid

import { understand } from "./classify";
import {
  clarifyEmail, confirmEmail, counterAtMaxEmail, escalationEmail, holdEmail, inviteEmail,
  politeNoEmail, reminderEmail, rosterErrorEmail, summaryEmail,
} from "./emails";
import {
  DEFAULT_OPTIONS,
  type Campaign, type CampaignOptions, type Issue, type Message, type MessageKind,
  type Roster, type Status, type Thread, type Understanding,
} from "./types";

export function newId() {
  // Unguessable: campaign ids are the only key to a campaign's API routes.
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return "cmp_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minutes since upload, including any fast-forward. */
export function elapsedMinutes(c: Campaign, nowMs = Date.now()) {
  return Math.max(0, (nowMs - c.created_at_ms) / 60000 + c.skew_minutes);
}

function push(c: Campaign, m: Omit<Message, "id">): Message {
  const msg = { ...m, id: c.next_message_id++ };
  c.messages.push(msg);
  return msg;
}

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A creator who has opted out on any invitation is never emailed again. */
function creatorOptedOut(c: Campaign, email: string) {
  return c.threads.some((t) => t.opted_out && sameEmail(t.creator.email, email));
}

function emailCreator(
  c: Campaign, t: Thread, kind: MessageKind,
  mail: { subject: string; body: string }, atMin: number, fee?: number,
) {
  if (t.opted_out || creatorOptedOut(c, t.creator.email)) return null;
  // Hard guard: no email may ever mention a fee above the approved maximum.
  if (fee !== undefined && fee > t.creator.max_fee) {
    throw new Error(`Refusing to send ${fee} to ${t.creator.creator_id}: above approved maximum ${t.creator.max_fee}`);
  }
  t.last_outbound_at = atMin;
  return push(c, {
    direction: "out", kind, to: t.creator.email, subject: mail.subject, body: mail.body,
    at_minute: atMin, invite_id: t.invite.invite_id, audience: "creator",
  });
}

function emailManager(c: Campaign, t: Thread, kind: MessageKind, mail: { subject: string; body: string }, atMin: number) {
  return push(c, {
    direction: "out", kind, to: t.invite.manager_email, subject: mail.subject, body: mail.body,
    at_minute: atMin, invite_id: t.invite.invite_id, audience: "manager",
  });
}

function close(t: Thread, status: Exclude<Status, "PENDING">, reason: string, atMin: number, fee: number | null = null) {
  t.status = status;
  t.phase = "DONE";
  t.reason = reason;
  t.resolved_at = atMin;
  t.fee = status === "CONFIRMED" ? fee : null;
}

/** Start a campaign from a validated roster: one invite per invitation, all sent at minute 0. */
export function createCampaign(
  roster: Roster, warnings: Issue[] = [], options: Partial<CampaignOptions> = {}, nowMs = Date.now(),
): Campaign {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const byId = new Map(roster.creators.map((cr) => [cr.creator_id.toLowerCase(), cr]));
  const c: Campaign = {
    id: newId(), created_at_ms: nowMs, skew_minutes: 0, options: opts, status: "RUNNING",
    threads: [], messages: [], warnings, errors: [], summary_sent: false, next_message_id: 1,
  };
  for (const inv of roster.invitations) {
    const creator = byId.get(inv.creator_id.toLowerCase())!;
    const t: Thread = {
      invite: inv, creator, status: "PENDING", phase: "INVITED",
      standing_fee: creator.standard_fee, fee: null, clarifications: 0, reminders: 0,
      max_counter_sent: false, opted_out: false, last_outbound_at: 0, reason: null,
      escalation_topics: [], resolved_at: null, last_note: null,
    };
    c.threads.push(t);
  }
  for (const t of c.threads) {
    emailCreator(c, t, "invite", inviteEmail(t.invite, t.creator, t.standing_fee), 0, t.standing_fee);
  }
  return c;
}

/** A roster that failed validation: tell the manager(s) what is wrong, send nothing to creators. */
export function rejectCampaign(errors: Issue[], managerEmails: string[], nowMs = Date.now()): Campaign {
  const c: Campaign = {
    id: newId(), created_at_ms: nowMs, skew_minutes: 0, options: { ...DEFAULT_OPTIONS }, status: "REJECTED",
    threads: [], messages: [], warnings: [], errors, summary_sent: false, next_message_id: 1,
  };
  const mail = rosterErrorEmail(errors.map((e) => e.message));
  for (const to of managerEmails) {
    push(c, { direction: "out", kind: "roster_error", to, subject: mail.subject, body: mail.body, at_minute: 0, audience: "manager" });
  }
  return c;
}

/** Pull plausible manager emails from raw rows so a rejected roster can still be reported to the manager. */
export function managerEmailsFrom(rows: Record<string, unknown>[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    const v = String(r.manager_email ?? "").trim();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out.add(v);
  }
  return [...out];
}

/** Apply timers: reminders, no-response, and the 2-hour window. Call before handling anything at `atMin`. */
export function advance(c: Campaign, atMin: number) {
  if (c.status !== "RUNNING") return;
  const o = c.options;
  for (const t of c.threads) {
    let guard = 0;
    while (t.status === "PENDING" && guard++ < 6) {
      if (t.reminders === 0) {
        const due = Math.min(t.last_outbound_at + o.reminder_after_minutes, o.window_minutes - 1);
        if (due <= atMin) {
          emailCreator(c, t, "reminder", reminderEmail(t.invite, t.creator, t.standing_fee), due, t.standing_fee);
          t.reminders = 1;
          t.last_outbound_at = due;
          continue;
        }
      } else {
        const due = Math.min(t.last_outbound_at + o.final_wait_minutes, o.window_minutes);
        if (due <= atMin) {
          close(t, "NO_RESPONSE", "No reply after one reminder", due);
          continue;
        }
      }
      break;
    }
    if (t.status === "PENDING" && atMin >= o.window_minutes) {
      close(t, "NO_RESPONSE", "Window closed with no reply", o.window_minutes);
    }
  }
  finishIfDone(c);
}

/** When every invitation has an outcome, send the manager their single summary email. */
function finishIfDone(c: Campaign) {
  if (c.status !== "RUNNING" || c.summary_sent) return;
  if (c.threads.some((t) => t.status === "PENDING")) return;
  const at = Math.max(0, ...c.threads.map((t) => t.resolved_at ?? 0));
  const byManager = new Map<string, Thread[]>();
  for (const t of c.threads) {
    const k = t.invite.manager_email.toLowerCase();
    byManager.set(k, [...(byManager.get(k) ?? []), t]);
  }
  for (const [, threads] of byManager) {
    emailManager(c, threads[0], "summary", summaryEmail(threads), at);
    // The summary covers several invitations, so it is not tied to a single invite ID.
    c.messages[c.messages.length - 1].invite_id = undefined;
  }
  c.summary_sent = true;
  c.status = "COMPLETE";
}

export type Reply = { from?: string; subject?: string; body: string; invite_id?: string; creator_id?: string };
export type ReplyResult = { matched: boolean; invite_id?: string; understanding?: Understanding; outcome?: string };

function findThread(c: Campaign, r: Reply): Thread | undefined {
  const wanted = (r.invite_id ?? /\[\s*(INV-[A-Za-z0-9_-]+)\s*\]/i.exec(r.subject ?? "")?.[1] ?? "").toLowerCase();
  if (wanted) {
    const t = c.threads.find((x) => x.invite.invite_id.toLowerCase() === wanted);
    if (t) return t;
  }
  const from = (/<([^>]+)>/.exec(r.from ?? "")?.[1] ?? r.from ?? "").trim().toLowerCase();
  let pool = c.threads;
  if (r.creator_id) pool = pool.filter((x) => x.creator.creator_id.toLowerCase() === r.creator_id!.toLowerCase());
  else if (from) pool = pool.filter((x) => sameEmail(x.creator.email, from));
  else return undefined;
  if (!pool.length) return undefined;
  const open = pool.filter((x) => x.status === "PENDING");
  const candidates = open.length ? open : pool;
  if (candidates.length > 1) {
    const hay = `${r.subject ?? ""} ${r.body}`.toLowerCase();
    const named = candidates.find((x) => hay.includes(x.invite.campaign.toLowerCase()));
    if (named) return named;
  }
  return candidates[0];
}

/** Handle one inbound creator email. */
export function receiveReply(c: Campaign, r: Reply, atMin: number): ReplyResult {
  if (c.status === "REJECTED") return { matched: false, outcome: "Campaign was rejected; nothing was sent." };
  advance(c, atMin);
  const t = findThread(c, r);
  if (!t) return { matched: false, outcome: "No invitation matched this reply (check the invite ID or sender email)." };

  push(c, {
    direction: "in", kind: "inbound", from: r.from ?? t.creator.email,
    subject: r.subject ?? `Re: [${t.invite.invite_id}]`, body: r.body, at_minute: atMin,
    invite_id: t.invite.invite_id, audience: "creator",
  });

  const u = understand(r.body, `${t.invite.deliverables} ${t.invite.campaign}`, {
    standing_fee: t.standing_fee,
    standard_fee: t.creator.standard_fee,
    max_fee: t.creator.max_fee,
  });
  t.last_note = u.note;

  // An out-of-office or other automatic reply is not an answer: the timers keep running.
  if (u.intent === "auto_reply") {
    return { matched: true, invite_id: t.invite.invite_id, understanding: u, outcome: "Automatic reply ignored; still waiting for a real answer." };
  }

  // Opting out always counts, even on a closed thread.
  if (u.intent === "opt_out") {
    for (const x of c.threads) {
      if (sameEmail(x.creator.email, t.creator.email)) {
        x.opted_out = true;
        if (x.status === "PENDING") close(x, "DECLINED", "Asked not to be emailed again", atMin);
      }
    }
    finishIfDone(c);
    return { matched: true, invite_id: t.invite.invite_id, understanding: u, outcome: "Opted out: marked DECLINED, no further email." };
  }

  if (t.status !== "PENDING") {
    return { matched: true, invite_id: t.invite.invite_id, understanding: u, outcome: `Invitation already ${t.status}; reply recorded, no action taken.` };
  }

  const outcome = decide(c, t, u, r.body, atMin);
  finishIfDone(c);
  return { matched: true, invite_id: t.invite.invite_id, understanding: u, outcome };
}

function decide(c: Campaign, t: Thread, u: Understanding, rawBody: string, atMin: number): string {
  const inv = t.invite;
  const cr = t.creator;

  // 1. Anything the brief doesn't cover goes to the manager. Neither agreed nor refused.
  if (u.topics.length && u.intent !== "decline") {
    t.escalation_topics = u.topics;
    emailManager(c, t, "escalation", escalationEmail(t, stripForManager(rawBody)), atMin);
    emailCreator(c, t, "hold", holdEmail(inv, cr, u.topics), atMin);
    close(t, "ESCALATED", `Creator raised ${u.topics.join(", ")}`, atMin);
    return `ESCALATED to ${inv.manager_email}`;
  }

  switch (u.intent) {
    case "decline":
      // After our best offer, any refusal gets the polite no the brief asks for.
      if (t.phase === "COUNTERED") emailCreator(c, t, "polite_no", politeNoEmail(inv, cr), atMin);
      close(t, "DECLINED", "Creator declined", atMin);
      return "DECLINED";

    case "accept": {
      // A clear yes to the fee we currently have on the table (never above the cap).
      const fee = Math.min(t.standing_fee, cr.max_fee);
      return confirm(c, t, fee, atMin);
    }

    case "counter": {
      const ask = u.asked_fee as number;
      if (ask <= cr.max_fee) return confirm(c, t, ask, atMin);
      // Above the approved maximum: come back once with the maximum, then a polite no.
      if (!t.max_counter_sent) {
        t.max_counter_sent = true;
        t.phase = "COUNTERED";
        t.standing_fee = cr.max_fee;
        emailCreator(c, t, "counter", counterAtMaxEmail(inv, cr, cr.max_fee), atMin, cr.max_fee);
        return `Asked above maximum; countered once at ${cr.max_fee}`;
      }
      emailCreator(c, t, "polite_no", politeNoEmail(inv, cr), atMin);
      close(t, "DECLINED", "Still above the approved maximum after one counter", atMin);
      return "DECLINED (still above maximum): polite no sent";
    }

    default: {
      // Still wants more after we came back with the maximum: a polite no.
      if (u.wants_more && t.phase === "COUNTERED") {
        emailCreator(c, t, "polite_no", politeNoEmail(inv, cr), atMin);
        close(t, "DECLINED", "Still wanted more than the approved maximum", atMin);
        return "DECLINED (still wants more after the maximum): polite no sent";
      }
      if (t.clarifications < 1) {
        t.clarifications = 1;
        t.phase = "CLARIFYING";
        emailCreator(c, t, "clarify", clarifyEmail(inv, cr, t.standing_fee), atMin, t.standing_fee);
        return "Unclear: asked once for clarification";
      }
      close(t, "DECLINED", "Still unclear after one clarification, treated as no", atMin);
      return "DECLINED (still unclear after clarification)";
    }
  }
}

function confirm(c: Campaign, t: Thread, fee: number, atMin: number) {
  if (fee > t.creator.max_fee) throw new Error("Fee above approved maximum"); // belt and braces
  emailCreator(c, t, "confirm", confirmEmail(t.invite, t.creator, fee), atMin, fee);
  close(t, "CONFIRMED", `Agreed at ${fee}`, atMin, fee);
  return `CONFIRMED at ${fee}`;
}

function stripForManager(body: string) {
  return body.replace(/\r/g, "").trim().slice(0, 1500);
}

/** Lines of the manager summary, for display. */
export function summaryLines(c: Campaign): string[] {
  return c.threads.map((t) => `${t.invite.invite_id} | ${t.status} | ${t.status === "CONFIRMED" && t.fee !== null ? Math.round(t.fee) : "-"}`);
}

export function counts(c: Campaign) {
  const n = { CONFIRMED: 0, DECLINED: 0, NO_RESPONSE: 0, ESCALATED: 0, PENDING: 0 } as Record<Status, number>;
  let committed = 0;
  for (const t of c.threads) {
    n[t.status]++;
    if (t.status === "CONFIRMED" && t.fee !== null) committed += t.fee;
  }
  return { ...n, committed };
}
