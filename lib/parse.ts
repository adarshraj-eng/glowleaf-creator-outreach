// Reads the roster workbook (Creators + Invitations sheets) and checks it makes sense.
// If anything is wrong the caller reports it to the manager and sends nothing to creators.

import ExcelJS from "exceljs";
import type { Creator, Invitation, Issue, Roster } from "./types";

const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;

const CREATOR_COLS = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"] as const;
const INVITE_COLS = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"] as const;

const ALIASES: Record<string, string> = {
  id: "creator_id", creatorid: "creator_id", creator: "creator_id", creator_name: "name",
  email_address: "email", mail: "email", e_mail: "email",
  standard: "standard_fee", standardfee: "standard_fee", std_fee: "standard_fee", fee: "standard_fee", base_fee: "standard_fee",
  max: "max_fee", maximum_fee: "max_fee", maxfee: "max_fee", max_approved_fee: "max_fee", approved_max_fee: "max_fee", approved_fee: "max_fee",
  inviteid: "invite_id", invitation_id: "invite_id", invite: "invite_id", invitation: "invite_id",
  campaign_product: "campaign", campaign_and_product: "campaign", product: "campaign", campaign_name: "campaign",
  deliverable: "deliverables", expected_deliverables: "deliverables",
  deadline: "post_deadline", posting_deadline: "post_deadline", post_by: "post_deadline", due_date: "post_deadline",
  manager: "manager_email", manager_mail: "manager_email", report_to: "manager_email", brand_manager_email: "manager_email",
};

const norm = (h: unknown) => {
  const k = String(h ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return ALIASES[k] ?? k;
};

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("").trim();
    if (typeof o.text === "string") return o.text.trim().replace(/^mailto:/i, "");
    if (o.result !== undefined) return cellText(o.result as ExcelJS.CellValue);
    if (typeof o.hyperlink === "string") return o.hyperlink.replace(/^mailto:/i, "");
    return "";
  }
  return String(v).trim();
}

type Row = { row: number; v: Record<string, string> };

function readSheet(ws: ExcelJS.Worksheet): { headers: string[]; rows: Row[] } {
  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = norm(cellText(cell.value));
  });
  const rows: Row[] = [];
  ws.eachRow({ includeEmpty: false }, (r, rowNumber) => {
    if (rowNumber === 1) return;
    const v: Record<string, string> = {};
    let any = false;
    headers.forEach((h, col) => {
      if (!h) return;
      const t = cellText(r.getCell(col).value);
      if (t) any = true;
      v[h] = t;
    });
    if (any) rows.push({ row: rowNumber, v });
  });
  return { headers, rows };
}

function findSheet(wb: ExcelJS.Workbook, names: string[]): ExcelJS.Worksheet | undefined {
  return wb.worksheets.find((w) => names.includes(w.name.trim().toLowerCase()));
}

const toMoney = (s: string): number | null => {
  if (!s) return null;
  const cleaned = s.replace(/[₹,\s]|rs\.?|inr|\/-/gi, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return parseFloat(cleaned);
};

export type ParseResult = { roster: Roster | null; errors: Issue[]; warnings: Issue[] };

/** Parse an uploaded .xlsx file. */
export async function parseWorkbook(buf: ArrayBuffer | Uint8Array | Buffer): Promise<ParseResult> {
  const wb = new ExcelJS.Workbook();
  try {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf as ArrayBuffer);
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    return {
      roster: null,
      errors: [{ severity: "error", message: "The file could not be read. Please upload an Excel (.xlsx) roster using the template." }],
      warnings: [],
    };
  }
  const errors: Issue[] = [];
  const cws = findSheet(wb, ["creators", "creator"]);
  const iws = findSheet(wb, ["invitations", "invitation", "invites", "invite"]);
  if (!cws) errors.push({ severity: "error", sheet: "Creators", message: 'The sheet "Creators" is missing.' });
  if (!iws) errors.push({ severity: "error", sheet: "Invitations", message: 'The sheet "Invitations" is missing.' });
  if (!cws || !iws) return { roster: null, errors, warnings: [] };

  const cs = readSheet(cws);
  const is = readSheet(iws);
  const missingCols = (sheet: string, headers: string[], need: readonly string[]) => {
    for (const c of need) {
      if (!headers.includes(c)) {
        errors.push({ severity: "error", sheet, field: c, message: `The sheet "${sheet}" has no "${c}" column.` });
      }
    }
  };
  missingCols("Creators", cs.headers, CREATOR_COLS);
  missingCols("Invitations", is.headers, INVITE_COLS);
  if (errors.length) return { roster: null, errors, warnings: [] };

  return buildRoster(
    cs.rows.map((r) => ({ row: r.row, ...r.v })),
    is.rows.map((r) => ({ row: r.row, ...r.v })),
  );
}

type RawRow = { row?: number } & Record<string, string | number | undefined | null>;

/** Validate rows that already exist in memory (JSON uploads and the Excel path both end here). */
export function buildRoster(rawCreators: RawRow[], rawInvites: RawRow[]): ParseResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const s = (r: RawRow, k: string) => String(r[k] ?? "").trim();

  if (!rawCreators.length) errors.push({ severity: "error", sheet: "Creators", message: 'The "Creators" sheet has no creators.' });
  if (!rawInvites.length) errors.push({ severity: "error", sheet: "Invitations", message: 'The "Invitations" sheet has no invitations.' });

  const creators: Creator[] = [];
  const seen = new Set<string>();
  rawCreators.forEach((r, i) => {
    const row = r.row ?? i + 2;
    const id = s(r, "creator_id");
    const label = id || `row ${row}`;
    const fail = (field: string, message: string) => errors.push({ severity: "error", sheet: "Creators", row, field, message });
    if (!id) fail("creator_id", `Creators row ${row} has no creator ID.`);
    else if (seen.has(id.toLowerCase())) fail("creator_id", `Creator ID ${id} appears more than once.`);
    seen.add(id.toLowerCase());
    if (!s(r, "name")) fail("name", `Creator ${label} has no name.`);
    const email = s(r, "email");
    if (!email) fail("email", `Creator ${label} has no email address, so they cannot be reached.`);
    else if (!EMAIL.test(email)) fail("email", `Creator ${label} has an invalid email address "${email}".`);
    const std = toMoney(s(r, "standard_fee"));
    const max = toMoney(s(r, "max_fee"));
    if (std === null || std <= 0) fail("standard_fee", `Creator ${label} has no valid standard fee.`);
    if (max === null || max <= 0) fail("max_fee", `Creator ${label} has no valid maximum fee.`);
    if (std !== null && max !== null && std > 0 && max > 0 && max < std) {
      fail("max_fee", `Creator ${label} has a maximum fee (${max}) lower than the standard fee (${std}).`);
    }
    creators.push({
      creator_id: id, name: s(r, "name"), email, niche: s(r, "niche"),
      standard_fee: std ?? 0, max_fee: max ?? 0,
    });
  });

  const byId = new Map(creators.map((c) => [c.creator_id.toLowerCase(), c]));
  const invitations: Invitation[] = [];
  const seenInv = new Set<string>();
  rawInvites.forEach((r, i) => {
    const row = r.row ?? i + 2;
    const id = s(r, "invite_id");
    const label = id || `row ${row}`;
    const fail = (field: string, message: string) => errors.push({ severity: "error", sheet: "Invitations", row, field, message });
    if (!id) fail("invite_id", `Invitations row ${row} has no invite ID.`);
    else if (seenInv.has(id.toLowerCase())) fail("invite_id", `Invite ID ${id} appears more than once.`);
    seenInv.add(id.toLowerCase());
    const cid = s(r, "creator_id");
    if (!cid) fail("creator_id", `Invitation ${label} has no creator.`);
    else if (!byId.has(cid.toLowerCase())) fail("creator_id", `Invitation ${label} is for creator ${cid}, who is not on the Creators list.`);
    if (!s(r, "campaign")) fail("campaign", `Invitation ${label} has no campaign or product.`);
    const mgr = s(r, "manager_email");
    if (!mgr) fail("manager_email", `Invitation ${label} has no manager email to report to.`);
    else if (!EMAIL.test(mgr)) fail("manager_email", `Invitation ${label} has an invalid manager email "${mgr}".`);
    if (!s(r, "deliverables")) warnings.push({ severity: "warning", sheet: "Invitations", row, field: "deliverables", message: `Invitation ${label} has no deliverables listed; the email will say "to be confirmed".` });
    if (!s(r, "post_deadline")) warnings.push({ severity: "warning", sheet: "Invitations", row, field: "post_deadline", message: `Invitation ${label} has no posting deadline; the email will say "to be confirmed".` });
    const canonical = byId.get(cid.toLowerCase());
    invitations.push({
      invite_id: id, creator_id: canonical?.creator_id ?? cid, campaign: s(r, "campaign"),
      deliverables: s(r, "deliverables"), post_deadline: s(r, "post_deadline"), manager_email: mgr,
    });
  });

  if (errors.length) return { roster: null, errors, warnings };
  return { roster: { creators, invitations }, errors, warnings };
}
