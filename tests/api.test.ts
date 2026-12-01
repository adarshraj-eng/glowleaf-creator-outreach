// HTTP-layer tests: call the route handlers directly with real Request objects.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getCampaign } from "../app/api/campaigns/[id]/route";
import { POST as postReply } from "../app/api/campaigns/[id]/reply/route";
import { POST as postTick } from "../app/api/campaigns/[id]/tick/route";
import { POST as postSimulate } from "../app/api/campaigns/[id]/simulate/route";
import { POST as postCampaign } from "../app/api/campaigns/route";
import { GET as getHealth } from "../app/api/health/route";
import { POST as postRun } from "../app/api/run/route";

const BASE = "http://localhost:3000";
const YES = "Yes, happy to do it";
const REDIS_VARS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"];

type Thread = { invite_id: string; status: string; fee: number | null };
type Payload = {
  ok?: boolean;
  message?: string;
  campaign_id?: string;
  status?: string;
  summary_lines?: string[];
  threads?: Thread[];
  messages?: { direction: string; invite_id?: string; body: string }[];
  reply_result?: { matched: boolean; invite_id?: string };
  skipped_replies?: { index: number; reason: string }[];
  storage?: string;
};

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function post(path: string, body?: string, contentType: string | null = "application/json") {
  return new Request(BASE + path, {
    method: "POST",
    headers: contentType ? { "content-type": contentType } : {},
    body,
  });
}
const postJson = (path: string, data: unknown) => post(path, JSON.stringify(data));

/** Every response must have a JSON body; returns it with the status. */
async function read(res: Response): Promise<{ status: number; body: Payload }> {
  const text = await res.text();
  expect(text, `HTTP ${res.status} came back with an empty body`).not.toBe("");
  return { status: res.status, body: JSON.parse(text) as Payload };
}

async function expectError(res: Response, status: number) {
  const { status: got, body } = await read(res);
  expect(got).toBe(status);
  expect(body.ok).toBe(false);
  expect(typeof body.message).toBe("string");
  expect(body.message!.length).toBeGreaterThan(0);
  return body;
}

function roster(n: number) {
  const creators = [];
  const invitations = [];
  for (let i = 1; i <= n; i++) {
    const cid = `C${String(i).padStart(3, "0")}`;
    creators.push({ creator_id: cid, name: `Creator ${i}`, email: `c${i}@example.com`, niche: "Skincare", standard_fee: 10000, max_fee: 14000 });
    invitations.push({
      invite_id: `INV-${String(i).padStart(3, "0")}`, creator_id: cid, campaign: "Glow Serum",
      deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: "mgr@example.com",
    });
  }
  return { creators, invitations };
}

async function newCampaign(n: number): Promise<string> {
  const { status, body } = await read(await postCampaign(postJson("/api/campaigns", roster(n))));
  expect(status).toBe(201);
  expect(body.campaign_id).toMatch(/^cmp_/);
  return body.campaign_id!;
}

const reply = (id: string, payload: unknown) => postReply(postJson(`/api/campaigns/${id}/reply`, payload), ctx(id));
const thread = (b: Payload, inviteId: string) => b.threads!.find((t) => t.invite_id === inviteId)!;

function clearRedisEnv() {
  for (const k of REDIS_VARS) delete process.env[k];
}

describe("without Redis", () => {
  beforeAll(clearRedisEnv);

  describe("malformed input gives a 4xx JSON error, never an empty 500", () => {
    it("POST /api/campaigns with JSON null -> 422", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "null")), 422);
    });

    it("POST /api/campaigns with a JSON array or number -> 422", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "[1,2]")), 422);
      await expectError(await postCampaign(post("/api/campaigns", "5")), 422);
    });

    it("POST /api/campaigns with invalid JSON -> 400", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "{not json")), 400);
    });

    it("POST /api/run with JSON null -> 422", async () => {
      await expectError(await postRun(post("/api/run", "null")), 422);
    });

    it("POST /api/campaigns/:id/tick with JSON null -> 400 (404 for an unknown campaign)", async () => {
      const id = await newCampaign(1);
      await expectError(await postTick(post(`/api/campaigns/${id}/tick`, "null"), ctx(id)), 400);
      await expectError(await postTick(post("/api/campaigns/cmp_nothere/tick", "null"), ctx("cmp_nothere")), 404);
    });

    it("POST /api/campaigns/:id/tick still accepts no body, { minutes } and a bare number", async () => {
      const id = await newCampaign(1);
      const a = await read(await postTick(post(`/api/campaigns/${id}/tick`, undefined, null), ctx(id)));
      expect(a.status).toBe(200);
      const b = await read(await postTick(postJson(`/api/campaigns/${id}/tick`, { minutes: 10 }), ctx(id)));
      expect(b.status).toBe(200);
      const c = await read(await postTick(post(`/api/campaigns/${id}/tick`, "200"), ctx(id)));
      expect(c.status).toBe(200);
      expect(c.body.status).toBe("COMPLETE");
    });

    it("POST /api/run with replies: [null] skips the entry", async () => {
      const { status, body } = await read(await postRun(postJson("/api/run", { ...roster(2), replies: [null] })));
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.summary_lines).toEqual(["INV-001 | NO_RESPONSE | -", "INV-002 | NO_RESPONSE | -"]);
      expect(body.skipped_replies).toHaveLength(1);
    });

    it("POST /api/run with non-string reply bodies skips them", async () => {
      const replies = [{ invite_id: "INV-001", body: 5 }, { invite_id: "INV-002", body: { a: 1 } }];
      const { status, body } = await read(await postRun(postJson("/api/run", { ...roster(2), replies })));
      expect(status).toBe(200);
      expect(body.summary_lines).toEqual(["INV-001 | NO_RESPONSE | -", "INV-002 | NO_RESPONSE | -"]);
      expect(body.skipped_replies).toHaveLength(2);
    });

    it("POST /api/campaigns multipart with a boundary and a garbage body -> 400", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "garbage not multipart", "multipart/form-data; boundary=xyz")), 400);
    });

    it("POST /api/campaigns multipart with no boundary -> 400", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "garbage not multipart", "multipart/form-data")), 400);
    });

    it("POST /api/campaigns multipart with an empty body -> 400", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "", "multipart/form-data; boundary=xyz")), 400);
    });

    it("POST /api/campaigns multipart without a file -> 422", async () => {
      const form = new FormData();
      form.set("note", "no file here");
      const res = await postCampaign(new Request(`${BASE}/api/campaigns`, { method: "POST", body: form }));
      await expectError(res, 422);
    });

    it("POST /api/campaigns with an empty raw body -> 422", async () => {
      await expectError(await postCampaign(post("/api/campaigns", "", null)), 422);
    });

    it("POST /api/campaigns accepts JSON sent as form-urlencoded (curl -d)", async () => {
      const res = await postCampaign(post("/api/campaigns", JSON.stringify(roster(1)), "application/x-www-form-urlencoded"));
      expect((await read(res)).status).toBe(201);
    });

    it("reply: JSON null, invalid JSON and unknown campaign", async () => {
      const id = await newCampaign(1);
      await expectError(await postReply(post(`/api/campaigns/${id}/reply`, "null"), ctx(id)), 400);
      await expectError(await postReply(post(`/api/campaigns/${id}/reply`, "{oops"), ctx(id)), 400);
      await expectError(await reply("cmp_nothere", { invite_id: "INV-001", body: YES }), 404);
      await expectError(await reply("../../etc", { invite_id: "INV-001", body: YES }), 404);
    });

    it("GET and simulate on an unknown campaign -> 404", async () => {
      await expectError(await getCampaign(new Request(`${BASE}/api/campaigns/cmp_nothere`), ctx("cmp_nothere")), 404);
      await expectError(await postSimulate(post("/api/campaigns/cmp_nothere/simulate"), ctx("cmp_nothere")), 404);
    });
  });

  describe("happy path", () => {
    it("POST /api/run: Yes and not interested", async () => {
      const replies = [
        { invite_id: "INV-001", body: "Yes" },
        { invite_id: "INV-002", body: "not interested" },
      ];
      const { status, body } = await read(await postRun(postJson("/api/run", { ...roster(2), replies })));
      expect(status).toBe(200);
      expect(body.status).toBe("COMPLETE");
      expect(body.summary_lines).toEqual(["INV-001 | CONFIRMED | 10000", "INV-002 | DECLINED | -"]);
      expect(body.skipped_replies).toBeUndefined();
    });

    it("POST /api/run accepts liberal reply keys", async () => {
      const replies = [
        { inviteId: "INV-001", text: "Yes" },
        { invite: "INV-002", message: "not interested" },
      ];
      const { body } = await read(await postRun(postJson("/api/run", { ...roster(2), replies })));
      expect(body.summary_lines).toEqual(["INV-001 | CONFIRMED | 10000", "INV-002 | DECLINED | -"]);
    });

    it("POST /api/run accepts a map of invite ID -> text, and bare strings in roster order", async () => {
      const map = await read(await postRun(postJson("/api/run", { ...roster(2), replies: { "INV-001": "Yes", "INV-002": "not interested" } })));
      expect(map.body.summary_lines).toEqual(["INV-001 | CONFIRMED | 10000", "INV-002 | DECLINED | -"]);
      const list = await read(await postRun(postJson("/api/run", { ...roster(2), replies: ["Yes", "not interested"] })));
      expect(list.body.summary_lines).toEqual(["INV-001 | CONFIRMED | 10000", "INV-002 | DECLINED | -"]);
    });
  });

  describe("liberal reply payloads on POST /api/campaigns/:id/reply", () => {
    let id = "";
    beforeAll(async () => {
      id = await newCampaign(12);
    });

    it.each([
      ["text", { invite_id: "INV-001", text: YES }, "INV-001"],
      ["message + inviteId", { inviteId: "INV-002", message: YES }, "INV-002"],
      ["reply + invite", { invite: "INV-003", reply: YES }, "INV-003"],
      ["content + id", { id: "INV-004", content: YES }, "INV-004"],
      ["email_body", { invite_id: "INV-005", email_body: YES }, "INV-005"],
      ["html", { invite_id: "INV-006", html: "<div><p>Yes, happy to <b>do</b> it</p></div>" }, "INV-006"],
      ["sender", { sender: "c7@example.com", body: YES }, "INV-007"],
      ["email", { email: "c8@example.com", body: YES }, "INV-008"],
      ["from with a display name", { from: "Creator 9 <c9@example.com>", body: YES }, "INV-009"],
      ["empty body falls through to text", { invite_id: "INV-010", body: "", text: YES }, "INV-010"],
    ])("%s", async (_label, payload, inviteId) => {
      const { status, body } = await read(await reply(id, payload));
      expect(status).toBe(200);
      expect(body.campaign_id).toBe(id);
      expect(body.reply_result).toMatchObject({ matched: true, invite_id: inviteId });
      expect(thread(body, inviteId).status).toBe("CONFIRMED");
    });

    it("html is stripped before it is read", async () => {
      const { body } = await read(await getCampaign(new Request(`${BASE}/api/campaigns/${id}`), ctx(id)));
      const inbound = body.messages!.find((m) => m.direction === "in" && m.invite_id === "INV-006")!;
      expect(inbound.body).toBe("Yes, happy to do it");
    });

    it("raw text/plain body with ?invite_id=", async () => {
      const res = await postReply(post(`/api/campaigns/${id}/reply?invite_id=INV-011`, YES, "text/plain"), ctx(id));
      const { status, body } = await read(res);
      expect(status).toBe(200);
      expect(body.reply_result).toMatchObject({ matched: true, invite_id: "INV-011" });
      expect(thread(body, "INV-011").status).toBe("CONFIRMED");
    });

    it("empty or whitespace text -> 400 with a clear message", async () => {
      const a = await expectError(await reply(id, { invite_id: "INV-012", body: "   " }), 400);
      expect(a.message).toMatch(/no text/i);
      await expectError(await reply(id, {}), 400);
      await expectError(await reply(id, { invite_id: "INV-012", body: 5 }), 400);
      await expectError(await postReply(post(`/api/campaigns/${id}/reply?invite_id=INV-012`, "  \n ", "text/plain"), ctx(id)), 400);
      const { body } = await read(await getCampaign(new Request(`${BASE}/api/campaigns/${id}`), ctx(id)));
      expect(thread(body, "INV-012").status).toBe("PENDING");
    });
  });

  it("concurrency: 20 parallel replies are all applied", async () => {
    const id = await newCampaign(20);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => reply(id, { invite_id: `INV-${String(i + 1).padStart(3, "0")}`, body: YES })),
    );
    for (const r of results) expect(r.status).toBe(200);
    const { status, body } = await read(await getCampaign(new Request(`${BASE}/api/campaigns/${id}`), ctx(id)));
    expect(status).toBe(200);
    expect(body.threads!.map((t) => t.status)).toEqual(Array(20).fill("CONFIRMED"));
    expect(body.status).toBe("COMPLETE");
  });

  it("GET /api/health reports memory storage", async () => {
    const { body } = await read(await getHealth());
    expect(body.storage).toBe("memory");
  });
});

/** A tiny stand-in for the Upstash REST API: GET, SET (NX/PX/EX) and the compare-and-delete EVAL. */
function fakeUpstash() {
  const data = new Map<string, string>();
  const calls: string[][] = [];
  let down = false;
  const fetchImpl = async (_url: unknown, init?: RequestInit) => {
    if (down) throw new Error("connect ECONNREFUSED");
    const cmd = (JSON.parse(String(init?.body)) as (string | number)[]).map(String);
    calls.push(cmd);
    const [op, ...a] = cmd;
    let result: unknown = null;
    switch (op.toUpperCase()) {
      case "GET":
        result = data.get(a[0]) ?? null;
        break;
      case "SET": {
        const nx = a.slice(2).some((x) => x.toUpperCase() === "NX");
        if (nx && data.has(a[0])) result = null;
        else {
          data.set(a[0], a[1]);
          result = "OK";
        }
        break;
      }
      case "EVAL": {
        const [, , key, token] = a;
        result = data.get(key) === token ? (data.delete(key), 1) : 0;
        break;
      }
      default:
        return new Response(JSON.stringify({ error: `ERR unknown command ${op}` }), { status: 400 });
    }
    return new Response(JSON.stringify({ result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { data, calls, fetchImpl, setDown: (v: boolean) => (down = v) };
}

describe("with Redis (fake Upstash REST API)", () => {
  const redis = fakeUpstash();
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    clearRedisEnv();
    process.env.KV_REST_API_URL = "https://fake-redis.upstash.io";
    process.env.KV_REST_API_TOKEN = "test-token";
    vi.stubGlobal("fetch", redis.fetchImpl);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    errorSpy.mockRestore();
    clearRedisEnv();
  });

  it("GET /api/health reports redis storage", async () => {
    const { body } = await read(await getHealth());
    expect(body.storage).toBe("redis");
  });

  it("campaigns are written to Redis and Redis wins over the local copy", async () => {
    const id = await newCampaign(2);
    expect(redis.data.has(`glowleaf:${id}`)).toBe(true);
    // Another instance pushes the clock past the window: this instance must not serve its stale local copy.
    const stored = JSON.parse(redis.data.get(`glowleaf:${id}`)!) as { skew_minutes: number };
    stored.skew_minutes = 500;
    redis.data.set(`glowleaf:${id}`, JSON.stringify(stored));
    const { body } = await read(await getCampaign(new Request(`${BASE}/api/campaigns/${id}`), ctx(id)));
    expect(body.status).toBe("COMPLETE");
    expect(body.summary_lines).toEqual(["INV-001 | NO_RESPONSE | -", "INV-002 | NO_RESPONSE | -"]);
  });

  it("a reply waits for a lock held by another instance, then releases its own", async () => {
    const id = await newCampaign(1);
    const lock = `glowleaf:lock:${id}`;
    redis.data.set(lock, "held-by-another-instance");
    setTimeout(() => redis.data.delete(lock), 150);
    const t0 = Date.now();
    const { status, body } = await read(await reply(id, { invite_id: "INV-001", body: YES }));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
    expect(status).toBe(200);
    expect(thread(body, "INV-001").status).toBe("CONFIRMED");
    expect(redis.data.has(lock)).toBe(false);
    const tries = redis.calls.filter((c) => c[0] === "SET" && c[1] === lock && c.includes("NX"));
    expect(tries.length).toBeGreaterThan(1);
  });

  it("20 parallel replies are all applied", async () => {
    const id = await newCampaign(20);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => reply(id, { invite_id: `INV-${String(i + 1).padStart(3, "0")}`, body: YES })),
    );
    for (const r of results) expect(r.status).toBe(200);
    const saved = JSON.parse(redis.data.get(`glowleaf:${id}`)!) as { status: string; threads: { status: string }[] };
    expect(saved.threads.map((t) => t.status)).toEqual(Array(20).fill("CONFIRMED"));
    expect(saved.status).toBe("COMPLETE");
  });

  it("keeps working on the local copy (and logs) when Redis is down", async () => {
    redis.setDown(true);
    try {
      errorSpy.mockClear();
      const id = await newCampaign(1);
      const { status, body } = await read(await reply(id, { invite_id: "INV-001", body: YES }));
      expect(status).toBe(200);
      expect(thread(body, "INV-001").status).toBe("CONFIRMED");
      const got = await read(await getCampaign(new Request(`${BASE}/api/campaigns/${id}`), ctx(id)));
      expect(got.body.status).toBe("COMPLETE");
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      redis.setDown(false);
    }
  });
});
