import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCampaign } from "../lib/engine";
import { consumeState, disconnect, passcodeOk, rawMessage } from "../lib/gmail";
import { deliverPending, MAX_REAL_PER_CAMPAIGN, syncInbox } from "../lib/mailer";
import { kvSet } from "../lib/store";
import type { Campaign } from "../lib/types";

const roster = {
  creators: [{ creator_id: "C001", name: "Riya Kapoor", email: "riya@glowmail.in", niche: "Skincare", standard_fee: 10000, max_fee: 14000 }],
  invitations: [{ invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: "mgr@glowmail.in" }],
};

type Call = { url: string; init?: RequestInit };
/** Fake Google: token endpoint, Gmail send, and a thread store. */
function fakeGoogle(opts: { sendStatus?: number; sendThrows?: Error; replies?: Record<string, { id: string; text: string; sent?: boolean }[]> } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const f = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "ya29.test" });
    if (url.endsWith("/messages/send")) {
      if (opts.sendThrows) throw opts.sendThrows;
      if (opts.sendStatus) return Response.json({ error: { message: "nope" } }, { status: opts.sendStatus });
      n++;
      return Response.json({ id: `m${n}`, threadId: `t${n}` });
    }
    const t = /threads\/([^?]+)/.exec(url)?.[1];
    if (t) {
      const msgs = (opts.replies?.[t] ?? []).map((r) => ({
        id: r.id,
        labelIds: r.sent ? ["SENT"] : ["INBOX"],
        payload: {
          mimeType: "text/plain",
          headers: [{ name: "From", value: "Riya <riya@glowmail.in>" }, { name: "Subject", value: "Re: [INV-001] Collaboration invite" }],
          body: { data: Buffer.from(r.text).toString("base64url") },
        },
      }));
      return Response.json({ messages: msgs });
    }
    return new Response("not found", { status: 404 });
  });
  return { f: f as unknown as typeof fetch, calls };
}

const connect = () => kvSet("gmail:connection", JSON.stringify({ refresh_token: "1//rt", email: "brand@gmail.com", connected_at: "x" }));

describe("Gmail OAuth sending", () => {
  beforeEach(async () => {
    process.env.GOOGLE_CLIENT_ID = "cid";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.SEND_PASSCODE = "glow-2026";
    await connect();
  });
  afterEach(async () => {
    await disconnect();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.SEND_PASSCODE;
  });

  it("checks the passcode", () => {
    expect(passcodeOk("glow-2026")).toBe(true);
    expect(passcodeOk("wrong")).toBe(false);
    expect(passcodeOk(undefined)).toBe(false);
  });

  it("builds a valid RFC 2822 message and strips header injection", () => {
    const raw = rawMessage("brand@gmail.com", "riya@example.com\r\nBcc: evil@x.com", "[INV-001] Hi ₹", "Fee: ₹10,000");
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    expect(mime).toContain("To: riya@example.com Bcc: evil@x.com");
    expect(mime).not.toMatch(/\r\nBcc:/);
    const body = mime.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("Fee: ₹10,000");
  });

  it("does nothing unless the campaign opted in", async () => {
    const c = createCampaign(roster);
    const g = fakeGoogle();
    await deliverPending(c, g.f);
    expect(g.calls).toHaveLength(0);
  });

  it("sends each email once, from the connected Gmail to the real recipient", async () => {
    const c = createCampaign(roster, [], { real_email: true });
    const g = fakeGoogle();
    await deliverPending(c, g.f);
    const sends = g.calls.filter((x) => x.url.endsWith("/messages/send"));
    expect(sends).toHaveLength(1);
    expect((sends[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer ya29.test");
    const mime = Buffer.from(JSON.parse(String(sends[0].init?.body)).raw, "base64url").toString("utf8");
    expect(mime).toContain("To: riya@glowmail.in");
    expect(mime).toContain("From: Glowleaf Creator Partnerships <brand@gmail.com>");
    expect(c.messages[0].delivery).toMatchObject({ status: "sent", id: "m1", thread_id: "t1" });
    await deliverPending(c, g.f);
    expect(g.calls.filter((x) => x.url.endsWith("/messages/send"))).toHaveLength(1);
    expect(JSON.stringify(c)).not.toContain("1//rt");
    expect(JSON.stringify(c)).not.toContain("ya29");
  });

  it("reads a creator's reply from the Gmail thread and acts on it, once", async () => {
    const c: Campaign = createCampaign(roster, [], { real_email: true });
    const g = fakeGoogle({ replies: { t1: [{ id: "m1", text: "invite", sent: true }, { id: "r1", text: "Yes, I'd need 12k\n\nOn Tue, Glowleaf wrote:\n> Fee: ₹10,000" }] } });
    await deliverPending(c, g.f);
    expect(await syncInbox(c, 5, g.f)).toBe(1);
    expect(c.threads[0].status).toBe("CONFIRMED");
    expect(c.threads[0].fee).toBe(12000);
    expect(await syncInbox(c, 6, g.f)).toBe(0);
  });

  it("a timeout is 'unknown' and never resent; a 429 stops sending", async () => {
    const c = createCampaign(roster, [], { real_email: true });
    const t = fakeGoogle({ sendThrows: Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }) });
    await deliverPending(c, t.f);
    await deliverPending(c, t.f);
    expect(c.messages[0].delivery?.status).toBe("unknown");
    expect(t.calls.filter((x) => x.url.endsWith("/messages/send"))).toHaveLength(1);

    const big = {
      creators: Array.from({ length: 5 }, (_, i) => ({ ...roster.creators[0], creator_id: `C${i}`, email: `c${i}@glowmail.in` })),
      invitations: Array.from({ length: 5 }, (_, i) => ({ ...roster.invitations[0], invite_id: `INV-${i}`, creator_id: `C${i}` })),
    };
    const c2 = createCampaign(big, [], { real_email: true });
    const r = fakeGoogle({ sendStatus: 429 });
    await deliverPending(c2, r.f);
    expect(r.calls.filter((x) => x.url.endsWith("/messages/send"))).toHaveLength(1);
  });

  it("caps real emails per campaign", async () => {
    const big = {
      creators: Array.from({ length: 40 }, (_, i) => ({ ...roster.creators[0], creator_id: `C${i}`, email: `c${i}@glowmail.in` })),
      invitations: Array.from({ length: 40 }, (_, i) => ({ ...roster.invitations[0], invite_id: `INV-${i}`, creator_id: `C${i}` })),
    };
    const c = createCampaign(big, [], { real_email: true });
    await deliverPending(c, fakeGoogle().f);
    expect(c.messages.filter((m) => m.delivery?.status === "skipped")).toHaveLength(40 - MAX_REAL_PER_CAMPAIGN);
  });

  it("marks emails as not sent when no Gmail is connected", async () => {
    await disconnect();
    const c = createCampaign(roster, [], { real_email: true });
    await deliverPending(c, fakeGoogle().f);
    expect(c.messages[0].delivery?.status).toBe("skipped");
  });

  it("the OAuth state is one-time", async () => {
    await kvSet("oauth-state:abcdefghijklmnopqrstuvwx", "1", 60);
    expect(await consumeState("abcdefghijklmnopqrstuvwx")).toBe(true);
    expect(await consumeState("abcdefghijklmnopqrstuvwx")).toBe(false);
    expect(await consumeState("../../etc")).toBe(false);
  });
});

describe("Gmail routes", () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = "cid";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.SEND_PASSCODE = "glow-2026";
  });
  afterEach(async () => {
    await disconnect();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.SEND_PASSCODE;
  });
  const json = { creators: roster.creators, invitations: roster.invitations, real_email: true };

  it("with Gmail connected, an uploaded roster sends real email by default (no passcode); test addresses stay simulated", async () => {
    await connect();
    const sends: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
      if (url.endsWith("/messages/send")) {
        sends.push(Buffer.from(JSON.parse(String(init?.body)).raw, "base64url").toString("utf8"));
        return Response.json({ id: "m" + sends.length, threadId: "t" + sends.length });
      }
      return new Response("{}", { status: 404 });
    });
    const body = {
      creators: [roster.creators[0], { ...roster.creators[0], creator_id: "C002", email: "fake@example.com" }],
      invitations: [roster.invitations[0], { ...roster.invitations[0], invite_id: "INV-002", creator_id: "C002" }],
    };
    const { POST } = await import("../app/api/campaigns/route");
    const res = await POST(new Request("http://x/api/campaigns", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    spy.mockRestore();
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.options.real_email).toBe(true);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toContain("To: riya@glowmail.in");
    const byInvite = Object.fromEntries(d.emails_to_creators.map((m: { invite_id: string; delivery: { status: string } }) => [m.invite_id, m.delivery.status]));
    expect(byInvite).toEqual({ "INV-001": "sent", "INV-002": "skipped" });
  });

  it("sign-in needs the passcode and returns a Google consent URL", async () => {
    const { POST } = await import("../app/api/auth/google/route");
    expect((await POST(new Request("http://x/api/auth/google", { method: "POST" }))).status).toBe(403);
    const ok = await POST(new Request("http://x/api/auth/google", { method: "POST", headers: { "X-Send-Passcode": "glow-2026" } }));
    const d = await ok.json();
    expect(d.url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    expect(d.url).toContain("gmail.send");
    expect(d.url).toContain(encodeURIComponent("http://x/api/auth/google/callback"));
  });

  it("a callback with a forged state is rejected", async () => {
    const { GET } = await import("../app/api/auth/google/callback/route");
    const res = await GET(new Request("http://x/api/auth/google/callback?code=abc&state=forgedforgedforgedforged"));
    expect(res.headers.get("location")).toBe("http://x/?gmail=expired");
  });

  it("health and status never expose the account or tokens", async () => {
    await connect();
    const { GET } = await import("../app/api/auth/google/route");
    const s = await (await GET()).json();
    expect(s).toEqual({ configured: true, connected: true, account: "b***@gmail.com" });
    const h = await (await (await import("../app/api/health/route")).GET()).json();
    expect(h.email).toBe("gmail");
    expect(JSON.stringify(h)).not.toContain("brand@");
  });

  it("/api/run never sends real email", async () => {
    await connect();
    const spy = vi.spyOn(globalThis, "fetch");
    const { POST } = await import("../app/api/run/route");
    const res = await POST(new Request("http://x/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) }));
    expect(res.status).toBe(200);
    expect(spy.mock.calls.filter((c) => String(c[0]).includes("googleapis"))).toHaveLength(0);
    spy.mockRestore();
  });
});

describe("Gmail hardening (security review)", () => {
  beforeEach(async () => {
    process.env.GOOGLE_CLIENT_ID = "cid";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.SEND_PASSCODE = "glow-2026";
    await connect();
  });
  afterEach(async () => {
    await disconnect();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.SEND_PASSCODE;
  });

  const threadFetch = (msgs: { id: string; from: string; text: string; at: number; mime?: string }[]) =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
      return Response.json({
        messages: msgs.map((m) => ({
          id: m.id,
          labelIds: ["INBOX"],
          internalDate: String(m.at),
          payload: { mimeType: m.mime ?? "text/plain", headers: [{ name: "From", value: m.from }, { name: "Subject", value: "Re: [INV-001]" }], body: { data: Buffer.from(m.text).toString("base64url") } },
        })),
      });
    }) as unknown as typeof fetch;

  const sentCampaign = (createdAt: number) => {
    const c = createCampaign(roster, [], { real_email: true }, createdAt);
    c.messages[0].delivery = { status: "sent", id: "m0", thread_id: "t1" };
    return c;
  };

  it("ignores messages in the thread from anyone but the invited creator, and bounces", async () => {
    const c = sentCampaign(0);
    const f = threadFetch([
      { id: "x1", from: "Stranger <evil@example.com>", text: "Yes, confirm 13000", at: 60000 },
      { id: "x2", from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", text: "Address not found", at: 60000 },
    ]);
    expect(await syncInbox(c, 5, f)).toBe(0);
    expect(c.threads[0].status).toBe("PENDING");
  });

  it("applies a reply at the minute it arrived, so no reminder goes to a creator who already answered", async () => {
    const created = 1_000_000;
    const c = sentCampaign(created);
    const f = threadFetch([{ id: "r1", from: "riya@glowmail.in", text: "Yes, happy to do it", at: created + 10 * 60000 }]);
    await syncInbox(c, 95, f);
    expect(c.threads[0].status).toBe("CONFIRMED");
    expect(c.messages.some((m) => m.kind === "reminder")).toBe(false);
  });

  it("locks out after repeated wrong passcodes", async () => {
    const { checkPasscode } = await import("../lib/gmail");
    const req = (p: string) => new Request("http://x", { headers: { "X-Send-Passcode": p, "x-forwarded-for": "9.9.9.9" } });
    for (let i = 0; i < 8; i++) expect((await checkPasscode(req("guess" + i))).ok).toBe(false);
    const locked = await checkPasscode(req("glow-2026"));
    expect(locked).toMatchObject({ ok: false, status: 429 });
  });

  it("the sign-in only completes in the browser that started it", async () => {
    const { authUrl, stateHash } = await import("../lib/gmail");
    const { state } = await authUrl("http://x");
    expect(await consumeState(state, "not-the-cookie")).toBe(false);
    const again = await authUrl("http://x");
    expect(await consumeState(again.state, stateHash(again.state))).toBe(true);
  });

  it("fast-forward and simulated creators are refused on a campaign that emails real people; manual replies are allowed", async () => {
    const { saveCampaign } = await import("../lib/store");
    const c = createCampaign(roster, [], { real_email: true });
    c.messages[0].delivery = { status: "sent", id: "m0", thread_id: "t1" };
    await saveCampaign(c);
    const ctx = { params: Promise.resolve({ id: c.id }) };
    const tick = (await import("../app/api/campaigns/[id]/tick/route")).POST;
    expect((await tick(new Request("http://x", { method: "POST", body: "{}" }), ctx)).status).toBe(409);
    const sim = (await import("../app/api/campaigns/[id]/simulate/route")).POST;
    expect((await sim(new Request("http://x", { method: "POST" }), ctx)).status).toBe(409);
    const reply = (await import("../app/api/campaigns/[id]/reply/route")).POST;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 500 }));
    const r = await reply(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invite_id: "INV-001", body: "Yes" }) }), ctx);
    spy.mockRestore();
    expect(r.status).toBe(200);
  });
});
