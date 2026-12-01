// Reads a creator's reply in their own words and says what they mean.
// Pure functions, no network. The negotiation rules (fee cap etc.) live in engine.ts,
// so even a wrong reading here can never make the system pay above the approved maximum.

import type { Understanding } from "./types";

/** Drop quoted history ("> ..." lines, "On <date> ... wrote:" blocks) so our own offer is not read as the creator's ask. */
export function stripQuoted(raw: string): string {
  let text = raw.replace(/\r/g, "");
  const cut = text.search(/^\s*(on .{5,120} wrote:|-{2,}\s*original message\s*-{2,}|from:\s.+\n\s*sent:)/im);
  if (cut > 0) text = text.slice(0, cut);
  return text
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n")
    .trim();
}

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
};

/** "twelve thousand" -> "12000", "ten k" -> "10k". */
function wordsToNumbers(s: string): string {
  const re = new RegExp(
    `\\b(${Object.keys(WORD_NUM).join("|")})(?:[\\s-]+(${Object.keys(WORD_NUM).join("|")}))?\\s+(thousand|k|lakh|lakhs|lac)\\b`,
    "gi",
  );
  return s.replace(re, (_m, a: string, b: string | undefined, unit: string) => {
    const n = WORD_NUM[a.toLowerCase()] + (b ? WORD_NUM[b.toLowerCase()] : 0);
    return `${n}${/^l/i.test(unit) ? "lakh" : "k"}`;
  });
}

const NON_FEE_AFTER =
  /^\s*(?:\+\s*)?(followers?|subs?|subscribers?|views?|likes?|reach|engagement|stories|story|reels?|posts?|videos?|days?|hours?|weeks?|months?|years?|%|percent|x\b|comments?|impressions?|people|brands?|campaigns?|collabs?|deals?|min|minutes?|seconds?|pieces?|images?|photos?|shots?)/i;

const REF_BEFORE =
  /(other|another|different|competing|competitor|rival|previous|previously|earlier|last|past|market|average|brands?\s+(?:are\s+|have\s+|is\s+)?(?:pay|paying|paid|offer|offering|offered|giving|gave)|they\s+(?:pay|paid|offer|offered|give|gave)|(?:i|i've|ive)\s+(?:got|received|have\s+an?\s+offer)|offer(?:ed|s)?\s+(?:of|from|me)|pays?\s+me|paid\s+me|quoted\s+me|worth|valued|audience|followers)/i;

/** Verbs that mean "this is what I am asking for", which beat a reference cue in the same clause. */
const STRONG_ASK =
  /(want|wanted|need|needs|expect|expecting|ask|asking|require|minimum|can\s+do|do\s+it\s+for|do\s+this\s+for|work\s+for|accept|settle|come\s+down|meet\s+at|make\s+it|counter|propose|how\s+about|what\s+about|for\s+you|for\s+this)\s*[:\-]?\s*$/i;

const ASK_BEFORE =
  /(want|wanted|need|needs|expect|expecting|ask|asking|charge|charging|rate|fee|quote|budget|minimum|price|pricing|settle|accept|take|can\s+do|do\s+it|do\s+this|work\s+for|go\s+(?:with|for)|come\s+down|meet\s+at|at|for|around|about|if\s+you\s+can|could\s+you|can\s+you|would\s+you|how\s+about|what\s+about|make\s+it|let'?s\s+(?:say|do)|counter|propose|proposal|ok\s+with|fine\s+with|deal\s+at|only|least|lowest|final|best|for\s+you|for\s+this(?:\s+one)?|for\s+u)\s*[:\-]?\s*$/i;

type Candidate = { value: number; start: number; end: number; marked: boolean; isRange: boolean };

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";

/** Find every money-looking number in the text. */
export function findAmounts(raw: string): Candidate[] {
  const text = wordsToNumbers(raw);
  const out: Candidate[] = [];
  const re =
    /(₹|rs\.?|inr|rupees?)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*(\d[\d,]*(?:\.\d+)?))?\s*(k\b|thousand\b|lakhs?\b|lacs?\b|l\b)?(\s*(?:\/-|rs\.?|inr|rupees?|rupee)(?![a-z]))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const [full, cur, n1, n2, unit, tail] = m;
    const start = m.index + (full.length - full.trimStart().length);
    const end = m.index + full.length;
    const mult = !unit ? 1 : /^l/i.test(unit) ? 100000 : 1000;
    const a = parseFloat(n1.replace(/,/g, ""));
    const b = n2 ? parseFloat(n2.replace(/,/g, "")) : NaN;
    if (Number.isNaN(a)) continue;
    let value = (Number.isNaN(b) ? a : Math.max(a, b)) * mult;
    const marked = Boolean(cur || unit || tail);
    // Reject things that are not money.
    const after = text.slice(end, end + 18);
    if (NON_FEE_AFTER.test(after) && !cur) continue;
    const before = text.slice(Math.max(0, start - 14), start);
    if (new RegExp(`(${MONTHS})[a-z]*\\.?\\s*$`, "i").test(before) && !marked) continue;
    if (new RegExp(`^\\s*(st|nd|rd|th)?\\s*(of\\s+)?(${MONTHS})`, "i").test(after) && !marked) continue;
    if (/^\s*[:/]\s*\d/.test(after) && !marked) continue; // times and dates like 10:30, 12/12
    if (/\d{4}-\d{2}-\d{2}/.test(text.slice(m.index, m.index + 12))) continue;
    if (!cur && n1.replace(/[,.]/g, "").length >= 8) continue; // phone numbers
    if (value > 50_000_000) continue;
    if (!marked && value >= 1900 && value <= 2100 && !/\.|,/.test(n1)) continue; // a year
    if (!marked && value < 500) continue; // "2 reels", "3 days" - bare small numbers are not fees
    if (value < 100 && marked && !unit && !cur) continue;
    if (value <= 0) continue;
    value = Math.round(value);
    out.push({ value, start, end, marked, isRange: !Number.isNaN(b) });
  }
  return out;
}

/** Pick the amount the creator is asking for, ignoring numbers they quote about other brands or their audience. */
export function pickAskedFee(raw: string): number | null {
  const text = wordsToNumbers(raw);
  const cands = findAmounts(raw);
  if (!cands.length) return null;
  const scored = cands.map((c) => {
    // Only the current clause counts: "I usually charge 18k but for you 15k" has two clauses.
    const upto = text.slice(0, c.start);
    let clauseStart = 0;
    for (const m of upto.matchAll(/[.;!?\n,]|\bbut\b|\bhowever\b|\bthough\b|\bso\b/gi)) clauseStart = (m.index ?? 0) + m[0].length;
    const before = upto.slice(Math.max(clauseStart, c.start - 60));
    const near = upto.slice(Math.max(clauseStart, c.start - 28));
    let score = 0;
    if (c.marked) score += 2;
    else if (c.value >= 1000) score += 1;
    if (ASK_BEFORE.test(near)) score += 3;
    const isRef = REF_BEFORE.test(before) && !STRONG_ASK.test(near);
    if (isRef) score -= 6;
    return { c, score, isRef };
  });
  const asks = scored.filter((s) => !s.isRef && s.score > 0);
  if (!asks.length) return null;
  const best = Math.max(...asks.map((s) => s.score));
  // Highest score wins; on a tie the last one mentioned wins ("I usually charge 18k but for you 15k").
  const top = asks.filter((s) => s.score === best);
  return top[top.length - 1].c.value;
}

const OPT_OUT = [
  /\b(?:do\s*not|don'?t|dont|never|please\s+don'?t|kindly\s+don'?t|no\s+more|stop)\b[^.!?\n]{0,25}\b(?:e-?mail(?:ing)?|mail(?:ing)?|contact(?:ing)?|messag(?:e|ing)|writ(?:e|ing)|reach(?:ing)?(?:\s+out)?|ping(?:ing)?|bother(?:ing)?|send(?:ing)?|follow(?:ing)?\s*up|disturb(?:ing)?)\b/i,
  /\bunsubscribe\b/i,
  /\bremove\s+(?:me|my\s+(?:email|id|name))\b/i,
  /\btake\s+me\s+off\b/i,
  /\bopt(?:ing)?[\s-]*out\b/i,
  /\bleave\s+me\s+alone\b/i,
  /\b(?:no|don'?t\s+want)\s+(?:further|more|any\s+more|future)\s+(?:e-?mails?|mails?|messages?|contact|communication|outreach)\b/i,
  /\bnot\s+(?:want|wish|like)\s+(?:to\s+)?be\s+(?:contacted|e-?mailed|mailed|messaged)\b/i,
  /\bdo\s+not\s+contact\b/i,
];

const DECLINE = [
  /\bnot\s+interested\b/i,
  /\bno,?\s+thanks?\b/i,
  /\bno\s+thank\s*you\b/i,
  /\b(?:i'?ll|i\s+will|have\s+to|must|going\s+to|gonna)\s+pass\b/i,
  /\bpass(?:ing)?\s+on\b/i,
  /\bunable\s+to\b/i,
  /\b(?:can'?t|cannot|won'?t|will\s+not|wont|cant)\s+(?:do|make|take|work|commit|accept|collaborate|participate|join|post|promote|be\s+part)/i,
  /\b(?:decline|declining|regret|reject|withdraw|skip)\b/i,
  /\bunfortunately\b/i,
  /\bnot\s+(?:a\s+)?(?:fit|keen|going\s+to|taking|doing|available|possible|for\s+me)\b/i,
  /\bnot\s+(?:this|right)\s+(?:time|now|campaign)\b/i,
  /\b(?:fully|already)\s+booked\b/i,
  /\bnot\s+really\b/i,
  /\bnahi+n?\b|\bnhi\b|\bna\s+ji\b|\bnahin\b/i,
  /^\s*no[\s.!,]*$/i,
  /^\s*no[,.\s]+/i,
];

const ACCEPT = [
  /\b(?:yes|yep|yeah|yup|yea|sure|definitely|absolutely|certainly|agreed?|accept(?:ed|ing)?|confirm(?:ed)?|deal|done|okay|ok|okk|works\s+for\s+me|work(?:s)?\s+for\s+me|sounds\s+(?:good|great|fair|fine)|happy\s+to|glad\s+to|excited\s+to|count\s+me\s+in|i'?m\s+in|i\s+am\s+in|let'?s\s+(?:do|go|get)|go\s+ahead|fine\s+by\s+me|(?:i'?d|would)\s+love\s+to|love\s+to|looking\s+forward|can\s+do|will\s+do|good\s+to\s+go|locked|haan|ha\s+ji|theek\s+hai|thik\s+hai|chalega|kar\s+(?:dun|dung)[ia]?|karunga|karungi|interested)\b/i,
];
const NEGATED_ACCEPT = /(?:\bnot\b|n't|\bno\b|\bnever\b|\bwithout\b)\s+(?:\w+\s+){0,2}(?:yes|sure|agree|agreed|accept|confirm|deal|ok|okay|interested|happy|works?|sounds?|good)/i;
const NO_DEAL = /\bno\s+deal\b/i;

const HEDGE =
  /\b(maybe|perhaps|not\s+sure|unsure|might|let\s+me\s+(?:think|check|see|get\s+back|confirm|discuss|talk|consult)|will\s+(?:think|check|let\s+you\s+know|get\s+back|revert|confirm\s+later)|get\s+back\s+to\s+you|depends?|tentative(?:ly)?|possibly|i\s+think|probably|if\s+(?:possible|it\s+works)|need\s+(?:to\s+)?(?:some\s+)?time|thinking|consider(?:ing)?|not\s+certain|discuss\s+with|check\s+with|talk\s+to\s+my|speak\s+(?:to|with)\s+my|what\s+(?:is|are|does)|how\s+(?:much|many|long)|can\s+you\s+(?:tell|share|send|explain)|could\s+you\s+(?:tell|share|send|explain)|more\s+(?:details|info|information)|tell\s+me\s+more|not\s+clear)\b/i;

type Topic = { name: string; re: RegExp; coveredBy: RegExp };

const TOPICS: Topic[] = [
  {
    name: "exclusivity",
    re: /exclusiv|non[\s-]?compete|competing\s+brands?|competitor\s+brands?|other\s+(?:skincare\s+)?brands?\s+(?:for|during|within)\b/i,
    coveredBy: /exclusiv/i,
  },
  {
    name: "content reuse / ad usage rights",
    re: /usage\s+rights?|content\s+rights?|ad\s+rights?|re-?use|re-?purpos|re-?post|white-?list|spark\s+ads?|paid\s+(?:ads?|media|promotion|partnership)|licen[cs]|perpetu|(?:in|for|as|on)\s+(?:your|the|ur)\s+(?:ads?|advert\w*|campaigns?)\b|run\s+(?:it|them|the\s+(?:content|video|reel)|my\s+(?:content|video|reel)|this)\s*(?:as\s+)?ads?\b|use\s+(?:my|the)\s+(?:content|video|reel|footage|posts?|photos?)[^.\n]{0,35}(?:ads?\b|advertis|website|social|channels?|pages?)|own(?:ership)?\s+(?:of\s+)?(?:the\s+)?content|raw\s+(?:files?|footage)/i,
    coveredBy: /usage|re-?use|licen[cs]|whitelist|ads?\b/i,
  },
  {
    name: "deadline change",
    re: /(?:extend|extension|push|postpone|move|change|shift|re-?schedul\w+)\b[^.\n]{0,30}\b(?:deadline|date|posting|post\s+date)|deadline[^.\n]{0,30}(?:extend|extension|too\s+(?:tight|short|early|soon)|earlier|later)|need\s+more\s+time\s+(?:to|for)\s+(?:post|deliver|shoot|create)/i,
    coveredBy: /^\b$/,
  },
  {
    name: "payment terms / advance",
    re: /\b(?:advance|up-?front|payment\s+(?:terms|schedule|cycle)|milestone|net\s*\d{2}|in\s+advance|(?:50|30|100)\s*%\s*(?:advance|up-?front|before))\b/i,
    coveredBy: /^\b$/,
  },
  {
    name: "free products / barter",
    re: /\b(?:barter|complimentary|gifted?\s+products?|free\s+(?:products?|samples?|hamper|kit|skincare)|(?:product|pr)\s+(?:hamper|kit|package)|extra\s+products?)\b/i,
    coveredBy: /^\b$/,
  },
  {
    name: "contract / legal terms",
    re: /\b(?:contract|nda|legal|terms\s+and\s+conditions|t&c|indemnity|agreement\s+(?:copy|draft|document))\b/i,
    coveredBy: /^\b$/,
  },
  {
    name: "change to deliverables",
    re: /only\s+(?:post|make|shoot|create)\s+\d|can\s+only\s+(?:post|make|shoot|create)|instead\s+of\s+(?:the\s+)?(?:\d|one|two|three|a\s+reel|reels?|stor)|extra\s+(?:reels?|stor(?:y|ies)|posts?|videos?)|additional\s+(?:reels?|stor(?:y|ies)|posts?|videos?)|(?:fewer|less)\s+(?:reels?|stories|posts?|videos?|deliverables)|(?:reduce|cut|lower)\s+(?:the\s+)?(?:number\s+of\s+)?(?:deliverables|reels|stories|posts)/i,
    coveredBy: /^\b$/,
  },
];

/** Topics the creator raises that the brief (deliverables text) does not already cover. */
export function findUncoveredTopics(text: string, brief: string): string[] {
  const found: string[] = [];
  for (const t of TOPICS) {
    const m = t.re.exec(text);
    if (!m) continue;
    // "no exclusivity needed" / "without usage rights": a mention that rules it out is not a request.
    const lead = text.slice(Math.max(0, m.index - 18), m.index);
    if (/\b(?:no|not|without|don'?t\s+(?:need|want|do)|never)\s+(?:\w+\s+)?$/i.test(lead)) continue;
    if (t.coveredBy.source !== "^\\b$" && t.coveredBy.test(brief)) continue;
    found.push(t.name);
  }
  return found;
}

/** Turn a reply into an intent, an asked fee and any out-of-brief topics. */
export function understand(rawBody: string, brief = ""): Understanding {
  const body = stripQuoted(rawBody);
  const text = body.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  if (!text.trim()) return { intent: "unclear", asked_fee: null, topics: [], note: "Empty reply" };

  if (OPT_OUT.some((re) => re.test(text))) {
    return { intent: "opt_out", asked_fee: null, topics: [], note: "Asked not to be emailed again" };
  }

  const topics = findUncoveredTopics(text, brief);
  const fee = pickAskedFee(text);
  const declined = DECLINE.some((re) => re.test(text));
  const accepted = ACCEPT.some((re) => re.test(text)) && !NEGATED_ACCEPT.test(text) && !NO_DEAL.test(text);
  const hedged = HEDGE.test(text);

  if (topics.length && !(declined && !accepted && fee === null)) {
    return { intent: "unclear", asked_fee: fee, topics, note: `Raised ${topics.join(", ")}, which the brief does not cover` };
  }
  if (fee !== null && !(declined && /\b(?:not\s+interested|no\s+thanks?|decline|pass)\b/i.test(text) && !/\b(?:need|want|ask|charge|rate|only|if|unless|but)\b/i.test(text))) {
    if (hedged && !/\b(?:need|want|ask|charge|rate|expect|fee|only)\b/i.test(text) && !accepted) {
      return { intent: "unclear", asked_fee: fee, topics, note: "Mentioned an amount but did not commit" };
    }
    return { intent: "counter", asked_fee: fee, topics, note: `Asked for a fee of ${fee}` };
  }
  if (declined && !accepted) return { intent: "decline", asked_fee: null, topics, note: "Declined" };
  if (declined && accepted) return { intent: "unclear", asked_fee: null, topics, note: "Mixed signals (yes and no)" };
  if (accepted && !hedged) return { intent: "accept", asked_fee: null, topics, note: "Accepted the offered fee" };
  if (hedged) return { intent: "unclear", asked_fee: null, topics, note: "Hedged or asked a question instead of answering" };
  return { intent: "unclear", asked_fee: null, topics, note: "Could not tell what the creator wants" };
}
