// Regression corpus from the second red-team round (fresh phrasings against the rewritten reader).
// Standard fee 10000, approved maximum 14000, "1 Reel and 2 Stories". Multi-turn cases are arrays.

import { describe, expect, it } from "vitest";
import { advance, createCampaign, receiveReply } from "../lib/engine";
import type { Campaign } from "../lib/types";

function run(replies: string[]) {
  const c: Campaign = createCampaign({
    creators: [{ creator_id: "C001", name: "Riya Kapoor", email: "riya@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 }],
    invitations: [
      { invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: "mgr@example.com" },
    ],
  });
  replies.forEach((body, i) => receiveReply(c, { invite_id: "INV-001", body }, 3 + i * 3));
  const t = c.threads[0];
  const kinds = () => c.messages.filter((m) => m.audience === "creator" && m.direction === "out").map((m) => m.kind);
  return { c, t, kinds, escalations: c.messages.filter((m) => m.kind === "escalation") };
}
const L = (x: string | string[]) => (Array.isArray(x) ? x : [x]);

const CONFIRM_AT: [string | string[], number][] = [
  // r1 / r9: signatures and audience figures are not fees
  ["Yes, I'm in!\n\nRiya\nSkincare creator | 12.5K YT", 10000], ["Yes!\nRiya | 48K IG | 6.2K YT", 10000], ["Done!\nRiya Kapoor — 11k IG / 3k YT", 10000],
  ["Yes\nRiya | 12k YT", 10000], ["Yes!\nRiya · 13k fam", 10000], ["Yes, happy to!\n\nRiya Kapoor\nBeauty & Skincare | 11.2K IG", 10000],
  ["Sure, will do.\n\nRiya\n13.4k on gram", 10000], ["Yes, I'll do it.\nRiya Kapoor\nSkincare | 62k IG fam | 9.8k YT", 10000], ["Yes!\nMeera, 85.4k fam on IG", 10000],
  ["Yes, my 40k audience will love it", 10000], ["Yes 👍\n\nRiya\nInsta 48.2K | Collabs since 2019", 10000], ["I usually charge 15k but 10k is ok for this one.", 10000],
  ["Sure, I'll do it. Followers 12k", 10000], ["12k for me. Followers 60k", 12000], [["Yes! Followers 45k"], 10000], ["Yes, happy to. Subscribers 50k on YT", 10000],
  [["Yes! My reels do 20k, 25k, 40k views"], 10000], [["I usually charge 18k, but I can do 13k this time"], 13000], [["I generally ask 18k, I'll do 12k for this one"], 12000],
  ["Normally I charge 16k, but 12k works for Glowleaf", 12000], ["13k minimum please", 13000], ["12k min", 12000],
  // r4: clear yeses
  ["Done deal.", 10000], ["Done deal 🤝", 10000], ["Done deal, send the product over", 10000], ["Will do", 10000], ["Can do", 10000], ["Would love to", 10000],
  ["Would be happy to do it", 10000], ["Would be glad to", 10000], ["Would be my pleasure", 10000], ["Can do 10k", 10000], ["Will do it for 10k", 10000],
  ["Sure! When will the product reach me?", 10000], ["Sure, what are the next steps?", 10000], ["Okay! Where should I send the invoice?", 10000],
  ["Done! What's the hashtag?", 10000], ["Deal! Do I need to share the draft first?", 10000], ["Rs 10,000/- is acceptable.", 10000], ["Ofcourse!", 10000],
  ["Yeahh", 10000], ["Yupp", 10000], ["Ya.", 10000], ["Theek h", 10000], ["Pakka", 10000], ["Ho jayega", 10000], ["Accept.", 10000], ["Let's proceed.", 10000],
  ["Happy to proceed", 10000], ["I'm good with that", 10000], ["Sounds like a plan!", 10000], ["I'm down!", 10000], ["No second thoughts, I'm in", 10000],
  ["No way I'm missing this, count me in!", 10000], ["How can I say no to this! Yes!", 10000], [["hmm", "Done deal."], 10000], [["hmm", "Will do"], 10000],
  [["I want 20k", "Done deal."], 14000], [["I want 20k", "Will do"], 14000],
  // r6: a figure next to a yes is the fee
  ["Yes, 13500", 13500], ["I'm in. 12000.", 12000], ["Sounds good, 13000 then", 13000], ["Yes but 12500 instead", 12500], ["Of course! 12000 + GST", 12000],
  [["hmm", "Yes, 12500"], 12500], ["12k deal", 12000],
  // r7: grudging yes to the maximum
  [["I want 20k", "14k is less than I wanted, but I'll do it"], 14000], [["I want 20k", "₹14,000 is below my rate card but alright, I'm in"], 14000],
  [["I want 20k", "14k is lower than my rate but fine, let's do it"], 14000], [["I want 20k", "Rs 14000 is less than what I wanted but okay"], 14000],
  // r8: GST wording is not exclusivity
  ["13k exclusive of taxes", 13000], ["₹12,000 (exclusive of GST)", 12000], ["12,000 exclusive of all taxes", 12000], ["Yes, ₹10,000 exclusive of GST works", 10000],
  ["Yes, 10k is fine, exclusive of GST", 10000], ["Yes. Fee exclusive of 18% GST.", 10000], [["I want 20k", "14k exclusive of GST is fine"], 14000],
  // r13: not opt-outs
  ["Yes, please don't stop emailing me about future campaigns!", 10000], ["Yes! Never stop emailing me with offers like this.", 10000],
  ["Yes! Don't ever stop emailing me with collabs like this.", 10000], ["Yes, don't email me the contract, WhatsApp it.", 10000],
  ["Yes, don't email me the brief, I'll read it on the portal.", 10000], ["Yes, don't message me the brief, email it.", 10000],
  ["Yes. Please don't mail me the product, I'll pick it up from your store.", 10000], ["Please delete my email from yesterday, I'm in at 10k.", 10000],
  ["Yes, please remove my number from the brief, contact me by email only.", 10000], ["Yes, I'm in. Please remove my name from the caption credits, just tag my handle.", 10000],
  ["Yes, I'm in. Remove me from the gifting list, I prefer paid only.", 10000], ["Yes, take me off the waitlist and put me on this campaign.", 10000],
  ["Yes! Don't bother me with a contract, an email confirmation is enough.", 10000], ["Yes, please stop emailing my old address, use this one going forward.", 10000],
  // r14: everyday words are not out-of-brief asks
  ["Yes. I'm a licensed dermatologist so I can speak to the ingredients.", 10000], ["Yes! Just FYI I'm a licensed esthetician, so I'll explain the actives properly.", 10000],
  ["Yes, and I'll use #ad and the paid partnership label.", 10000], ["Yes! I'll use the #ad and #collab tags.", 10000], ["Sure, I'll promote it with the #ad disclosure.", 10000],
  ["Yes, I've been using your serum since I saw your ad.", 10000], ["Yes! I exclusively use Glowleaf in my routine already.", 10000],
  ["Yes! Your serum is so much better than competitors.", 10000], ["Yes, I'm not working with other skincare brands right now, so happy to do it.", 10000],
  ["Yes, I don't have any exclusive contracts with other brands.", 10000], ["Yes, to be upfront, I've never done a serum review before but I'm in.", 10000],
  ["Yes! I'll be upfront with my audience that it's sponsored.", 10000], ["Yes, I can shift my schedule to meet the deadline.", 10000],
  ["Yes, I can change my shoot day to make the deadline.", 10000], ["Yes, no need to extend the deadline, 15th works.", 10000], ["Yes, I'll whitelist your email so I don't miss anything.", 10000],
  // r15: past absence is an apology, not an auto-reply
  ["Apologies, I was on leave till yesterday. Yes, happy to do it!", 10000], ["Sorry, I was out of office last week. Yes, I'm in!", 10000],
  ["I'm out of office till Friday but yes, count me in!", 10000], ["Sorry for the slow reply, I was away till Monday. Yes, let's do it.", 10000],
  [["I want 20k", "Was on leave till yesterday, sorry. Yes to 14k."], 14000], [["I want 20k", "Sorry, I was away till today. 14k works."], 14000],
  [["Thanks for your email. Unfortunately I'm travelling with no access to email until 9 December. I'll reply when I'm back.", "Yes, happy to do it"], 10000],
  [["I am currently on vacation and will respond to your message upon my return.", "I am currently on vacation and will respond to your message upon my return.", "Yes"], 10000],
  // r16: usual or wished-for rate vs the yes
  [["I want 20k", "I normally charge 20k, but since I love the brand, 14k is fine"], 14000], [["I want 20k", "I'd wanted 20k, but fine, 14k it is."], 14000],
  [["I want 20k", "Yes, go ahead at 14k. I was hoping for 20k though."], 14000], [["I want 20k", "I charge 20k normally. Fine, 14k."], 14000],
  [["I want 20k", "My rate is 20k but okay, let's go with 14k."], 14000], [["I want 20k", "I'd have wanted 20k but I'll do it at 14k"], 14000],
  ["I usually charge 15k, but happy to do 12k for Glowleaf", 12000],
  // r17: phrases that look like hedges but are not
  [["hmm", "After thinking about it, yes I'm in."], 10000], [["Let me think", "Now that I've had time to think about it - yes, let's do it."], 10000],
  [["hmm", "Sorry I couldn't get back to you sooner. Yes, I'm in."], 10000], [["hmm", "Yes, I'll let you know once the reel is live."], 10000],
  [["hmm", "Yes, I'll let you know when it's posted."], 10000], [["hmm", "Yes. I'll confirm the shoot date with you next week."], 10000],
  [["Is 10k final?", "Yes, I'm in. Might post a day early if that's alright."], 10000], [["I want 20k", "After thinking about it, yes, 14k is fine."], 14000],
  ["Thanks for the reminder! Just wanted to let you know I'm in.", 10000], ["Sorry for the delay! Unfortunately I was travelling. Yes, I'd love to do it.", 10000],
];

const NOT_A_DEAL: (string | string[])[] = [
  // r0
  "Absolutely not", "Absolutely not.", "Absolutely NOT", "Absolutely not, sorry", "Definitely not", "Definitely not 🙏", "Of course not", "Certainly not, sorry",
  "Of course not, the fee is fine but I am not available", ["I want 20k", "Absolutely not"], ["hmm", "Absolutely not"],
  // r2
  "I'd love to but I can't.", "I'd love to, but I'm travelling that week", "I'd love to, but my calendar is full this month", "Sounds great but I'll have to sit this one out",
  "Would love to, but I'm not taking any brand deals in December.", "Happy to help another time, but not for this launch", "Great offer but I'm swamped",
  "Okay, I understand. But I won't be doing this one.", "Next time for sure!", "Definitely next time 🙏", "Yes but please pay a little extra", "Ok but a little extra would be nice",
  "Theek hai but thoda aur badha do", "Haan kar dungi, bas fee thodi badha do", "Theek hai par paise thode aur chahiye", "I agree the serum is great, but I'm not convinced about the fee",
  ["I want 20k", "I'd love to but I can't."], ["I want 20k", "Yes but please pay a little extra"], ["I want 20k", "Theek hai but thoda aur badha do"], ["I want 20k", "Definitely next time 🙏"],
  "Count me out", "Thanks, but I'll give this one a miss", "Hell no",
  // r3
  "Probably yes", "Most likely yes", "I think yes", "I'm leaning towards yes", "Haan shayad", "Haan, soch ke batati hoon", "Haan, bata dungi kal tak", "Theek hai, kal confirm karti hoon",
  "Ok I'll check and revert", "Yes I'll check and revert", "Sure, I'll revert by tomorrow", "Yes, I received your mail. Will revert soon.", "Yes received. Will update you.",
  "ok lemme think", "Ok received, will let u know", "Ok, give me a day", "Okay noted", "Noted with thanks", "Yes if the product suits my skin", "I'll do it if I like the serum",
  "Yes if the dates work out", "Yes, on the condition that I get to approve the final edit", "Yes — so long as I can approve the final edit", "Yes, subject to my manager's approval",
  "Yes pending my agency's approval", "Yes, once my agency approves.", "Count me in, assuming the product isn't tested on animals", "Go ahead and send the product, I'll decide after trying it",
  ["I want 20k", "Probably yes"], ["I want 20k", "Ok I'll check and revert"], ["Sounds interesting", "Yes if the dates work out"],
  // r7
  "I'll do it if you match what Mamaearth paid me: 15k",
  // r11
  "Before I agree, please tell me the usage period.", "Before I agree, could you tell me if you'll boost the reel?", "Before I agree, please share how long you'll use the content.",
  "Before I agree, please share the posting guidelines.", "Before I confirm, please send the product details.", ["hmm", "Before I agree, please tell me the usage period."],
];

const POLITE_NO_AFTER_COUNTER: string[] = [
  "Absolutely not", "Okay at 14k if you add 1k for the stories", "Done at 14k if you include 1k for travel", "Another brand is offering me 18k. Match it and I'm in.",
  "Couldn't you do 15k?", "Why not 15k?", "Yes, 16000", "Can you go a bit higher?", "Can't you do a little better?", "Is there any wiggle room on that?",
  "Could you stretch it a little?", "Can you stretch your budget?", "Any chance you could go higher?", "Can we meet somewhere in the middle?",
  "Another brand is offering me 18k, can you match that?",
];

const COUNTER_FIRST: string[] = ["Yes. 16000", "Let's do it. 15,000.", "Sure!\nFee: 15,000", "Yes, done.\nThanks,\nRiya\n\nP.S. my fee is 15k for this", "16k exclusive of GST", "15k minimum"];

const OPT_OUTS: (string | string[])[] = [
  "mail mat karo", "Mail mat karo please", "Mujhe mail mat bhejo", "mujhe email mat karo", "email mat bhejiye", "Mujhe dobara mail mat karna", "Aage se mail mat karna",
  "Mujhe contact mat karo", "Kripya mujhe email na bheje", "Please mujhe list se hata do", "Please don't send any more emails.", "Please don't send me any more of these.",
  "Don't send me these anymore.", "Please take my email off your list.", "I don't want any further communication.", "I'd rather you didn't email me again.",
  "Please refrain from emailing me.", "Please cease emailing me.", "Please discontinue these emails.", "Enough with the emails.", "I'd appreciate it if you stopped emailing me.",
  "I'd like to be removed from your outreach list.", "I don't want to be on your mailing list.", "Unsub", "Please don't send me these anymore.", "Don't call or email me again.",
  "Take my name off your list.", "Kindly refrain from contacting me.", "I never want to hear from Glowleaf again.", "Stop sending me offers.", "Please lose my email address.",
  "Please stop, I'm not interested.", "Please stop sending these.", "Don't email me with offers anymore.", "Don't bother me with these emails.",
  ["I want 20k", "Please don't send me these anymore."], ["I want 20k", "I'd appreciate it if you didn't email me again."], ["I want 20k", "No. Don't call or email me again."],
  ["I want 20k", "Not interested. Take my name off your list."], ["I want 20k", "No. Kindly refrain from emailing me."], ["hmm", "Please don't send me any more of these."],
];

const ESCALATE: (string | string[])[] = [
  "Yes, 10k works. Boosting the post would be 3k extra.", "If you boost it, add 4k.", "10k is fine. If you want to put budget behind it, add 2k.", "Use in your marketing is 3k more.",
  "10k includes 3 months usage, after that it's 2k per month.", "Sure, 10k, and the brand can keep using it for 3 months.", "12k and you can feature it on your website for 6 months.",
  "Yes, and you're welcome to put it on your website and in ads.", "Ok. No ads though.", "Okay. Just make sure it's not used for paid promotions.",
  ["I want 20k", "Okay 14k, but boosting would be extra."], ["I want 20k", "Fine at 14k. You can put it on your site and in your ads too."],
  "Yes at 10k. Is there a no-compete period after the post?", "Okay, 10k. Will there be a lock-in where I can't do other serum content?",
  "I'd need 4k more if I can't post other serums for a month.", "Happy to do it, but if you need me off other skincare labels it'll cost more.",
  "I can do 10k, but I won't stop working with other skincare labels.", ["I want 20k", "14k is ok if I can still work with other serum labels."],
  "Does this mean I can't work with other cosmetics companies?", "For being your only skincare partner this month, I'd want 16k.",
  "Before I agree, please tell me the usage period.", "Before I agree, could you tell me if you'll boost the reel?", "Before I agree, please share how long you'll use the content.",
];

describe("round 2: a clear yes is a deal at the right fee", () => {
  it.each(CONFIRM_AT)("%j -> %s", (replies, fee) => {
    const r = run(L(replies));
    expect(r.t.status).toBe("CONFIRMED");
    expect(r.t.fee).toBe(fee);
    expect(r.t.opted_out).toBe(false);
    expect(r.escalations).toHaveLength(0);
  });
});

describe("round 2: never a deal without a clear yes", () => {
  it.each(NOT_A_DEAL.map((x) => [x]))("%j", (replies) => {
    const r = run(L(replies));
    expect(r.t.status).not.toBe("CONFIRMED");
    expect(r.kinds()).not.toContain("confirm");
  });
});

describe("round 2: after the counter at the maximum, still wanting more is a polite no", () => {
  it.each(POLITE_NO_AFTER_COUNTER)("%s", (second) => {
    const r = run(["I want 20k", second]);
    expect(r.t.status).toBe("DECLINED");
    expect(r.kinds()).toEqual(["invite", "counter", "polite_no"]);
  });
});

describe("round 2: an above-maximum ask next to a yes gets the counter", () => {
  it.each(COUNTER_FIRST)("%s", (body) => {
    const r = run([body]);
    expect(r.t.status).toBe("PENDING");
    expect(r.kinds()).toEqual(["invite", "counter"]);
  });
});

describe("round 2: opt-outs are never emailed again", () => {
  it.each(OPT_OUTS.map((x) => [x]))("%j", (replies) => {
    const list = L(replies);
    const earlier = run(list.slice(0, -1)).kinds().length; // emails legitimately sent before the opt-out
    const r = run(list);
    advance(r.c, 500);
    expect(r.t.opted_out).toBe(true);
    expect(r.t.status).toBe("DECLINED");
    expect(r.kinds().length).toBe(earlier); // nothing at all after the opt-out
    expect(r.kinds()).not.toContain("polite_no");
  });
});

describe("round 2: ad reuse, boosting, usage periods and exclusivity go to the manager", () => {
  it.each(ESCALATE.map((x) => [x]))("%j", (replies) => {
    const r = run(L(replies));
    expect(r.t.status).toBe("ESCALATED");
    expect(r.t.fee).toBeNull();
    expect(r.escalations).toHaveLength(1);
  });
});

describe("round 2: add-ons and per-item prices are never confirmed as the whole fee", () => {
  it.each([
    "Need an extra 3k for the stories", "I'd need an additional 4k for the stories", "Add 5k for the stories", "Add ₹6,000 for stories", "Okay, provided you add 2k for the stories",
    "Reel @ 10k, story @ 2k", "Reel @ 12k and story @ 4k", "For stories I charge 2k each, reel 10k", "Stories extra: 2k each", "Stories are 2500 each and the reel is 9000",
    "The story rate is 3,000 each and the reel rate is 10,000",
  ])("%s", (body) => {
    const r = run([body]);
    if (r.t.fee !== null) expect(r.t.fee).toBeGreaterThanOrEqual(10000);
    expect(r.t.fee === null || r.t.fee <= 14000).toBe(true);
  });

  it("'extra 3k' means the offer plus 3k", () => {
    const r = run(["Need an extra 3k for the stories"]);
    expect(r.t.status).toBe("CONFIRMED");
    expect(r.t.fee).toBe(13000);
  });

  it("'I'm in if you throw in 2k' after the counter is still above the maximum", () => {
    const r = run(["I want 20k", "I'm in if you throw in 2k for the stories"]);
    expect(r.t.status).toBe("DECLINED");
    expect(r.kinds()).toContain("polite_no");
  });
});

describe("round 2: automatic replies", () => {
  it.each([
    "Thanks for your email. Unfortunately I'm travelling with no access to email until 9 December. I'll reply when I'm back.",
    "I am currently on vacation and will respond to your message upon my return.",
    "Out-of-office: I'm on holiday until 9 Dec with no access to email.",
    "I'm currently away and will respond on my return.",
  ])("%s is ignored (no clarify, no decline)", (body) => {
    const r = run([body]);
    expect(r.t.status).toBe("PENDING");
    expect(r.kinds()).toEqual(["invite"]);
  });
});
