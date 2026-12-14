// Shared helpers for the API routes: reading a roster or a reply from the request, shaping responses, and turning
// any failure into a JSON error body (never an empty 500).

import { NextResponse } from "next/server";
import { buildRoster, parseWorkbook, type ParseResult } from "./parse";
import {
  counts, createCampaign, elapsedMinutes, managerEmailsFrom, rejectCampaign, summaryLines, type Reply,
} from "./engine";
import { deliverPending } from "./mailer";
import { getConnection } from "./gmail";
import { saveCampaign, trackRunning } from "./store";
import type { Campaign, CampaignOptions, Issue } from "./types";

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { ...CORS, "Cache-Control": "no-store" } });
}

export const preflight = () => new NextResponse(null, { status: 204, headers: CORS });

export const notFound = () => json({ ok: false, message: "Campaign not found (it may have expired)." }, 404);

/** An error the client should see with a 4xx status. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Catch-all for route handlers: always a JSON body with ok:false, never an empty response. */
export function errorResponse(e: unknown, where = "request") {
  if (e instanceof HttpError) return json({ ok: false, message: e.message }, e.status);
  if (e instanceof SyntaxError) return json({ ok: false, message: `The request could not be read: ${e.message}` }, 400);
  console.error(`[api] ${where} failed:`, e);
  const detail = e instanceof Error && e.message ? ` (${e.message})` : "";
  return json({ ok: false, message: `Something went wrong while handling this ${where}${detail}. Please try again.` }, 500);
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export function optionsFrom(src: Record<string, unknown> | URLSearchParams | FormData | undefined): Partial<CampaignOptions> {
  if (!src) return {};
  const get = (k: string) => (src instanceof URLSearchParams || src instanceof FormData ? src.get(k) : (src as Record<string, unknown>)[k]);
  const o: Partial<CampaignOptions> = {};
  const r = num(get("reminder_after_minutes"));
  const f = num(get("final_wait_minutes"));
  const w = num(get("window_minutes"));
  if (r) o.reminder_after_minutes = r;
  if (f) o.final_wait_minutes = f;
  if (w) o.window_minutes = w;
  const real = get("real_email");
  if (real === true || real === 1 || (typeof real === "string" && /^(?:true|1|on|yes)$/i.test(real.trim()))) o.real_email = true;
  return o;
}

const normKey = (k: string) => k.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
const normRows = (rows: unknown): Record<string, string>[] =>
  Array.isArray(rows)
    ? rows.map((r, i) => {
        const o: Record<string, string> = { row: String(i + 2) };
        for (const [k, v] of Object.entries(isObj(r) ? r : {})) o[normKey(k)] = v === null || v === undefined ? "" : String(v);
        return o;
      })
    : [];

/** "inviteId", "Invite-ID", "INVITE_ID" -> "invite_id". */
const snake = (k: string) =>
  k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const truthy = (v: unknown) => v === true || v === 1 || v === "true" || v === "1";

const looksJson = (s: string) => /^\s*[{[]/.test(s);

function tryJson(s: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
}

const rosterError = (message: string): ParseResult => ({ roster: null, errors: [{ severity: "error", message } as Issue], warnings: [] });

export type RosterInput = {
  parsed: ParseResult;
  managerEmails: string[];
  options: Partial<CampaignOptions>;
  extra: Record<string, unknown>;
};

/**
 * Accepts multipart upload (any file field), a raw .xlsx body, or JSON { creators, invitations } (also when the JSON
 * is sent without a JSON content type, e.g. `curl -d`). A body that cannot be parsed at all throws HttpError(400);
 * a parseable body that is not a usable roster comes back as a roster error (the route answers 422).
 */
export async function readRoster(req: Request): Promise<RosterInput> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  const options: Partial<CampaignOptions> = optionsFrom(new URL(req.url).searchParams);

  if (ct.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw new HttpError(
        400,
        "The upload could not be read as multipart/form-data. Attach the Excel roster as a form file, or send JSON { \"creators\": [...], \"invitations\": [...] }.",
      );
    }
    let file: File | null = null;
    for (const [, v] of form.entries()) if (typeof v !== "string" && !file) file = v as File;
    const formOptions = { ...options, ...optionsFrom(form) };
    const extra: Record<string, unknown> = {};
    const rep = form.get("replies");
    if (typeof rep === "string") {
      const r = tryJson(rep);
      if (r.ok) extra.replies = r.value;
    }
    if (truthy(form.get("simulate"))) extra.simulate = true;
    if (form.get("finalize") === "false") extra.finalize = false;
    if (!file) {
      return {
        parsed: rosterError("No file was uploaded. Attach the Excel roster as a form file."),
        managerEmails: [], options: formOptions, extra,
      };
    }
    return fromWorkbook(Buffer.from(await file.arrayBuffer()), formOptions, extra);
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(await req.arrayBuffer());
  } catch {
    throw new HttpError(400, "The request body could not be read.");
  }
  const text =
    ct.includes("json") || looksJson(buf.subarray(0, 64).toString("utf8")) ? buf.toString("utf8").replace(/^﻿/, "") : null;

  if (ct.includes("json")) {
    if (!text?.trim()) {
      return { parsed: rosterError('The request was empty. Send a JSON body with "creators" and "invitations" arrays, or upload an .xlsx file.'), managerEmails: [], options, extra: {} };
    }
    const r = tryJson(text);
    if (!r.ok) throw new HttpError(400, 'The request body is not valid JSON. Send { "creators": [...], "invitations": [...] }.');
    return fromJson(r.value, options);
  }

  if (!buf.length) {
    return { parsed: rosterError("The request was empty. Upload the Excel roster."), managerEmails: [], options, extra: {} };
  }
  // JSON sent without a JSON content type (form-urlencoded / text/plain clients).
  if (text !== null) {
    const r = tryJson(text);
    if (r.ok) return fromJson(r.value, options);
  }
  // Raw spreadsheet bytes
  return fromWorkbook(buf, options, {});
}

function fromJson(raw: unknown, base: Partial<CampaignOptions>): RosterInput {
  const body = isObj(raw) ? raw : {};
  const options = { ...base, ...optionsFrom(body), ...optionsFrom(isObj(body.options) ? body.options : undefined) };
  let replies = body.replies;
  if (typeof replies === "string") {
    const r = tryJson(replies);
    if (r.ok) replies = r.value;
  }
  const extra: Record<string, unknown> = {
    replies,
    simulate: truthy(body.simulate),
    finalize: body.finalize === false || body.finalize === "false" ? false : undefined,
  };
  if (body.creators === undefined && body.invitations === undefined) {
    const message = isObj(raw)
      ? 'Send a JSON body with "creators" and "invitations" arrays, or upload an .xlsx file.'
      : 'The JSON body must be an object like { "creators": [...], "invitations": [...] }, or upload an .xlsx file.';
    return { parsed: rosterError(message), managerEmails: [], options, extra };
  }
  const creators = normRows(body.creators);
  const invitations = normRows(body.invitations);
  return { parsed: buildRoster(creators, invitations), managerEmails: managerEmailsFrom(invitations), options, extra };
}

async function fromWorkbook(buf: Buffer, options: Partial<CampaignOptions>, extra: Record<string, unknown>): Promise<RosterInput> {
  let parsed: ParseResult;
  try {
    parsed = await parseWorkbook(buf);
  } catch {
    parsed = rosterError("The file could not be read. Please upload an Excel (.xlsx) roster using the template.");
  }
  return { parsed, managerEmails: await managersFromWorkbook(buf), options, extra };
}

/** Best-effort: find manager emails in a workbook even when it failed validation, so the manager can be told. */
async function managersFromWorkbook(buf: Buffer): Promise<string[]> {
  try {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets.find((w) => /^invit/i.test(w.name.trim()));
    if (!ws) return [];
    const head: Record<number, string> = {};
    ws.getRow(1).eachCell((c, i) => (head[i] = normKey(String(c.text ?? ""))));
    const col = Object.entries(head).find(([, h]) => /manager|report_to/.test(h))?.[0];
    if (!col) return [];
    const rows: Record<string, unknown>[] = [];
    ws.eachRow((r, n) => {
      if (n > 1) rows.push({ manager_email: String(r.getCell(Number(col)).text ?? "") });
    });
    return managerEmailsFrom(rows);
  } catch {
    return [];
  }
}

/** Validate, then either start the campaign or reject it (telling the manager, never the creators). */
export async function startFromInput(input: RosterInput): Promise<Campaign> {
  const { parsed, managerEmails, options } = input;
  const c = parsed.roster
    ? createCampaign(parsed.roster, parsed.warnings, options)
    : rejectCampaign(parsed.errors, managerEmails);
  // With a Gmail account connected, every roster uploaded here sends real email (reserved test addresses such as
  // example.com stay simulated). POST /api/run turns this off again: one-shot test runs never send.
  if (await getConnection().catch(() => null)) {
    c.options.real_email = true;
    if (c.status === "RUNNING") await trackRunning(c.id).catch(() => {});
  }
  return c;
}

// ---------------------------------------------------------------------------------------------------------------
// Request bodies for the reply and tick endpoints

export type Body =
  | { kind: "empty" }
  | { kind: "json"; value: unknown }
  | { kind: "fields"; value: Record<string, string> }
  | { kind: "text"; text: string; html: boolean }
  | { kind: "invalid"; message: string };

/** Read any request body without throwing: JSON, multipart / urlencoded form fields, or plain text / HTML. */
export async function readBody(req: Request): Promise<Body> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    try {
      const form = await req.formData();
      const value: Record<string, string> = {};
      for (const [k, v] of form.entries()) if (typeof v === "string" && !(k in value)) value[k] = v;
      return { kind: "fields", value };
    } catch {
      return { kind: "invalid", message: "The multipart/form-data body could not be read. Send JSON instead." };
    }
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { kind: "invalid", message: "The request body could not be read." };
  }
  const t = text.trim();
  if (!t) return { kind: "empty" };
  if (ct.includes("json") || looksJson(t)) {
    const r = tryJson(t);
    if (r.ok) return { kind: "json", value: r.value };
    if (looksJson(t)) return { kind: "invalid", message: "The request body is not valid JSON." };
  }
  if (ct.includes("x-www-form-urlencoded") && /^[^=&\s]+=/.test(t)) {
    return { kind: "fields", value: Object.fromEntries(new URLSearchParams(t)) };
  }
  return { kind: "text", text, html: ct.includes("html") || looksHtml(t) };
}

const looksHtml = (s: string) => /<\/?(html|body|div|p|br|span|blockquote|table|td|font|b|i|strong|em)\b[^>]*>/i.test(s);

export function stripHtml(s: string): string {
  return s
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n[\s]*/g, "\n")
    .trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Replies: be liberal in the keys we accept, since callers name things differently.

const TEXT_KEYS = [
  "body", "text", "message", "reply", "content", "email_body",
  "body_plain", "text_body", "plain", "plain_text", "stripped_text", "stripped_text_reply", "reply_text", "message_body",
  "html", "body_html", "html_body",
];
const INVITE_KEYS = [
  "invite_id", "invite", "invitation_id", "invitation", "inv_id", "inv", "invite_ref", "invite_code",
  "id", "thread_id", "reference", "ref",
];
const FROM_KEYS = ["from", "sender", "email", "from_email", "sender_email", "from_address", "sender_address", "creator_email", "reply_from"];
const SUBJECT_KEYS = ["subject", "subject_line", "title"];
const CREATOR_KEYS = ["creator_id", "creator", "creator_code"];
const NESTED_KEYS = ["message", "reply", "email", "data", "payload", "content", "body"];

type Fields = Map<string, unknown>;

function fieldsOf(o: Record<string, unknown>): Fields {
  const m: Fields = new Map();
  for (const [k, v] of Object.entries(o)) {
    const n = snake(k);
    if (!m.has(n)) m.set(n, v);
  }
  return m;
}

const nested = (m: Fields): Fields[] => NESTED_KEYS.map((k) => m.get(k)).filter(isObj).map(fieldsOf);

function pickText(m: Fields, depth = 0): string | undefined {
  for (const k of TEXT_KEYS) {
    const v = m.get(k);
    if (typeof v !== "string") continue;
    const t = k.includes("html") || looksHtml(v) ? stripHtml(v) : v;
    if (t.trim()) return t;
  }
  if (depth < 1) for (const n of nested(m)) {
    const t = pickText(n, depth + 1);
    if (t) return t;
  }
  return undefined;
}

function pickStrings(m: Fields, keys: string[], depth = 0): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const v = m.get(k);
    if ((typeof v === "string" && v.trim()) || (typeof v === "number" && Number.isFinite(v))) out.push(String(v).trim());
  }
  if (depth < 1) for (const n of nested(m)) out.push(...pickStrings(n, keys, depth + 1));
  return out;
}

function addressOf(v: unknown, depth = 0): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (depth > 2) return undefined;
  if (Array.isArray(v)) return addressOf(v[0], depth + 1);
  if (isObj(v)) {
    const m = fieldsOf(v);
    for (const k of ["email", "address", "from", "value", "sender"]) {
      const a = addressOf(m.get(k), depth + 1);
      if (a) return a;
    }
  }
  return undefined;
}

function pickAddress(m: Fields, depth = 0): string | undefined {
  for (const k of FROM_KEYS) {
    const a = addressOf(m.get(k));
    if (a) return a;
  }
  if (depth < 1) for (const n of nested(m)) {
    const a = pickAddress(n, depth + 1);
    if (a) return a;
  }
  return undefined;
}

/** What a reply payload says, before it is matched to a campaign. */
export type ReplyFields = {
  text?: string;
  inviteIds: string[];
  creatorIds: string[];
  from?: string;
  subject?: string;
  /** Set when the request body itself could not be read. */
  error?: string;
};

/**
 * Pull a reply out of any object: text from body / text / message / reply / content / email_body / html (tags
 * stripped), invite ID from invite_id / inviteId / invite / id-like keys, sender from from / sender / email.
 */
export function replyFields(raw: unknown): ReplyFields {
  if (typeof raw === "string") return { text: raw.trim() ? raw : undefined, inviteIds: [], creatorIds: [] };
  if (!isObj(raw)) return { inviteIds: [], creatorIds: [] };
  const m = fieldsOf(raw);
  return {
    text: pickText(m),
    inviteIds: pickStrings(m, INVITE_KEYS),
    creatorIds: pickStrings(m, CREATOR_KEYS),
    from: pickAddress(m),
    subject: pickStrings(m, SUBJECT_KEYS)[0],
  };
}

/** Reply fields from a request: JSON, form fields or a raw text/plain (or HTML) body, plus ?invite_id=&from= etc. */
export async function readReplyRequest(req: Request): Promise<ReplyFields> {
  const body = await readBody(req);
  let src: unknown = {};
  let error: string | undefined;
  switch (body.kind) {
    case "json": {
      const v = body.value;
      src = Array.isArray(v) ? (v.find(isObj) ?? v.find((x) => typeof x === "string") ?? {}) : v;
      break;
    }
    case "fields":
      src = body.value;
      break;
    case "text":
      src = { body: body.html ? stripHtml(body.text) : body.text };
      break;
    case "invalid":
      error = body.message;
      break;
  }
  const a = replyFields(src);
  const q = replyFields(Object.fromEntries(new URL(req.url).searchParams));
  return {
    text: a.text ?? q.text,
    inviteIds: [...a.inviteIds, ...q.inviteIds],
    creatorIds: [...a.creatorIds, ...q.creatorIds],
    from: a.from ?? q.from,
    subject: a.subject ?? q.subject,
    error,
  };
}

export const EMPTY_REPLY_MESSAGE =
  'The reply has no text. Send JSON like { "invite_id": "INV-001", "body": "Yes, happy to do it" }, or the reply itself as a text/plain body (with ?invite_id=INV-001).';

const TAG = /\[\s*(INV-[A-Za-z0-9_-]+)\s*\]/i;

/**
 * Turn reply fields into an engine Reply for this campaign. Only IDs that exist in the campaign are passed on, so a
 * wrong or unrelated ID never stops the engine from matching by the subject tag or the sender's email.
 */
export function toReply(c: Campaign, f: ReplyFields, text: string): Reply {
  const invites = new Map(c.threads.map((t) => [t.invite.invite_id.trim().toLowerCase(), t.invite.invite_id]));
  const creators = new Map(c.threads.map((t) => [t.creator.creator_id.trim().toLowerCase(), t.creator.creator_id]));
  const known = (ids: string[], map: Map<string, string>) => {
    for (const id of ids) {
      const hit = map.get(id.toLowerCase()) ?? map.get((TAG.exec(id)?.[1] ?? "").toLowerCase());
      if (hit) return hit;
    }
    return undefined;
  };
  let invite_id = known(f.inviteIds, invites);
  // No usable ID and no [INV-xxx] in the subject: try a tag quoted in the reply text (e.g. "Re: [INV-001]").
  if (!invite_id && !TAG.test(f.subject ?? "")) invite_id = known([TAG.exec(text)?.[1] ?? ""], invites);
  return {
    body: text,
    invite_id,
    creator_id: known(f.creatorIds, creators),
    from: f.from,
    subject: f.subject,
  };
}

/** Scripted replies for POST /api/run. Entries that are not objects (or strings) or have no text are skipped. */
export function scriptedReplies(raw: unknown, c: Campaign) {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (isObj(raw)) {
    // A single reply object, or a map { "INV-001": "Yes", "INV-002": { body: "No" } }.
    list = pickText(fieldsOf(raw))
      ? [raw]
      : Object.entries(raw).map(([k, v]) => (typeof v === "string" ? { invite_id: k, body: v } : isObj(v) ? { invite_id: k, ...v } : v));
  }
  const items: { reply: Reply; at: number; index: number }[] = [];
  const skipped: { index: number; reason: string }[] = [];
  list.forEach((entry, index) => {
    const fallbackAt = index * 2 + 3;
    if (typeof entry === "string") {
      // A bare string is the reply to the invitation in the same position on the roster.
      const t = c.threads[index];
      if (!entry.trim()) skipped.push({ index, reason: "Reply text is empty." });
      else if (!t) skipped.push({ index, reason: "A bare-text reply has no invitation at this position; send { invite_id, body }." });
      else items.push({ reply: { body: entry, invite_id: t.invite.invite_id }, at: fallbackAt, index });
      return;
    }
    if (!isObj(entry)) {
      skipped.push({ index, reason: "Reply is not an object like { invite_id, body }." });
      return;
    }
    const f = replyFields(entry);
    if (!f.text) {
      skipped.push({ index, reason: "Reply has no text (body must be a non-empty string)." });
      return;
    }
    items.push({ reply: toReply(c, f, f.text), at: atMinute(entry) ?? fallbackAt, index });
  });
  items.sort((a, b) => a.at - b.at || a.index - b.index);
  return { items, skipped };
}

function atMinute(o: Record<string, unknown>): number | undefined {
  const m = fieldsOf(o);
  for (const k of ["at_minute", "minute", "at", "at_minutes", "after_minutes"]) {
    const v = m.get(k);
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
}

/** Minutes to fast-forward for POST /tick: { minutes }, a bare number, ?minutes=, or nothing (30). */
export async function readTickMinutes(req: Request): Promise<{ minutes: number } | { error: string }> {
  const DEFAULT = 30;
  const clamp = (v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.min(n, 24 * 60) : DEFAULT;
  };
  const query = new URL(req.url).searchParams.get("minutes");
  const body = await readBody(req);
  const usage = 'Send JSON like { "minutes": 30 } (or no body for 30 minutes).';
  switch (body.kind) {
    case "empty":
      return { minutes: clamp(query) };
    case "invalid":
      return { error: `${body.message} ${usage}` };
    case "fields":
      return { minutes: clamp(body.value.minutes ?? query) };
    case "text":
      return /^\s*\d+(\.\d+)?\s*$/.test(body.text) ? { minutes: clamp(body.text) } : { error: `The body is not a number of minutes. ${usage}` };
    case "json": {
      const v = body.value;
      if (typeof v === "number" || typeof v === "string") return { minutes: clamp(v) };
      if (isObj(v)) {
        const m = fieldsOf(v);
        return { minutes: clamp(m.get("minutes") ?? m.get("mins") ?? m.get("minute") ?? query) };
      }
      return { error: `The JSON body must be an object. ${usage}` };
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------

export function view(c: Campaign, nowMs = Date.now()) {
  const elapsed = Math.round(elapsedMinutes(c, nowMs) * 10) / 10;
  const out = c.messages.filter((m) => m.direction === "out");
  return {
    campaign_id: c.id,
    status: c.status,
    elapsed_minutes: elapsed,
    options: c.options,
    counts: counts(c),
    summary_lines: c.status === "REJECTED" ? [] : summaryLines(c),
    summary_email: c.messages.find((m) => m.kind === "summary") ?? null,
    threads: c.threads.map((t) => ({
      invite_id: t.invite.invite_id,
      creator_id: t.creator.creator_id,
      creator_name: t.creator.name,
      creator_email: t.creator.email,
      campaign: t.invite.campaign,
      status: t.status,
      phase: t.phase,
      fee: t.fee,
      standard_fee: t.creator.standard_fee,
      max_fee: t.creator.max_fee,
      standing_fee: t.standing_fee,
      reminders: t.reminders,
      clarifications: t.clarifications,
      reason: t.reason,
      last_note: t.last_note,
      escalation_topics: t.escalation_topics,
    })),
    emails_to_creators: out.filter((m) => m.audience === "creator"),
    emails_to_manager: out.filter((m) => m.audience === "manager"),
    messages: c.messages,
    warnings: c.warnings,
    errors: c.errors,
    ...(c.status === "REJECTED"
      ? { ok: false, message: "The roster has problems. The manager was told what to fix and nothing was sent to any creator." }
      : { ok: true }),
  };
}

export async function persistAndRespond(c: Campaign, status = 200) {
  await deliverPending(c);
  await saveCampaign(c);
  return json(view(c), status);
}
