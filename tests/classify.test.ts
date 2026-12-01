import { describe, expect, it } from "vitest";
import { pickAskedFee, stripQuoted, understand } from "../lib/classify";

const BRIEF = "1 Reel and 2 Stories Glow Serum Launch";
const u = (s: string) => understand(s, BRIEF);

describe("fee extraction", () => {
  it.each([
    ["I'd need ₹12,000 for this", 12000],
    ["my rate is 25k", 25000],
    ["Rs. 12000/- works", 12000],
    ["INR 15,000 please", 15000],
    ["Can you do 1.5 lakh?", 150000],
    ["twelve thousand rupees", 12000],
    ["12-15k is my range", 15000],
    ["I usually charge 18k but for you 15k", 15000],
    ["Other brands pay me 20k, so I want 18,000", 18000],
  ])("%s -> %s", (text, fee) => expect(pickAskedFee(text)).toBe(fee));

  it.each([
    "I have 50k followers and 2 reels done",
    "Yes, I can post by 15 December",
    "Call me on 9876543210",
    "Other brands pay me 20k",
    "I got 3 stories ready",
  ])("ignores non-fee numbers: %s", (text) => expect(pickAskedFee(text)).toBeNull());

  it("ignores quoted history", () => {
    const reply = "Sounds good\n\nOn Tue, 1 Dec 2026, Glowleaf wrote:\n> Fee: ₹10,000";
    expect(stripQuoted(reply)).toBe("Sounds good");
    expect(u(reply).asked_fee).toBeNull();
  });
});

describe("intent", () => {
  it.each([
    "Yes!", "Sure, happy to do it", "Sounds good, count me in", "Agreed.", "Okay let's do it",
    "haan ji theek hai", "I'm in. Looking forward to it.",
  ])("accept: %s", (t) => expect(u(t).intent).toBe("accept"));

  it.each([
    "No thanks", "Not interested", "Unfortunately I can't take this one", "I'll pass", "no", "Nahi, busy hu",
  ])("decline: %s", (t) => expect(u(t).intent).toBe("decline"));

  it.each([
    "Maybe", "Let me think about it", "Not sure yet", "what is the product exactly?", "Will check and let you know", "hmm",
    "Can you tell me more about the deliverables?",
  ])("unclear: %s", (t) => expect(u(t).intent).toBe("unclear"));

  it("reads a counter", () => {
    const r = u("I'd need ₹12,000 for this");
    expect(r.intent).toBe("counter");
    expect(r.asked_fee).toBe(12000);
  });

  it("does not treat a hedged amount as a commitment", () => {
    expect(u("maybe 12k?").intent).toBe("unclear");
  });

  it("a yes-but-more-money is a counter, not an acceptance", () => {
    const r = u("Yes, but I'd need 15,000");
    expect(r.intent).toBe("counter");
    expect(r.asked_fee).toBe(15000);
  });

  it("references to audience or other offers are not asks", () => {
    expect(u("No, I have 400k followers and other offers at 30k").intent).toBe("decline");
  });

  it.each([
    "Please stop emailing me", "Don't contact me again", "unsubscribe", "Remove me from your list", "no more emails please",
  ])("opt out: %s", (t) => expect(u(t).intent).toBe("opt_out"));
});

describe("out-of-brief topics", () => {
  it.each([
    ["Yes at that fee. Will you want exclusivity?", "exclusivity"],
    ["I'll need extra for exclusivity", "exclusivity"],
    ["Fine, but can you reuse my reel in your ads?", "content reuse / ad usage rights"],
    ["What are the usage rights? I'd also like paid ads rights", "content reuse / ad usage rights"],
    ["Can we extend the deadline to the 20th?", "deadline change"],
    ["I need 50% advance", "payment terms / advance"],
  ])("%s", (t, topic) => expect(u(t).topics).toContain(topic));

  it("does not escalate when the creator rules it out", () => {
    expect(u("Yes, 10000 is fine. No exclusivity needed from my side").topics).toEqual([]);
  });

  it("does not escalate when the brief already covers it", () => {
    expect(understand("Is exclusivity needed?", "1 Reel, 30 days exclusivity").topics).toEqual([]);
  });
});
