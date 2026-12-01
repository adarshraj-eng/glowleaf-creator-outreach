// Template and demo roster (Excel), plus scripted "creators" that reply in their own words.

import ExcelJS from "exceljs";
import type { Creator, Invitation } from "./types";
import { receiveReply, advance } from "./engine";
import type { Campaign } from "./types";

const CREATOR_HEAD = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"];
const INVITE_HEAD = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"];

export const TEMPLATE_CREATORS: Creator[] = [
  { creator_id: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 },
];
export const TEMPLATE_INVITES: Invitation[] = [
  { invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: "manager@example.com" },
];

export const DEMO_CREATORS: Creator[] = [
  { creator_id: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 },
  { creator_id: "C002", name: "Aarav Mehta", email: "aarav.mehta@example.com", niche: "Grooming", standard_fee: 8000, max_fee: 11000 },
  { creator_id: "C003", name: "Sana Qureshi", email: "sana.qureshi@example.com", niche: "Beauty", standard_fee: 12000, max_fee: 16000 },
  { creator_id: "C004", name: "Dev Malhotra", email: "dev.malhotra@example.com", niche: "Lifestyle", standard_fee: 9000, max_fee: 12000 },
  { creator_id: "C005", name: "Ishita Rao", email: "ishita.rao@example.com", niche: "Skincare", standard_fee: 15000, max_fee: 20000 },
  { creator_id: "C006", name: "Kabir Shah", email: "kabir.shah@example.com", niche: "Wellness", standard_fee: 7000, max_fee: 10000 },
  { creator_id: "C007", name: "Meera Nair", email: "meera.nair@example.com", niche: "Beauty", standard_fee: 11000, max_fee: 15000 },
  { creator_id: "C008", name: "Rohan Iyer", email: "rohan.iyer@example.com", niche: "Fitness", standard_fee: 6000, max_fee: 9000 },
  { creator_id: "C009", name: "Tara Bose", email: "tara.bose@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 13000 },
  { creator_id: "C010", name: "Nikhil Verma", email: "nikhil.verma@example.com", niche: "Lifestyle", standard_fee: 9500, max_fee: 12500 },
  { creator_id: "C011", name: "Zoya Khan", email: "zoya.khan@example.com", niche: "Beauty", standard_fee: 8500, max_fee: 11000 },
];

const MANAGER = "manager@example.com";
export const DEMO_INVITES: Invitation[] = DEMO_CREATORS.map((c, i) => ({
  invite_id: `INV-${String(i + 1).padStart(3, "0")}`,
  creator_id: c.creator_id,
  campaign: "Glow Serum Launch",
  deliverables: "1 Reel and 2 Stories",
  post_deadline: "2026-12-15",
  manager_email: MANAGER,
}));

/** What each demo creator writes back, in order. An empty list means they never reply. */
export const PERSONAS: Record<string, string[]> = {
  C001: ["Yes! Happy to do this, count me in."],
  C002: ["Thanks for reaching out. For a reel plus stories I'd need ₹10,000."],
  C003: [
    "Love the product, but my rate is 25k. Other brands are paying me 20k for the same.",
    "Okay, 16000 works for me then.",
  ],
  C004: ["I want ₹30,000 for this, my audience is 400k and converts really well.", "No, I can't go below 30k. I have other offers."],
  C005: ["Yes, I'm interested at that fee. Will you be asking for exclusivity? I'd need extra if so."],
  C006: ["Fee is fine. Can you also reuse my reel in your paid ads? Let me know the usage rights."],
  C007: ["Hmm, let me think about it.", "Will see, maybe."],
  C008: ["maybe?", "Yes, let's do it."],
  C009: ["Not interested right now, thanks."],
  C010: [],
  C011: ["Please stop emailing me."],
};

const FALLBACK = [PERSONAS.C001, PERSONAS.C002, PERSONAS.C009, [], PERSONAS.C007];

export function personaScript(creatorId: string, index: number): string[] {
  return PERSONAS[creatorId] ?? FALLBACK[index % FALLBACK.length];
}

/** Run the scripted creators against a campaign, then let the clock run out. */
export function simulateCreators(c: Campaign, startMin = 4) {
  const cursor = new Map<string, number>();
  let clock = startMin;
  for (let round = 0; round < 6; round++) {
    let progressed = false;
    c.threads.forEach((t, idx) => {
      if (t.status !== "PENDING") return;
      const script = personaScript(t.creator.creator_id, idx);
      const i = cursor.get(t.invite.invite_id) ?? 0;
      if (i >= script.length) return;
      cursor.set(t.invite.invite_id, i + 1);
      receiveReply(c, { invite_id: t.invite.invite_id, from: t.creator.email, body: script[i] }, clock + idx * 0.5);
      progressed = true;
    });
    if (!progressed) break;
    clock += 6;
  }
  advance(c, c.options.window_minutes);
}

function sheet(wb: ExcelJS.Workbook, name: string, head: string[], rows: Record<string, string | number>[], widths: number[]) {
  const ws = wb.addWorksheet(name);
  ws.addRow(head);
  ws.getRow(1).font = { bold: true };
  rows.forEach((r) => ws.addRow(head.map((h) => r[h])));
  ws.columns.forEach((col, i) => (col.width = widths[i] ?? 18));
}

export async function buildWorkbook(demo: boolean): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const creators = demo ? DEMO_CREATORS : TEMPLATE_CREATORS;
  const invites = demo ? DEMO_INVITES : TEMPLATE_INVITES;
  sheet(wb, "Creators", CREATOR_HEAD, creators as unknown as Record<string, string | number>[], [11, 18, 30, 12, 13, 10]);
  sheet(wb, "Invitations", INVITE_HEAD, invites as unknown as Record<string, string | number>[], [11, 11, 22, 24, 14, 26]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
