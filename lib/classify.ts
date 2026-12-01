// Reads a creator's reply in their own words and says what they mean.
// Pure functions, no network. The negotiation rules (fee cap etc.) live in engine.ts,
// so even a wrong reading here can never make the system pay above the approved maximum.
//
// Approach: clean the email (quoted history, signatures, pleasantries), split it into clauses,
// then judge every amount in the context of its own clause (is it an ask, a reference to
// another brand, a rejected figure, a follower count, a total, a "5k more"?), and only call a
// reply a yes when a clear acceptance is not hedged, conditioned, negated or a question.

import type { Understanding } from "./types";

export type ReplyContext = { standing_fee?: number; standard_fee?: number; max_fee?: number };

/* ----------------------------------------------------------------------------------------------
 * 1. Cleaning
 * -------------------------------------------------------------------------------------------- */

/** Drop quoted history, pasted copies of our own email, contact lines and signatures. */
export function stripQuoted(raw: string): string {
  let text = String(raw ?? "").replace(/\r/g, "");
  const cut = text.search(
    /^\s*(on\s.{3,160}\swrote:|-{2,}\s*(?:original|forwarded)\s+message\s*-{2,}|from:\s.+\n\s*(?:sent|date|to):|_{6,})/im,
  );
  if (cut > 0) text = text.slice(0, cut);
  const lines = text.split("\n").filter((l) => !/^\s*>/.test(l));
  const out: string[] = [];
  for (const l of lines) {
    const hasContent = out.some((x) => x.trim());
    // A pasted copy of an email starts with a greeting line after the creator's own words.
    if (hasContent && /^\s*(?:hi|hello|hey|dear)\s+[^,\n]{1,40},\s*$/i.test(l)) break;
    // A sign-off on its own line ends the message; what follows is a signature.
    if (
      hasContent &&
      /^\s*(?:regards|best|best\s+regards|kind\s+regards|warm\s+regards|warmly|thanks|thank\s+you|thanks\s+(?:and|&)\s+regards|cheers|sincerely|love|xoxo|sent\s+from\s+my\s+.*|--\s*)[,!.]*\s*$/i.test(l)
    ) break;
    // Our own template lines and contact details are never the creator's answer.
    if (/^\s*(?:campaign|what we'd love you to create|deliverables|post by|fee|subject|to|from|sent|date)\s*:/i.test(l)) continue;
    if (/^\s*(?:mob(?:ile)?|ph(?:one)?|tel|cell|contact|whatsapp|wa|ig|insta(?:gram)?|yt|youtube|address|addr|pin(?:code)?|gst(?:in)?|pan|ifsc|a\/c|account|upi|order|website|web)\b\.?\s*(?:no\.?|number|#|id)?\s*[:\-]/i.test(l)) continue;
    if (/^\s*(?:glowleaf creator partnerships|warm regards,?)\s*$/i.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").trim();
}

const POSITIVE_IDIOMS =
  /\b(?:no\s+(?:problem|problems|worries|worry|issues?|prob|probs|doubt|hassle|objection)s?|not\s+a\s+problem|can'?t\s+wait|cannot\s+wait|don'?t\s+mind|do\s+not\s+mind|wouldn'?t\s+mind)\b/gi;
const THANKS_FILLER =
  /\b(?:thanks?|thank\s*(?:you|u)|thx|ty)(?:\s+(?:a\s+lot|so\s+much|very\s+much|a\s+ton))?(?:\s+(?:for|4)\s+(?:thinking\s+of|considering|reaching\s+out(?:\s+to)?|the\s+(?:offer|opportunity|invite|invitation|mail|email|message)|getting\s+in\s+touch|having|including|choosing|selecting|picking)(?:\s+(?:me|us))?(?:\s+for\s+this(?:\s+(?:campaign|one|collab\w*))?)?)?/gi;

function normalize(s: string): string {
  return s
    .replace(/[“”]/g, '"')
    .replace(/[‘’`]/g, "'")
    .replace(/👍|✅|👌|🤝|✔️?|☑️|🙌/gu, " yes ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ")
    .replace(/[ \t]+/g, " ");
}

/* ----------------------------------------------------------------------------------------------
 * 2. Numbers in words
 * -------------------------------------------------------------------------------------------- */

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
};
const SCALE: Record<string, number> = { hundred: 100, thousand: 1000, lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000, crore: 10000000, crores: 10000000 };

/** "one lakh twenty thousand" -> "120000", "twelve thousand" -> "12000". Only phrases with a scale word. */
function wordsToNumbers(s: string): string {
  const word = `(?:${Object.keys(SMALL).join("|")}|hundred|thousand|lakhs?|lacs?|crores?)`;
  const re = new RegExp(`\\b${word}(?:[\\s-]+(?:and[\\s-]+)?${word})*\\b`, "gi");
  return s.replace(re, (m) => {
    const toks = m.toLowerCase().split(/[\s-]+/).filter((t) => t && t !== "and");
    const hasBig = toks.some((t) => SCALE[t] && t !== "hundred");
    if (!hasBig && !(toks.includes("hundred") && toks.length > 1)) return m;
    if (!toks.some((t) => t in SMALL)) return m;
    let total = 0;
    let cur = 0;
    for (const t of toks) {
      if (t in SMALL) cur += SMALL[t];
      else if (t === "hundred") cur = (cur || 1) * 100;
      else if (SCALE[t]) {
        total += (cur || 1) * SCALE[t];
        cur = 0;
      }
    }
    return String(total + cur);
  });
}

/* ----------------------------------------------------------------------------------------------
 * 3. Amounts
 * -------------------------------------------------------------------------------------------- */

export type Amount = {
  value: number;
  start: number;
  end: number;
  marked: boolean;
  isRef: boolean;
  isOfferRef: boolean;
  isRejected: boolean;
  isBound: boolean;
  isDelta: boolean;
  isTotal: boolean;
  isItem: boolean;
  isEach: boolean;
  inQuestion: boolean;
  score: number;
};

const NON_FEE_AFTER =
  /^\s*(?:\+\s*)?(?:(?:insta(?:gram)?|ig|yt|youtube|fb|facebook|engaged|organic|loyal|real|active|monthly|daily|avg|average|total)\s+)?(?:followers?|follower\s+count|subs?|subscribers?|views?|likes?|reach|engagement|impressions?|community|fans?|plays|stories|story|reels?|posts?|videos?|carousels?|days?|hours?|hrs?|mins?|minutes?|seconds?|weeks?|months?|years?|yrs?|%|percent|x\b|comments?|people|brands?|campaigns?|collabs?|deals?|pieces?|images?|photos?|shots?|ml|gm|gms|g\b|mg|kg|am\b|pm\b|on\s+(?:insta(?:gram)?|ig|yt|youtube|fb|facebook|tiktok|snap\w*))/i;

const FOREIGN_BEFORE = /(?:\$|€|£|\bus\$|\b(?:usd|eur|gbp|aed|sgd|cad|aud|dollars?|euros?|pounds?|dirhams?))\s*$/i;
const FOREIGN_AFTER = /^\s*(?:usd|eur|gbp|aed|sgd|cad|aud|dollars?|euros?|pounds?|dirhams?|bucks)\b/i;
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";

/** Cues that the figure belongs to someone else or something else. */
const REF_BEFORE =
  /(?:\bother\b|\banother\b|\bdifferent\b|\bcompeting\b|\bcompetitor|\brival\b|\bprevious(?:ly)?\b|\bearlier\b|\blast\s+(?:campaign|time|brand|month|year|collab\w*|deal)|\bpast\b|\bmarket\b|\baverage\b|\bavg\b|\breach\b|\bviews?\b|\bfollowers?\b|\baudience\b|\bworth\b|\bvalued\b|\bmrp\b|\bbought\b|\bpurchased\b|\bprice\s+of\b|\bcosts?\b|\border\b|\bbrands?\s+(?:are\s+|have\s+|is\s+)?(?:pay|paying|paid|offer|offering|offered|giving|gave)|\bthey\s+(?:pay|paid|offer|offered|give|gave)|\b(?:i|i've|ive)\s+(?:got|received|have\s+an?\s+offer)|\boffer(?:ed|s)?\s+(?:of|from)\b|\bpays?\s+me\b|\bpaid\s+me\b|\bquoted\s+me\b)/i;

/** Cues that the figure is what *we* offered or supposedly agreed. */
const OFFER_REF_BEFORE =
  /(?:\byou\s+(?:offered|said|mentioned|quoted|agreed(?:\s+to)?|promised)|\byour\s+(?:offer|fee|rate|budget)(?:\s+of)?|\b(?:as|we|you)\s+agreed(?:\s+(?:to|on|earlier))?|\bagreed\s+(?:earlier|before)|\bper\s+our|\bas\s+discussed|\bthe\s+(?:offered|proposed)\s+(?:fee|amount|rate))\s*[:\-]?\s*(?:of\s+)?(?:rs\.?|₹|inr)?\s*$/i;

/** Weak and strong "this is my ask" cues just before a figure. */
const ASK_BEFORE =
  /(?:want|wanted|need|needs|expect|expecting|ask|asking|require|charge|charging|rate|fee|quote|budget|minimum|min|price|pricing|settle|accept|take|can\s+do|do\s+it|do\s+this|work\s+for|go\s+(?:with|for)|come\s+down|meet\s+at|at|for|around|about|if\s+you\s+can|could\s+you|can\s+you|would\s+you|how\s+about|what\s+about|make\s+it|let'?s\s+(?:say|do)|counter|propose|proposal|ok\s+with|okay\s+with|fine\s+with|happy\s+with|deal\s+at|only|least|lowest|final|best|for\s+you|for\s+this(?:\s+one)?|for\s+u|is|be|go\s+below|less\s+than|lower\s+than|under|below)\s*[:\-=]?\s*(?:rs\.?|₹|inr)?\s*$/i;
const STRONG_ASK =
  /(?:want|wanted|need|needs|expect|expecting|ask|asking|require|minimum|min|charge|my\s+(?:rate|fee|price|quote|ask)\s+(?:is|would\s+be|will\s+be)|can\s+do\s+(?:it\s+)?(?:for|at)|do\s+it\s+for|do\s+this\s+for|work\s+for|settle\s+(?:for|at)|come\s+down\s+to|meet\s+at|make\s+it|counter|propose|how\s+about|what\s+about|can\s+you\s+do|could\s+you\s+do|would\s+you\s+(?:do|consider|go)|for\s+you|for\s+this|go\s+below|less\s+than|lower\s+than)\s*[:\-=]?\s*(?:rs\.?|₹|inr)?\s*$/i;
const ASK_AFTER =
  /^\s*(?:k\b)?\s*(?:rs\.?|inr|rupees?|\/-)?\s*(?:works|would\s+work|will\s+work|is\s+(?:fine|ok(?:ay)?|good|great|perfect|acceptable|my\s+(?:rate|fee|price|ask|minimum|final|quote)|what\s+i\s+(?:need|charge|want|ask)|the\s+lowest|my\s+best)|sounds\s+(?:good|fair|fine)|and\s+i'?m\s+in|minimum|min\b|only|please|pls|final|fixed|flat|possible|doable|ok\b|okay\b|fine\b|deal\b|and\s+(?:it'?s\s+a\s+)?deal)/i;

const FLOOR_BEFORE = /(?:less|lower|below|under|beneath)\s+(?:than\s+)?(?:rs\.?|₹|inr)?\s*$/i;
const NEG_BEFORE = /(?:\bno\b|\bnot\b|n't\b|\bnever\b|\bcannot\b|\breject\w*|\brefus\w*|\bunacceptable\b)/i;
const BOUND_BEFORE = /(?:higher|more|greater|above|over|better|beyond)\s+than\s*(?:rs\.?|₹|inr)?\s*$|\b(?:above|over|beyond)\s+(?:rs\.?|₹|inr)?\s*$/i;
const NEG_AFTER =
  /^\s*(?:k\b)?\s*(?:\/-|rs\.?|inr|rupees?)?\s*(?:is|are|was|seems?|feels?|sounds?|looks?)?\s*(?:an?\s+|way\s+|really\s+|very\s+|a\s+bit\s+|bit\s+|quite\s+|bahut\s+)?(?:too\s+(?:low|less|little|small|cheap)|not\s+enough|insufficient|insult\w*|low\b|less\b|below|lower|isn'?t|doesn'?t|does\s+not|do\s+not|don'?t|won'?t|will\s+not|not\s+(?:acceptable|workable|feasible|possible|ok|okay|fine|good|enough)|no\s+way|\?\s*no\b|kam\b)/i;

const DELTA_BEFORE = /(?:\badd|\badding|\bplus|\bextra|\badditional|\banother|\bincrease\s+(?:it\s+|the\s+fee\s+)?by|\braise\s+(?:it\s+|the\s+fee\s+)?by|\bbump\s+(?:it\s+)?(?:up\s+)?by|\+)\s*(?:of\s+)?(?:rs\.?|₹|inr)?\s*$/i;
const DELTA_AFTER = /^\s*(?:k\b)?\s*(?:rupees?|rs\.?|inr)?\s*(?:more|extra|additional|on\s+top|higher)\b/i;
const TOTAL_BEFORE = /(?:total|overall|in\s+all|all[- ]?in|altogether|combined|package|grand\s+total)\s*(?:fee|amount|rate|cost|price)?\s*(?:is|of|=|:|-|would\s+be|will\s+be|comes\s+to)?\s*(?:rs\.?|₹|inr)?\s*$/i;
const TOTAL_AFTER = /^\s*(?:k\b)?\s*(?:rs\.?|inr|rupees?|\/-)?\s*(?:total|in\s+all|overall|all[- ]?in|altogether|combined)\b/i;
const ITEM_BEFORE = /(?:reels?|stor(?:y|ies)|posts?|videos?|carousels?|shorts?|tweets?)\s*(?:[:\-=]|is|at|for|of|costs?)?\s*(?:rs\.?|inr|₹)?\s*$/i;
const ITEM_AFTER = /^\s*(?:k\b)?\s*(?:rs\.?|inr|rupees?|\/-)?\s*(?:for|per|on|a|each)\s+(?:the\s+|a\s+|one\s+|each\s+|every\s+|1\s+)?(?:reels?|stor(?:y|ies)|posts?|videos?|carousels?|shorts?)\b/i;
const EACH_AFTER = /^\s*(?:k\b)?\s*(?:rs\.?|inr|rupees?|\/-)?\s*(?:for\s+)?(?:each|per|apiece|\/\s*(?:story|reel|post))\b|^[^.,;\n]{0,25}\b(?:each|per\s+(?:story|reel|post|video))\b/i;
const QUESTION_START = /^\s*(?:is|are|can|could|would|will|do|does|did|what|which|who|when|where|how|should|may|shall)\b/i;

/** Clause boundaries for judging context: sentence ends, commas, and contrast words. */
const CLAUSE_BREAK = /[.;!?\n,]|\bbut\b|\bhowever\b|\bthough\b|\balthough\b|\bso\b|\bthen\b/gi;

function clauseAround(text: string, start: number, end: number) {
  const upto = text.slice(0, start);
  let cs = 0;
  for (const m of upto.matchAll(CLAUSE_BREAK)) cs = (m.index ?? 0) + m[0].length;
  const rest = text.slice(end);
  const nb = rest.search(/[.;!?\n,]|\bbut\b|\bhowever\b|\bso\b/i);
  const ce = nb === -1 ? text.length : end + nb;
  // Sentence (for question detection): break only on sentence punctuation.
  let ss = 0;
  for (const m of upto.matchAll(/[.;!?\n](?=\s|$)/g)) ss = (m.index ?? 0) + m[0].length;
  const sr = rest.search(/[.;!?\n](?=\s|$)/);
  const sentence = text.slice(ss, sr === -1 ? text.length : end + sr + 1);
  return { pre: text.slice(cs, start), post: text.slice(end, ce), sentence };
}

/** Find every money-looking figure and judge it in its own clause. */
export function findAmounts(raw: string, ctx: ReplyContext = {}): Amount[] {
  const text = wordsToNumbers(raw);
  const out: Amount[] = [];
  const re =
    /(₹|rs\.?|inr|rupees?)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*(\d[\d,]*(?:\.\d+)?))?\s*(k\b|thousand\b|lakhs?\b|lacs?\b|l\b|crores?\b|cr\b)?(\s*(?:\/-|rs\.?|inr|rupees?|rupee)(?![a-z]))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const [full, cur, n1, n2, unit, tail] = m;
    const start = m.index + (full.length - full.trimStart().length);
    const end = m.index + full.length;
    const mult = !unit ? 1 : /^cr/i.test(unit) ? 10000000 : /^l/i.test(unit) ? 100000 : 1000;
    const a = parseFloat(n1.replace(/,/g, ""));
    const b = n2 ? parseFloat(n2.replace(/,/g, "")) : NaN;
    if (Number.isNaN(a)) continue;
    let value = (Number.isNaN(b) ? a : Math.max(a, b)) * mult;
    const marked = Boolean(cur || unit || tail);
    const before = text.slice(Math.max(0, start - 30), start);
    const after = text.slice(end, end + 40);

    // Not money at all.
    if (FOREIGN_BEFORE.test(before) || FOREIGN_AFTER.test(after)) continue;
    if (!cur && /[A-Za-z#@_/]$/.test(text.slice(0, start))) continue; // IDs: HDFC0001234, #458231, @riya123
    if (!cur && !unit && /(?:\+\s?91[\s-]?|\bmob\w*\s*[:\-]?\s*|\bphone\s*[:\-]?\s*|\bcall\s+(?:me\s+)?(?:on|at)\s*)$/i.test(before)) continue;
    if (!cur && n1.replace(/[,.]/g, "").length >= 8) continue; // phone numbers
    if (!marked && (/^[\s-]*\d{4,5}\b/.test(after) || /\d{4,5}[\s-]+$/.test(before))) continue; // 98765 43210
    if (!marked && /\b(?:order|invoice|ref|ticket|flat|house|room|plot|sector|pin(?:code)?|zip)\s*(?:no\.?|number|#|id)?\s*[:\-]?\s*$/i.test(before)) continue;
    if (!ITEM_BEFORE.test(before) && NON_FEE_AFTER.test(after) && !cur) continue;
    if (new RegExp(`(?:${MONTHS})[a-z]*\\.?\\s*$`, "i").test(before) && !marked) continue;
    if (new RegExp(`^\\s*(?:st|nd|rd|th)?\\s*(?:of\\s+)?(?:${MONTHS})`, "i").test(after) && !marked) continue;
    if (/^(?:st|nd|rd|th)\b/i.test(after)) continue; // 10th
    if (/^\s*[:/]\s*\d/.test(after) && !marked) continue; // 10:30, 12/12
    if (/\d{4}-\d{2}-\d{2}/.test(text.slice(m.index, m.index + 12))) continue;
    if (!marked && value >= 1900 && value <= 2100 && !/[.,]/.test(n1)) continue; // a year
    if (!marked && value < 500) continue;
    if (value <= 0 || value > 50_000_000) continue;
    value = Math.round(value);

    const { pre, post, sentence } = clauseAround(text, start, end);
    const near = pre.slice(-32);
    const strong = STRONG_ASK.test(near);
    const isOfferRef = OFFER_REF_BEFORE.test(pre.slice(-48));
    const isRef = isOfferRef || (REF_BEFORE.test(pre.slice(-60)) && !strong);
    const floor = FLOOR_BEFORE.test(pre);
    const isBound = BOUND_BEFORE.test(pre);
    const isRejected =
      !isBound &&
      ((NEG_BEFORE.test(pre) && !floor && !/(?:want|need|ask|expect|minimum|charge|rate\s+is)/i.test(pre)) || NEG_AFTER.test(post));
    const isDelta = DELTA_BEFORE.test(pre) || DELTA_AFTER.test(post);
    const isTotal = TOTAL_BEFORE.test(pre) || TOTAL_AFTER.test(post);
    const isItem = ITEM_BEFORE.test(pre) || ITEM_AFTER.test(post);
    const isEach = EACH_AFTER.test(post);
    const st = sentence.trim();
    const inQuestion = /\?\s*$/.test(st) || (QUESTION_START.test(st) && !/[.!]\s*$/.test(st));

    let score = 0;
    if (marked) score += 2;
    else if (value >= 1000 && value < 100000) score += 1;
    if (ASK_BEFORE.test(near)) score += 3;
    if (ASK_AFTER.test(post)) score += 3;
    if (strong) score += 2;

    // Implausible as a fee for this creator (a ₹999 serum, a 1030 timestamp, a 400050 pincode).
    const std = ctx.standard_fee ?? ctx.standing_fee;
    if (!isDelta && std && value < std * 0.2 && score < 5) continue;
    if (ctx.max_fee && value > ctx.max_fee * 50 && !cur) continue;

    out.push({ value, start, end, marked, isRef, isOfferRef, isRejected, isBound, isDelta, isTotal, isItem, isEach, inQuestion, score });
  }
  return out;
}

export type FeeReading = { fee: number | null; ambiguous: boolean; wantsMore: boolean; offerMismatch: boolean; relative: boolean };

/** Decide which figure (if any) the creator is asking for. */
export function readFee(raw: string, ctx: ReplyContext = {}, accepted = false): FeeReading {
  const text = wordsToNumbers(raw);
  const all = findAmounts(raw, ctx);
  const res: FeeReading = { fee: null, ambiguous: false, wantsMore: false, offerMismatch: false, relative: false };
  if (!all.length) return res;
  const standing = ctx.standing_fee;

  if (all.some((a) => a.isBound)) res.wantsMore = true;
  if (all.some((a) => a.isRejected && (standing === undefined || a.value <= standing))) res.wantsMore = true;
  if (standing !== undefined && all.some((a) => a.isOfferRef && a.value !== standing)) res.offerMismatch = true;

  const live = all.filter((a) => !a.isRef && !a.isRejected && !a.isBound);
  if (!live.length) return res;

  // "12000 + 5000" -> a total.
  for (let i = 0; i + 1 < live.length; i++) {
    const between = text.slice(live[i].end, live[i + 1].start);
    if (/^\s*(?:rs\.?|₹|inr)?\s*\+\s*(?:rs\.?|₹|inr)?\s*$/i.test(between)) {
      res.fee = live[i].value + live[i + 1].value;
      return res;
    }
  }
  const totals = live.filter((a) => a.isTotal);
  if (totals.length) {
    res.fee = totals[totals.length - 1].value;
    return res;
  }
  const items = live.filter((a) => a.isItem);
  if (items.length >= 2 || items.some((a) => a.isEach)) {
    if (items.some((a) => a.isEach)) {
      res.ambiguous = true;
      return res;
    }
    res.fee = items.reduce((s, a) => s + a.value, 0);
    return res;
  }
  const deltas = live.filter((a) => a.isDelta && !a.isItem);
  if (deltas.length) {
    if (standing === undefined) {
      res.ambiguous = true;
      return res;
    }
    res.fee = standing + deltas[deltas.length - 1].value;
    res.relative = true;
    return res;
  }

  let asks = live.filter((a) => a.score > 0);
  // In a question, the fee already on the table is not an ask ("Is 10k final?").
  asks = asks.filter((a) => !(a.inQuestion && standing !== undefined && a.value === standing));
  // A plain figure with no money marker and no ask cue next to a clear yes is not an ask
  // (a pincode, a reach number, a time).
  if (accepted) asks = asks.filter((a) => a.score > 1);
  if (!asks.length) return res;
  const best = Math.max(...asks.map((a) => a.score));
  const top = asks.filter((a) => a.score === best);
  // Highest score wins; on a tie the last one mentioned wins ("I usually charge 18k but for you 15k").
  res.fee = top[top.length - 1].value;
  return res;
}

/** Back-compat helper used by tests: the fee the creator is asking for, or null. */
export function pickAskedFee(raw: string, ctx: ReplyContext = {}): number | null {
  return readFee(normalize(raw), ctx).fee;
}

/* ----------------------------------------------------------------------------------------------
 * 4. Intent cues
 * -------------------------------------------------------------------------------------------- */

const OPT_OUT: RegExp[] = [
  /\b(?:do\s*not|don'?t|dont|never|no\s+more|stop|quit)\s+(?:(?:please|pls|ever|kindly|any\s*more|further)\s+)*(?:(?:e-?mail(?:s|ing)?|mail(?:s|ing)?|contact(?:ing)?|messag(?:e|es|ing)|writ(?:e|ing)(?:\s+to)?|reach(?:ing)?(?:\s+out(?:\s+to)?)?|ping(?:ing)?|bother(?:ing)?|follow(?:ing)?\s*up|disturb(?:ing)?|spam(?:ming)?)(?:\s+(?:me|us)(?!\s+(?:on|via|through|over)\s+(?!e-?mail|mail))\b|\s+(?:again|any\s*more|anymore|further)\b|\s*(?:[.,!?;]|$)|\s+(?:please|pls|thanks)\b)|send(?:ing)?\s+(?:me|us)\s+(?:any\s+)?(?:more\s+)?(?:e-?mails?|mails?|messages?)\b)/i,
  /^\W*(?:please\s+|kindly\s+|pls\s+)?(?:stop|unsubscribe|quit|remove\s+me)\W*$/i,
  /\bunsubscribe\b/i,
  /\bopt(?:ing)?[\s-]*(?:me\s+)?out\b/i,
  /\bcease\s+(?:all\s+)?(?:communication|contact|e-?mails?)\b/i,
  /\b(?:remove|delete)\s+(?:me|my\s+(?:e-?mail|id|name|address|details|contact|number|data))\b/i,
  /\btake\s+me\s+off\b/i,
  /\bleave\s+me\s+alone\b/i,
  /\b(?:don'?t|do\s+not|no\s+longer)\s+(?:want|wish)\s+(?:to\s+)?(?:receive|get|hear)\s+(?:any\s+)?(?:more|further|future|e-?mails?|mails?|messages?|communication|from\s+you)/i,
  /\b(?:don'?t|do\s+not|no\s+longer)\s+(?:want|wish)\s+(?:to\s+)?be\s+(?:contacted|e-?mailed|mailed|messaged)/i,
  /\b(?:rather|prefer)\s+not\s+(?:to\s+)?(?:be\s+(?:contacted|e-?mailed|mailed)|receive\s+(?:any\s+)?(?:more|further|future|e-?mails?)|hear\s+from)/i,
  /\bstop\s+(?:all\s+|these\s+|the\s+|any\s+|your\s+)?(?:e-?mails?|mails?|messages?|communication|contact(?:ing)?)\b/i,
  /\bhear\s+from\s+you\s+again\b/i,
  /\bstop\s+receiving\b/i,
  /\bno\s+(?:more\s+|further\s+)?(?:e-?mails?|mails?)\s*(?:please|pls|plz)?\W*$/i,
  /\b(?:no|don'?t\s+want)\s+(?:further|more|any\s+more|future)\s+(?:e-?mails?|mails?|messages?|contact|communication|outreach)\b/i,
  /\bnot\s+(?:want|wish|like)\s+(?:to\s+)?be\s+(?:contacted|e-?mailed|mailed|messaged)\b/i,
  /\bdo\s+not\s+contact\b/i,
  /\b(?:please|kindly|pls)\s+stop\b(?!\s+by)/i,
];

const AUTO_REPLY =
  /\b(?:out\s+of\s+(?:the\s+)?office|automatic\s+reply|auto[- ]?reply|autoreply|auto[- ]?response|on\s+(?:annual\s+|sick\s+|maternity\s+)?leave\s+(?:until|till|from)|away\s+(?:until|till)|limited\s+access\s+to\s+(?:my\s+)?e-?mail|this\s+is\s+an\s+automated|do\s+not\s+reply\s+to\s+this\s+(?:e-?mail|message))\b/i;

/** Clear refusals. */
const DECLINE: RegExp[] = [
  /\bnot\s+interested\b/i,
  /\bno\s+longer\s+interested\b/i,
  /^\W*(?:no+|nope|nah|nay|na|pass|no\s+thanks?|no\s+thank\s+you)\W*$/i,
  /^\s*no\b(?!\s+(?:need|problem|worr|issue|doubt|objection|concern|hassle|exclusiv|usage))[,.!\s]/i,
  /\b(?:but|so)\s+no\b/i,
  /\bsorry,?\s+no\b/i,
  /\bsay\s+no\b/i,
  /\b(?:no\s+thanks?|no,?\s+thank\s*(?:you|u))\b/i,
  /\b(?:i'?ll|i\s+will|have\s+to|must|going\s+to|gonna|would\s+like\s+to|i'?d\s+like\s+to|i'?d\s+have\s+to)\s+(?:pass|decline|skip)\b/i,
  /\bpass(?:ing)?\s+on\s+(?:this|it|that|the)\b/i,
  /\bdeclin(?:e|ed|ing)\b/i,
  /\bregret(?:fully)?\b/i,
  /\bunfortunately\b/i,
  /\b(?:can'?t|cannot|can\s+not|won'?t|wont|cant|will\s+not|unable\s+to|not\s+able\s+to)\s+(?:be\s+able\s+to\s+)?(?:do|make|take|work|commit|accept|collaborate|participate|join|post|promote|be\s+part|help|manage|fit|go\s+ahead|proceed|create|agree)\b/i,
  /\bwon'?t\s+be\s+able\b/i,
  /\bnot\s+able\s+to\s+(?!confirm|commit\s+yet|decide|say|tell)/i,
  /\bnot\s+(?:possible|feasible|doable)\b/i,
  /\bnot\s+(?:a\s+(?:good\s+)?fit|for\s+me|keen|my\s+thing|something\s+i)\b/i,
  /\bisn'?t\s+(?:for\s+me|a\s+(?:good\s+)?fit|my\s+thing)\b/i,
  /\bnot\s+(?:now|at\s+this\s+(?:time|moment|point|rate|price|fee)|this\s+time|today)\b/i,
  /\b(?:fully|already|completely)\s+booked\b/i,
  /\b(?:too|very|super|really)\s+busy\b|\bi'?m\s+busy\b|\bam\s+busy\b/i,
  /\b(?:rather|prefer)\s+not\b/i,
  /\b(?:don'?t|do\s+not)\s+(?:want|wish)\s+to\s+(?:do|take|work|participate|collab\w*|join|go\s+ahead)\b/i,
  /\bdon'?t\s+think\s+so\b/i,
  /\bthanks?,?\s+but\s+no\b/i,
  /\bnahi+n?\b|\bnhi\b|\bna\s+ji\b|\bnahin\b/i,
  /\breject(?:ed|ing)?\b/i,
  /\bwithdraw\b/i,
  /\bnot\s+doing\b/i,
  /\b(?:not|can'?t)\s+tak(?:e|ing)\s+(?:it|this|that)?\s*(?:up|on)\b/i,
  /\bskip\s+(?:this|it)\b/i,
  /\bnot\s+this\s+(?:one|campaign)\b/i,
  /\bnot\s+really\b/i,
];

/** A refusal so plain that it beats a topic mention ("not interested in exclusivity deals"). */
const PURE_DECLINE =
  /\bnot\s+interested\b|\bno\s+longer\s+interested\b|\bno\s+thanks?\b|\bno,?\s+thank\s*(?:you|u)\b|\bpass\b|\bdeclin(?:e|ed|ing)\b|^\W*(?:no+|nope|nah)\W*$|\bnot\s+for\s+me\b|\brather\s+not\b/i;

const STRONG_ACCEPT =
  /\b(?:yes+|ye+s|yep|yeah|yup|yea|yah|definitely|absolutely|certainly|of\s+course|agreed|i\s+agree|(?:i|we)\s+(?:happily\s+)?accept|accepted|accept(?:ing)?\s+(?:the|your|this)\s+(?:offer|fee|deal|rate)|confirmed|(?:i|we)\s+(?:do\s+)?confirm|it'?s\s+a\s+deal|deal\s+done|count\s+me\s+in|i'?m\s+in\b|i\s+am\s+in\b|let'?s\s+(?:do|go|get\s+started|collab\w*|make)|go\s+ahead|go\s+for\s+it|(?:i'?d|i\s+would|would)\s+love\s+to|love\s+to\s+(?:do|work|collab\w*|join|be|create)|happy\s+to\s+(?:do|work|collab\w*|take|be|join|accept|go|create|post|partner|participate|come|help)|happy\s+with\s+(?:that|this|it|the\s+(?:fee|offer|rate|amount))|fine\s+with\s+(?:that|this|it|the\s+(?:fee|offer|rate|amount))|ok(?:ay)?\s+with\s+(?:that|this|it|the\s+(?:fee|offer|rate|amount))|glad\s+to|excited\s+to|i'?ll\s+do\s+it|i\s+will\s+do\s+it|i\s+can\s+do\s+(?:it|this|that)|i'?m\s+on\s+board|on\s+board|good\s+to\s+go|lock\s+(?:it|me)\s+in|locked\s+in|(?:kindly|please)\s+proceed|bilkul|haan|ha\s+ji|haanji|theek\s+hai|thik\s+hai|chalega|kar\s+(?:dun|dung)[ia]?|karunga|karungi|works\s+for\s+me|that\s+works|(?:the\s+)?(?:fee|offer|rate|amount|price)\s+(?:is\s+|sounds\s+|looks\s+|seems\s+)?(?:fine|good|ok(?:ay)?|great|perfect|acceptable|fair)|(?:sounds|looks)\s+(?:good|great|fair|fine|perfect|amazing|awesome)|i'?m\s+game|why\s+not|interested\s+(?:at|with|in)\s+(?:that|this|the)\s+(?:fee|rate|amount|price))\b/i;
const WEAK_ACCEPT = /\b(?:sure|ok+a?y*|okk+|okie|alright|all\s+right|fine|great|perfect|cool|noted|will\s+do|can\s+do|done|deal)\b/i;
const SHORT_ACCEPT = /^\W*(?:k+|ok+a?y*|okk+|okie|alright|all\s+right|fine|great|perfect|good|cool|done|deal|sure|yes+|yep|yeah|yup|accepted|agreed|confirmed|bilkul|haan|proceed|yes\s+yes)\W*$/i;
const NEGATOR = /(?:\bnot\b|n't\b|\bnever\b|\bcannot\b|\bcan\s+not\b|\bno\s+longer\b|\bhardly\b)(?:\s+\S+){0,4}\s*$/i;

/** Hedges that always stop a yes from counting. */
const HARD_HEDGE =
  /\b(?:maybe|perhaps|not\s+sure|unsure|not\s+\d+\s*%\s*(?:sure|certain)|not\s+certain|let\s+me\s+(?:think|check|see|confirm|discuss|talk|consult|get\s+back|revert)|think\s+about\s+it|thinking\s+about\s+it|(?:will|i'?ll|need\s+to|have\s+to|got\s+to)\s+(?:think|let\s+you\s+know|get\s+back|confirm\s+later|consider)|get\s+back\s+to\s+you|let\s+you\s+know|depends?\s+on|it\s+depends|tentative(?:ly)?|need\s+(?:some\s+)?time|undecided|not\s+decided|on\s+the\s+fence|(?:need|have)\s+to\s+check|check\s+with|discuss\s+with|talk\s+to\s+my|speak\s+(?:to|with)\s+my|consult\s+(?:my|with)|(?:i'?ll|will|let'?s)\s+see|confirm\s+(?:later|tomorrow|soon|after)|(?:will|can\s+i|i'?ll)\s+confirm|might|idk|not\s+clear|unclear|hm+|happy\s+to\s+(?:discuss|talk|chat|connect|hear|know|learn)|looking\s+forward\s+to\s+(?:hearing|knowing|learning|more|the\s+details)|tell\s+me\s+(?:more|about)|more\s+(?:details|info|information)\s+(?:first|before|please)|(?:send|share)\s+(?:me\s+)?(?:the\s+)?(?:details|brief|info)\s+first)\b/i;
/** Hedges that only matter when there is no strong yes. */
const SOFT_HEDGE =
  /\b(?:check\s+my\s+(?:calendar|schedule|availability|dates)|i\s+think|probably|possibly|considering|will\s+check|will\s+revert|if\s+possible|if\s+it\s+works|interested|more\s+(?:details|info|information)|(?:send|share)\s+(?:me\s+)?(?:the\s+)?(?:details|brief|info)|let\s+me\s+know\s+(?:the\s+)?(?:details|more))\b/i;
/** Questions about the offer itself (not logistics) block a yes. */
const BLOCKING_QUESTION =
  /\b(?:who\s+(?:is|are)\s+(?:this|you)|what\s+is\s+this|what'?s\s+this|which\s+(?:brand|product|company)|what\s+(?:product|brand|company)|what'?s\s+the\s+(?:fee|offer|deal|product|catch)|what\s+(?:is|are)\s+the\s+(?:fee|offer|terms|deal|product)|how\s+much|is\s+(?:it|this|that|the\s+\w+)\s+(?:negotiable|final|fixed|confirmed|a\s+done\s+deal)|final\s+offer|best\s+you\s+can\s+do|negotiable|done\s+deal|can\s+you\s+(?:do|pay|go|offer)\s+(?:better|more|higher)|is\s+that\s+(?:all|it)\b)/i;
/** "I want more" without a number. */
const WANTS_MORE: RegExp[] = [
  /\b(?:want|need|expect|ask(?:ing)?\s+for|deserve|charge|looking\s+for|hoping\s+for|get|pay\s+(?:me\s+)?)\s+(?:a\s+(?:bit|little|lot)\s+|much\s+|slightly\s+|some\s+|thoda\s+)?more\b(?!\s+(?:details?|info\w*|time|about|clarity|days?|reels?|stories|posts?))/i,
  /\bmore\s+(?:money|than\s+(?:that|this|the|your))\b/i,
  /\b(?:higher|better|bigger|increased?|raise|bump\w*|revis\w+|improve\w*)\s+(?:the\s+|your\s+|my\s+|this\s+)?(?:fee|offer|rate|price|amount|budget|pay\w*|compensation)\b/i,
  /\b(?:increase|raise|bump\s+up|revise|improve)\s+(?:it|that|this)\b/i,
  /\btoo\s+(?:low|less|little|small|cheap)\b/i,
  /\b(?:not|isn'?t|is\s+not|wasn'?t)\s+enough\b/i,
  /\binsufficient\b/i,
  /\b(?:can|could)\s+you\s+(?:do|pay|go|offer)\s+(?:better|more|higher|a\s+bit\s+more)\b/i,
  /\bbest\s+you\s+can\s+do\b/i,
  /\b(?:fee|offer|rate|budget|amount|pay)\s+(?:is\s+|seems\s+|feels\s+)?(?:a\s+bit\s+|quite\s+|very\s+|really\s+)?low\b/i,
  /\b(?:low|lowball)\s+(?:offer|fee|rate|budget)\b/i,
  /\bnot\s+at\s+(?:this|that)\s+(?:rate|price|fee)\b/i,
  /\bkam\s+hai\b/i,
];

type Clause = { text: string; question: boolean; afterBut: boolean };

function splitClauses(text: string): Clause[] {
  const out: Clause[] = [];
  const sentences = text.split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim());
  for (const s of sentences) {
    const t = s.trim();
    const question = /\?\s*$/.test(t) || (QUESTION_START.test(t) && !/[.!]\s*$/.test(t));
    const parts = t.split(/,\s*|\s+(?=(?:but|however|though|although)\b)/i).filter((p) => p.trim());
    let afterBut = false;
    parts.forEach((p, i) => {
      if (/^(?:but|however|though|although)\b/i.test(p.trim())) afterBut = true;
      const last = i === parts.length - 1;
      out.push({ text: p, question: question && (last || QUESTION_START.test(p)), afterBut });
    });
  }
  return out;
}

function acceptIn(clause: string, re: RegExp): boolean {
  const g = new RegExp(re.source, "gi");
  for (const m of clause.matchAll(g)) {
    const lead = clause.slice(0, m.index ?? 0);
    if (NEGATOR.test(lead)) continue;
    return true;
  }
  return false;
}

/* ----------------------------------------------------------------------------------------------
 * 5. Topics the brief does not cover
 * -------------------------------------------------------------------------------------------- */

type Topic = { name: string; res: RegExp[]; coveredBy?: RegExp };

const TOPICS: Topic[] = [
  {
    name: "exclusivity",
    res: [
      /exclusiv\w*/i,
      /\bnon[\s-]?compete\b/i,
      /\bcompeting\s+(?:\w+\s+)?brands?\b/i,
      /\bcompetitors?\b/i,
      /\b(?:avoid|refrain\s+from|(?:can|could|may|should|won'?t|can'?t|cannot|not|n'?t|stop|allowed\s+to)\s+(?:i\s+|we\s+)?(?:be\s+)?(?:work(?:ing)?|promot\w*|collaborat\w*|partner\w*|endors\w*|post\w*))\b[^.\n?!]{0,25}\b(?:other|competing|rival|similar)\s+(?:\w+\s+)?brands?\b/i,
      /\bonly\s+(?:work|promote|post|collab\w*)\s+(?:with|for)\s+(?:you|glowleaf)\b/i,
      /\block[- ]?in\s+period\b/i,
    ],
    coveredBy: /exclusiv/i,
  },
  {
    name: "content reuse / ad usage rights",
    res: [
      /\busage\s+rights?\b/i,
      /\bcontent\s+rights?\b/i,
      /\bad\s+rights?\b/i,
      /\bre-?us(?:e|ed|ing|age)\b/i,
      /\bre-?purpos\w*/i,
      /\bwhite-?list\w*/i,
      /\bspark\s+ads?\b/i,
      /\bpaid\s+(?:ads?|media|usage|use|promotion)\b/i,
      /\blicen[cs]\w*/i,
      /\bperpetu\w*/i,
      /\bad(?:vert\w*)?\s+usage\b/i,
      /\bcommercial\s+(?:use|usage|rights?)\b/i,
      /\bdark\s+posts?\b/i,
      /\b(?:use|used|using|usage|run|running|boost\w*|promot\w*|amplif\w*)\b[^.\n?!]{0,40}\b(?:ads?|adverts?|advertis\w+)\b/i,
      /\b(?:ads?|advertis\w+)\b[^.\n?!]{0,15}\b(?:extra|additional|usage|separate|cost\w*|charge\w*|rate)\b/i,
      /\bownership\s+of\s+(?:the\s+|my\s+)?content\b|\bown\s+the\s+content\b/i,
      /\braw\s+(?:files?|footage)\b/i,
    ],
    coveredBy: /\busage\s+rights?\b|\bre-?use\b|\blicen[cs]\w*|\bwhitelist\w*|\bads?\b|\badvertis\w*/i,
  },
  {
    name: "deadline change",
    res: [
      /\b(?:extend|extension|push|postpone|move|change|shift|re-?schedul\w+)\b[^.\n]{0,30}\b(?:deadline|posting\s+date|post\s+date|due\s+date)\b/i,
      /\bdeadline\b[^.\n]{0,30}\b(?:extend\w*|extension|too\s+(?:tight|short|early|soon)|later)\b/i,
      /\bneed\s+more\s+time\s+(?:to|for)\s+(?:post|deliver|shoot|create)\b/i,
      /\bcan'?t\s+(?:post|deliver)\s+(?:by|before)\b/i,
    ],
  },
  {
    name: "payment terms / advance",
    res: [
      /\badvance\s+(?:payment|fee|amount|pay)\b/i,
      /\b(?:payment|fee|amount|pay)\s+(?:in\s+)?advance\b/i,
      /\bup-?front\b/i,
      /\bpayment\s+(?:terms|schedule|cycle)\b/i,
      /\bmilestone\s+payment/i,
      /\bnet\s*\d{2}\b/i,
      /\b\d{2,3}\s*%\s*(?:advance|up-?front|before)\b/i,
      /\bpaid\s+before\s+(?:posting|i\s+post|the\s+post)\b/i,
    ],
  },
  {
    name: "free products / barter",
    res: [/\bbarter\b/i, /\bgifted\s+products?\b/i, /\bfree\s+(?:products?|samples?|hamper|kit|skincare)\b/i, /\bpr\s+(?:hamper|kit|package)\b/i, /\bextra\s+products?\b/i],
  },
  {
    name: "change to deliverables",
    res: [
      /\bonly\s+(?:post|make|shoot|create)\s+\d/i,
      /\bcan\s+only\s+(?:post|make|shoot|create)\b/i,
      /\binstead\s+of\s+(?:the\s+)?(?:\d|one|two|three|a\s+reel|reels?|stor)/i,
      /\b(?:fewer|less)\s+(?:reels?|stories|posts?|videos?|deliverables)\b/i,
      /\b(?:reduce|cut|lower)\s+(?:the\s+)?(?:number\s+of\s+)?(?:deliverables|reels|stories|posts)\b/i,
    ],
  },
];

const NEG_LEAD = new RegExp(
  "(?:\\b(?:no|not|without|never)\\s+(?:(?:need|needed|require[sd]?|requirement|looking|asking|interested|expecting|wanting|want|keen)\\s+(?:for|in|of)\\s+)?|\\b(?:don'?t|do\\s+not|doesn'?t|won'?t|wouldn'?t|isn'?t|aren'?t)\\s+(?:need|want|require|expect|offer|do|ask(?:ing)?\\s+for|look(?:ing)?\\s+for)\\s+)(?:(?:any|the|an?|your|ur)\\s+)?(?:\\w+(?:\\s+\\w+)?\\s*(?:,|\\bor\\b|\\band\\b|\\/)\\s+(?:(?:any|the|an?)\\s+)?)?$",
  "i",
);
const NEG_TAIL = /^\w*\s*(?:is\s+|are\s+)?(?:not|isn'?t|aren'?t|no\s+longer)\s+(?:needed|required|necessary|a\s+(?:must|requirement)|an\s+issue|a\s+problem)/i;
const PRICED_TAIL = /^[^.\n?!]{0,30}?(?:for\s+(?:less\s+than|under|below)|costs?|is\s+extra|extra|separate(?:ly)?|charge|surcharge|at\s+(?:rs|₹|\d)|(?:it'?s|is|=|for|at|of)\s*(?:rs\.?|₹|inr)?\s*\d)/i;

/** Topics the creator raises that the brief (deliverables text) does not already cover. */
export function findUncoveredTopics(text: string, brief: string): string[] {
  const found: string[] = [];
  for (const t of TOPICS) {
    if (t.coveredBy && t.coveredBy.test(brief)) continue;
    let raised = false;
    for (const re of t.res) {
      const g = new RegExp(re.source, "gi");
      for (const m of text.matchAll(g)) {
        const at = m.index ?? 0;
        const lead = text.slice(Math.max(0, at - 40), at);
        const tail = text.slice(at + m[0].length, at + m[0].length + 40);
        const priced = PRICED_TAIL.test(tail) || /\b(?:unless|only\s+if|provided|as\s+long\s+as)\b/i.test(lead);
        const ruledOut = NEG_LEAD.test(lead) || NEG_TAIL.test(tail);
        if (!ruledOut || priced) {
          raised = true;
          break;
        }
      }
      if (raised) break;
    }
    if (raised && !found.includes(t.name)) found.push(t.name);
  }
  return found;
}

/* ----------------------------------------------------------------------------------------------
 * 6. Putting it together
 * -------------------------------------------------------------------------------------------- */

/** Turn a reply into an intent, an asked fee and any out-of-brief topics. */
export function understand(rawBody: string, brief = "", ctx: ReplyContext = {}): Understanding {
  const cleaned = normalize(stripQuoted(String(rawBody ?? "")));
  if (!cleaned.trim()) return { intent: "unclear", asked_fee: null, topics: [], note: "Empty reply" };

  if (AUTO_REPLY.test(cleaned)) {
    return { intent: "auto_reply", asked_fee: null, topics: [], note: "Automatic reply, not an answer" };
  }
  if (OPT_OUT.some((re) => re.test(cleaned))) {
    return { intent: "opt_out", asked_fee: null, topics: [], note: "Asked not to be emailed again" };
  }

  // Pleasantries out of the way: "No problem" is a yes-word, "Thanks for thinking of me" is filler.
  const text = cleaned.replace(POSITIVE_IDIOMS, " fine ").replace(THANKS_FILLER, " ").replace(/[ \t]+/g, " ").trim();
  const clauses = splitClauses(text);
  const topics = findUncoveredTopics(text, brief);

  const statementClauses = clauses.filter((c) => !c.question);
  const strongAccept = statementClauses.some((c) => acceptIn(c.text, STRONG_ACCEPT)) || SHORT_ACCEPT.test(text);
  const weakAccept = statementClauses.some((c) => acceptIn(c.text, WEAK_ACCEPT));
  const anyAccept = strongAccept || weakAccept;
  const declined = DECLINE.some((re) => re.test(text)) || clauses.some((c) => /^\W*(?:no+|nope|nah)\W*$/i.test(c.text));
  const pureDecline = PURE_DECLINE.test(text);
  const hardHedge = HARD_HEDGE.test(text);
  const softHedge = SOFT_HEDGE.test(text);
  const hasQuestion = clauses.some((c) => c.question);
  const blockingQuestion = BLOCKING_QUESTION.test(text);
  const conditional = /\b(?:unless|provided|as\s+long\s+as|only\s+if|on\s+condition)\b/i.test(text);
  const fr = readFee(text, ctx, strongAccept && !hardHedge);
  const wantsMore = fr.wantsMore || WANTS_MORE.some((re) => re.test(text));

  // 1. Out-of-brief asks go to the manager, unless the creator plainly refuses the whole thing.
  if (topics.length && !(pureDecline && !anyAccept && fr.fee === null && !/\b(?:unless|if|but|only)\b/i.test(text))) {
    return { intent: "unclear", asked_fee: fr.fee, topics, wants_more: wantsMore, note: `Raised ${topics.join(", ")}, which the brief does not cover` };
  }

  // 2. A claim that we offered or agreed a different figure is not a yes.
  if (fr.offerMismatch && fr.fee === null) {
    return { intent: "unclear", asked_fee: null, topics, wants_more: wantsMore, note: "Quoted a fee we never offered" };
  }

  // 3. A figure the creator is asking for.
  if (fr.ambiguous) {
    return { intent: "unclear", asked_fee: null, topics, wants_more: wantsMore, note: "Gave several figures or a relative amount; need one fee" };
  }
  if (fr.fee !== null) {
    const isStanding = ctx.standing_fee !== undefined && fr.fee === ctx.standing_fee;
    const committed =
      /\b(?:need|want|ask|charge|rate|expect|fee|only|minimum|for\s+you|works|fine|ok(?:ay)?|deal|do\s+it|can\s+do|happy|good|go\s+with|settle|accept|is\s+my|my\s+(?:rate|fee|price|quote))\b/i.test(text) ||
      anyAccept;
    if (hardHedge && !/\b(?:need|want|charge|rate|expect|minimum)\b/i.test(text)) {
      return { intent: "unclear", asked_fee: fr.fee, topics, wants_more: wantsMore, note: "Mentioned an amount but did not commit" };
    }
    if (isStanding && !committed) {
      return { intent: "unclear", asked_fee: null, topics, wants_more: wantsMore, note: "Mentioned our fee without saying yes" };
    }
    if (blockingQuestion && !committed) {
      return { intent: "unclear", asked_fee: fr.fee, topics, wants_more: wantsMore, note: "Asked about the offer instead of answering" };
    }
    return {
      intent: "counter",
      asked_fee: fr.fee,
      topics,
      note: fr.relative ? `Asked for ${fr.fee} (the offer plus an extra amount)` : `Asked for a fee of ${fr.fee}`,
    };
  }

  // 4. Refusals and "I want more" without a number.
  if (declined && anyAccept && !wantsMore) {
    return { intent: "unclear", asked_fee: null, topics, note: "Mixed signals (yes and no)" };
  }
  if (wantsMore && !pureDecline) {
    return { intent: "unclear", asked_fee: null, topics, wants_more: true, note: declined ? "Turned down the fee and wants more" : "Wants a higher fee but did not name one" };
  }
  if (declined) return { intent: "decline", asked_fee: null, topics, note: "Declined" };

  // 5. A clear yes to the fee on the table.
  if (anyAccept) {
    const butClause = clauses.some((c) => c.afterBut && (HARD_HEDGE.test(c.text) || SOFT_HEDGE.test(c.text) || c.question));
    const weakOnly = !strongAccept;
    const blocked =
      hardHedge ||
      blockingQuestion ||
      conditional ||
      butClause ||
      (weakOnly && (softHedge || hasQuestion)) ||
      (!SHORT_ACCEPT.test(text) && /\bif\s+you\s+(?:can|could|would|increase|raise|pay|give|agree)\b/i.test(text));
    if (!blocked) return { intent: "accept", asked_fee: null, topics, note: "Accepted the offered fee" };
    return { intent: "unclear", asked_fee: null, topics, note: "Said yes but with a hedge, condition or question" };
  }

  if (hardHedge || softHedge || hasQuestion) {
    return { intent: "unclear", asked_fee: null, topics, note: "Hedged or asked a question instead of answering" };
  }
  return { intent: "unclear", asked_fee: null, topics, note: "Could not tell what the creator wants" };
}
