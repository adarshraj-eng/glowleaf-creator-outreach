// Shared helpers for the API routes: reading a roster from the request, and shaping responses.

import { NextResponse } from "next/server";
import { buildRoster, parseWorkbook, type ParseResult } from "./parse";
import { counts, createCampaign, elapsedMinutes, managerEmailsFrom, rejectCampaign, summaryLines } from "./engine";
import { saveCampaign } from "./store";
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
  return o;
}

const normKey = (k: string) => k.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
const normRows = (rows: unknown): Record<string, string>[] =>
  Array.isArray(rows)
    ? rows.map((r, i) => {
        const o: Record<string, string> = { row: String(i + 2) };
        for (const [k, v] of Object.entries((r ?? {}) as Record<string, unknown>)) o[normKey(k)] = v === null || v === undefined ? "" : String(v);
        return o;
      })
    : [];

export type RosterInput = {
  parsed: ParseResult;
  managerEmails: string[];
  options: Partial<CampaignOptions>;
  extra: Record<string, unknown>;
};

/** Accepts multipart upload (any file field), a raw .xlsx body, or JSON { creators, invitations }. */
export async function readRoster(req: Request): Promise<RosterInput> {
  const ct = req.headers.get("content-type") ?? "";
  const url = new URL(req.url);
  let options: Partial<CampaignOptions> = optionsFrom(url.searchParams);
  let extra: Record<string, unknown> = {};

  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    let file: File | null = null;
    for (const [, v] of form.entries()) if (typeof v !== "string" && !file) file = v as File;
    options = { ...options, ...optionsFrom(form) };
    const rep = form.get("replies");
    if (typeof rep === "string") {
      try { extra.replies = JSON.parse(rep); } catch { /* ignore */ }
    }
    if (form.get("simulate") === "true" || form.get("simulate") === "1") extra.simulate = true;
    if (!file) {
      return {
        parsed: { roster: null, errors: [{ severity: "error", message: "No file was uploaded. Attach the Excel roster as a form file." }], warnings: [] },
        managerEmails: [], options, extra,
      };
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const parsed = await parseWorkbook(buf);
    return { parsed, managerEmails: await managersFromWorkbook(buf), options, extra };
  }

  if (ct.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    options = { ...options, ...optionsFrom(body.options as Record<string, unknown> | undefined) };
    extra = { replies: body.replies, simulate: body.simulate === true, finalize: body.finalize };
    const creators = normRows(body.creators);
    const invitations = normRows(body.invitations);
    const parsed =
      body.creators === undefined && body.invitations === undefined
        ? { roster: null, errors: [{ severity: "error", message: 'Send a JSON body with "creators" and "invitations" arrays, or upload an .xlsx file.' } as Issue], warnings: [] }
        : buildRoster(creators, invitations);
    return { parsed, managerEmails: managerEmailsFrom(invitations), options, extra };
  }

  // Raw spreadsheet bytes
  const buf = Buffer.from(await req.arrayBuffer());
  if (!buf.length) {
    return {
      parsed: { roster: null, errors: [{ severity: "error", message: "The request was empty. Upload the Excel roster." }], warnings: [] },
      managerEmails: [], options, extra,
    };
  }
  return { parsed: await parseWorkbook(buf), managerEmails: await managersFromWorkbook(buf), options, extra };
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
  return c;
}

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
  await saveCampaign(c);
  return json(view(c), status);
}
