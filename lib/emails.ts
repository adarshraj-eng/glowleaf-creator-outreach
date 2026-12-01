// Email wording. Every creator-facing subject starts with the invite ID, e.g. "[INV-001] ...".
// Manager emails follow the brief exactly: "ESCALATION [INV-004]" and "Creator outreach summary".

import type { Creator, Invitation, Thread } from "./types";

export const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const first = (name: string) => name.trim().split(/\s+/)[0] || "there";
const tag = (inv: Invitation) => `[${inv.invite_id}]`;
const SIGN = "Warm regards,\nGlowleaf Creator Partnerships";

function briefBlock(inv: Invitation, fee: number) {
  return [
    `Campaign: ${inv.campaign}`,
    `What we'd love you to create: ${inv.deliverables || "to be confirmed"}`,
    `Post by: ${inv.post_deadline || "to be confirmed"}`,
    `Fee: ${rupees(fee)}`,
  ].join("\n");
}

export function inviteEmail(inv: Invitation, c: Creator, fee: number) {
  return {
    subject: `${tag(inv)} Collaboration invite: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Glowleaf would love to work with you on a new campaign.`,
      ``,
      briefBlock(inv, fee),
      ``,
      `If this works for you, just reply "yes". If you'd like a different fee, tell us the amount you have in mind. If it's not for you, a quick "no" is perfectly fine.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function reminderEmail(inv: Invitation, c: Creator, fee: number) {
  return {
    subject: `${tag(inv)} Reminder: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `A gentle nudge on our invitation, in case it got buried.`,
      ``,
      briefBlock(inv, fee),
      ``,
      `Reply "yes" to accept, tell us the fee you have in mind, or reply "no" if it isn't a fit.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function clarifyEmail(inv: Invitation, c: Creator, fee: number) {
  return {
    subject: `${tag(inv)} Quick check: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Thanks for getting back to us. We want to be sure we've understood you correctly, so could you reply with one of these?`,
      `  1. "Yes" to accept ${rupees(fee)}`,
      `  2. The fee you'd need, as a number`,
      `  3. "No" if you'd rather not take part`,
      ``,
      briefBlock(inv, fee),
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function counterAtMaxEmail(inv: Invitation, c: Creator, maxFee: number) {
  return {
    subject: `${tag(inv)} Our best offer: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Thank you for sharing your rate. The most we can offer for this campaign is ${rupees(maxFee)}.`,
      ``,
      briefBlock(inv, maxFee),
      ``,
      `Would you like to go ahead at ${rupees(maxFee)}? Reply "yes" to confirm or "no" to pass.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function politeNoEmail(inv: Invitation, c: Creator) {
  return {
    subject: `${tag(inv)} Thank you: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Thank you for your time and for being open with us. Unfortunately we can't go beyond the fee we shared for this campaign, so we won't be able to take it forward this time.`,
      ``,
      `We really like your work and hope to collaborate on a future campaign.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function confirmEmail(inv: Invitation, c: Creator, fee: number) {
  return {
    subject: `${tag(inv)} Confirmed: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Wonderful, it's a deal. Here is what we've agreed:`,
      ``,
      briefBlock(inv, fee),
      ``,
      `Our team will be in touch with the product and next steps.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function holdEmail(inv: Invitation, c: Creator, topics: string[]) {
  return {
    subject: `${tag(inv)} Your request: ${inv.campaign}`,
    body: [
      `Hi ${first(c.name)},`,
      ``,
      `Thanks for the details. Your request about ${topics.join(" and ")} isn't something I can answer myself, so I've passed it to our brand manager, who will get back to you directly.`,
      ``,
      SIGN,
    ].join("\n"),
  };
}

export function escalationEmail(t: Thread, creatorReply: string) {
  const inv = t.invite;
  return {
    subject: `ESCALATION [${inv.invite_id}]`,
    body: [
      `Your decision is needed on invitation ${inv.invite_id}.`,
      ``,
      `Creator: ${t.creator.name} <${t.creator.email}> (${t.creator.niche})`,
      `Campaign: ${inv.campaign}`,
      `Deliverables: ${inv.deliverables}`,
      `Post by: ${inv.post_deadline}`,
      `Fee offered: ${rupees(t.standing_fee)}`,
      ``,
      `Why this needs you: the creator raised ${t.escalation_topics.join(" and ")}, which the brief does not cover. The system has neither agreed to it nor turned it down, and no fee has been confirmed.`,
      ``,
      `What the creator wrote:`,
      creatorReply
        .trim()
        .split("\n")
        .map((l) => `  > ${l}`)
        .join("\n"),
      ``,
      `Please reply to the creator directly. They have been told you will get back to them.`,
    ].join("\n"),
  };
}

export function summaryEmail(threads: Thread[]) {
  const lines = threads.map((t) => {
    const fee = t.status === "CONFIRMED" && t.fee !== null ? String(Math.round(t.fee)) : "-";
    return `${t.invite.invite_id} | ${t.status} | ${fee}`;
  });
  return { subject: "Creator outreach summary", body: lines.join("\n") };
}

export function rosterErrorEmail(lines: string[]) {
  return {
    subject: "Creator roster could not be processed",
    body: [
      `We could not start outreach because the roster file has problems. Nothing has been sent to any creator.`,
      ``,
      ...lines.map((l) => `  - ${l}`),
      ``,
      `Please fix these and upload the file again.`,
    ].join("\n"),
  };
}
