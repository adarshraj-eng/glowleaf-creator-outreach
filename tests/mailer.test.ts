import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCampaign, receiveReply } from "../lib/engine";
import { deliverPending, emailMode } from "../lib/mailer";
import type { Campaign } from "../lib/types";

const roster = {
  creators: [{ creator_id: "C001", name: "Riya Kapoor", email: "riya@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 }],
  invitations: [{ invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: "mgr@example.com" }],
};
const ok = (n: number) =>
  vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as unknown[];
    expect(sent.length).toBeLessThanOrEqual(n);
    return new Response(JSON.stringify({ data: sent.map((_, i) => ({ id: `em_${i}` })) }), { status: 200 });
  });

describe("real email through Resend", () => {
  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_TEST_RECIPIENT = "me@example.com";
  });
  afterEach(() => {
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_TEST_RECIPIENT;
  });

  it("is off unless the campaign opts in", async () => {
    const c = createCampaign(roster);
    const f = ok(100);
    await deliverPending(c, f as unknown as typeof fetch);
    expect(f).not.toHaveBeenCalled();
    expect(c.messages[0].delivery).toBeUndefined();
  });

  it("delivers each new email once, to the test inbox, naming the real recipient", async () => {
    const c: Campaign = createCampaign(roster, [], { real_email: true });
    const f = ok(100);
    await deliverPending(c, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails/batch");
    const [mail] = JSON.parse(String(init?.body));
    expect(mail.to).toEqual(["me@example.com"]);
    expect(mail.subject.startsWith("[INV-001]")).toBe(true);
    expect(mail.text).toContain("riya@example.com");
    expect(c.messages[0].delivery?.status).toBe("sent");

    // Next round: only the new confirmation and the summary go out.
    receiveReply(c, { invite_id: "INV-001", body: "Yes!" }, 3);
    await deliverPending(c, f as unknown as typeof fetch);
    const second = JSON.parse(String(f.mock.calls[1][1]?.body));
    expect(second.map((m: { subject: string }) => m.subject)).toEqual(["[INV-001] Confirmed: Glow Serum Launch", "Creator outreach summary"]);
  });

  it("records a failure without throwing, and never stores the test inbox address", async () => {
    const c = createCampaign(roster, [], { real_email: true });
    const f = vi.fn(async () => new Response(JSON.stringify({ message: "invalid key" }), { status: 401 }));
    await expect(deliverPending(c, f as unknown as typeof fetch)).resolves.toBeUndefined();
    expect(c.messages[0].delivery?.status).toBe("failed");
    expect(JSON.stringify(c)).not.toContain("me@example.com");
  });

  it("a timeout is 'unknown' and is never resent", async () => {
    const c = createCampaign(roster, [], { real_email: true });
    const f = vi.fn(async () => {
      throw new Error("The operation timed out");
    });
    await deliverPending(c, f as unknown as typeof fetch);
    await deliverPending(c, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    expect(c.messages[0].delivery?.status).toBe("unknown");
  });

  it("sends an idempotency key, so a repeated batch is dropped by Resend", async () => {
    const c = createCampaign(roster, [], { real_email: true });
    const f = ok(100);
    await deliverPending(c, f as unknown as typeof fetch);
    const headers = f.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe(`${c.id}-1`);
  });

  it("caps real emails per campaign; the rest are skipped, not sent", async () => {
    const big = {
      creators: Array.from({ length: 50 }, (_, i) => ({ ...roster.creators[0], creator_id: `C${i}`, email: `c${i}@example.com` })),
      invitations: Array.from({ length: 50 }, (_, i) => ({ ...roster.invitations[0], invite_id: `INV-${i}`, creator_id: `C${i}` })),
    };
    const c = createCampaign(big, [], { real_email: true });
    const f = ok(30);
    await deliverPending(c, f as unknown as typeof fetch);
    expect(c.messages.filter((m) => m.delivery?.status === "sent")).toHaveLength(30);
    expect(c.messages.filter((m) => m.delivery?.status === "skipped")).toHaveLength(20);
  });

  it("marks emails as not sent when the server has no key", async () => {
    delete process.env.RESEND_API_KEY;
    expect(emailMode()).toBe("simulated");
    const c = createCampaign(roster, [], { real_email: true });
    await deliverPending(c);
    expect(c.messages[0].delivery?.status).toBe("skipped");
  });
});
