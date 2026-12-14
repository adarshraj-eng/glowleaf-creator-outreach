// Campaign storage.
//
// With Upstash Redis configured (UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN, or KV_REST_API_URL/KV_REST_API_TOKEN
// as injected by the Vercel Marketplace integration) Redis is the source of truth: every read goes to Redis first,
// and every change to a campaign runs through withCampaign(), which holds a per-campaign Redis lock so overlapping
// requests on different serverless instances never overwrite each other. Campaigns are kept for 24 hours.
//
// Without Redis: in-memory plus a temp-file copy (survives dev reloads and warm serverless instances), with an
// in-process per-campaign lock. If Redis is configured but a call fails, the error is logged and the local copy is used.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliverPending } from "./mailer";
import type { Campaign } from "./types";

type Globals = {
  __glowleaf?: Map<string, Campaign>;
  __glowleafLocks?: Map<string, Promise<void>>;
};
const g = globalThis as unknown as Globals;
const mem = (g.__glowleaf ??= new Map<string, Campaign>());
const locks = (g.__glowleafLocks ??= new Map<string, Promise<void>>());
const dir = path.join(os.tmpdir(), "glowleaf-outreach");
const safe = (id: string) => /^[a-z0-9_]{3,40}$/i.test(id);

const TTL_SECONDS = 86400;
const LOCK_TTL_MS = 30000;
const LOCK_WAIT_MS = 6000;
const REDIS_TIMEOUT_MS = 4000;
const RELEASE_SCRIPT = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

const dataKey = (id: string) => `glowleaf:${id}`;
const lockKey = (id: string) => `glowleaf:lock:${id}`;

/** Read at call time so a change of environment (and tests) is picked up. Each URL/token pair is used as a pair. */
function redisConfig(): { url: string; token: string } | null {
  const e = process.env;
  const pairs: [string | undefined, string | undefined][] = [
    [e.UPSTASH_REDIS_REST_URL, e.UPSTASH_REDIS_REST_TOKEN],
    [e.KV_REST_API_URL, e.KV_REST_API_TOKEN],
  ];
  for (const [url, token] of pairs) if (url && token) return { url: url.replace(/\/+$/, ""), token };
  return null;
}

/** Which store is live: shown by GET /api/health. */
export function storageKind(): "redis" | "memory" {
  return redisConfig() ? "redis" : "memory";
}

/** One Redis command over the Upstash REST API. Throws on any failure. */
async function redis(cmd: (string | number)[]): Promise<unknown> {
  const cfg = redisConfig();
  if (!cfg) throw new Error("Redis is not configured");
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
  if (!res.ok || !data || data.error) {
    throw new Error(`Redis ${cmd[0]} failed: ${data?.error ? String(data.error) : `HTTP ${res.status}`}`);
  }
  return data.result;
}

function writeFileCopy(id: string, json: string) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), json);
  } catch {
    /* read-only filesystem: memory still works */
  }
}

function loadLocal(id: string): Campaign | null {
  const cached = mem.get(id);
  if (cached) return structuredClone(cached);
  try {
    const json = fs.readFileSync(path.join(dir, `${id}.json`), "utf8");
    mem.set(id, JSON.parse(json) as Campaign);
    return JSON.parse(json) as Campaign;
  } catch {
    return null;
  }
}

export async function saveCampaign(c: Campaign): Promise<void> {
  if (!safe(c.id)) throw new Error("bad campaign id");
  const json = JSON.stringify(c);
  // Keep a private copy, so later changes to `c` (or a failed update) never leak into the store unsaved.
  mem.set(c.id, JSON.parse(json) as Campaign);
  if (redisConfig()) {
    try {
      await redis(["SET", dataKey(c.id), json, "EX", TTL_SECONDS]);
    } catch (err) {
      console.error(`[store] Redis save failed for ${c.id}; kept a local copy only.`, err);
    }
  }
  writeFileCopy(c.id, json);
}

/**
 * Load a campaign. With Redis configured, Redis is the source of truth: a copy found there always wins over the
 * local one. The local copy is used only when Redis has no copy or cannot be reached (logged).
 * Returns a fresh object each time; callers must saveCampaign() to persist changes.
 */
export async function loadCampaign(id: string): Promise<Campaign | null> {
  if (!safe(id)) return null;
  if (redisConfig()) {
    try {
      const v = await redis(["GET", dataKey(id)]);
      if (typeof v === "string") {
        const c = JSON.parse(v) as Campaign;
        mem.set(id, JSON.parse(v) as Campaign);
        return c;
      }
    } catch (err) {
      console.error(`[store] Redis read failed for ${id}; using the local copy.`, err);
    }
  }
  return loadLocal(id);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** In-process lock: a promise chain per campaign id. Resolves with the release function. */
async function localLock(id: string): Promise<() => void> {
  const prev = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const tail = prev.then(() => mine);
  locks.set(id, tail);
  await prev;
  return () => {
    release();
    if (locks.get(id) === tail) locks.delete(id);
  };
}

/**
 * Cross-instance lock in Redis (SET NX PX, released by compare-and-delete). Returns the release function, or null when
 * the lock could not be taken (Redis failing, or still held after LOCK_WAIT_MS): the caller then carries on without it
 * rather than failing the request, and the problem is logged.
 */
async function redisLock(id: string): Promise<(() => Promise<void>) | null> {
  const key = lockKey(id);
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    let got: boolean;
    try {
      got = (await redis(["SET", key, token, "NX", "PX", LOCK_TTL_MS])) === "OK";
    } catch (err) {
      console.error(`[store] Redis lock failed for ${id}; continuing without the cross-instance lock.`, err);
      return null;
    }
    if (got) {
      return async () => {
        try {
          await redis(["EVAL", RELEASE_SCRIPT, 1, key, token]);
        } catch (err) {
          console.error(`[store] Redis unlock failed for ${id}; the lock expires on its own.`, err);
        }
      };
    }
    if (Date.now() >= deadline) {
      console.error(`[store] Waited ${LOCK_WAIT_MS} ms for the lock on ${id}; continuing without it.`);
      return null;
    }
    await sleep(25 + Math.random() * 15);
  }
}

/**
 * Load, change and save one campaign under a per-campaign lock, so concurrent requests are applied one at a time.
 * `fn` mutates the campaign and returns whatever the route needs. Returns null when the campaign does not exist.
 * If `fn` throws, nothing is saved and the error propagates.
 */
export async function withCampaign<T>(
  id: string,
  fn: (c: Campaign) => T | (() => T) | Promise<T | (() => T)>,
): Promise<T | null> {
  if (!safe(id)) return null;
  const releaseLocal = await localLock(id);
  try {
    const shared = Boolean(redisConfig());
    const releaseRemote = shared ? await redisLock(id) : null;
    try {
      const c = await loadCampaign(id);
      if (!c) return null;
      const result = await fn(c);
      // Real email only goes out while we hold the cross-instance lock, so two instances can't both send it.
      // Without the lock the emails stay pending and the next request delivers them.
      const locked = !shared || Boolean(releaseRemote);
      if (locked) await deliverPending(c);
      // A real-email campaign is never saved without the lock: a stale copy could wipe the lock holder's delivery
      // records and lead to the same emails being sent twice. The request still gets its (unsaved) view.
      if (locked || !c.options.real_email) await saveCampaign(c);
      // A function result is built after delivery and saving, so the response shows the delivery status.
      return typeof result === "function" ? (result as () => T)() : result;
    } finally {
      if (releaseRemote) await releaseRemote();
    }
  } finally {
    releaseLocal();
  }
}

/* Small key-value helpers (Redis when configured, else this instance's memory). Used for the Gmail connection. */
const kvMem = ((globalThis as unknown as { __glowleafKv?: Map<string, { v: string; exp: number }> }).__glowleafKv ??= new Map());

export async function kvGet(key: string): Promise<string | null> {
  if (redisConfig()) {
    try {
      const v = await redis(["GET", `glowleaf:kv:${key}`]);
      return typeof v === "string" ? v : null;
    } catch (err) {
      console.error(`[store] kvGet failed for ${key}`, err);
    }
  }
  const hit = kvMem.get(key);
  if (!hit || (hit.exp && hit.exp < Date.now())) return null;
  return hit.v;
}

export async function kvSet(key: string, value: string, ttlSeconds?: number): Promise<void> {
  kvMem.set(key, { v: value, exp: ttlSeconds ? Date.now() + ttlSeconds * 1000 : 0 });
  if (redisConfig()) {
    const cmd: (string | number)[] = ["SET", `glowleaf:kv:${key}`, value];
    if (ttlSeconds) cmd.push("EX", ttlSeconds);
    await redis(cmd);
  }
}

export async function kvDel(key: string): Promise<void> {
  kvMem.delete(key);
  if (redisConfig()) await redis(["DEL", `glowleaf:kv:${key}`]);
}

/* Campaigns the background job (/api/cron) keeps moving: reading replies, reminders, the summary. */
const RUNNING_KEY = "running-campaigns";

export async function runningIds(): Promise<string[]> {
  try {
    const v = JSON.parse((await kvGet(RUNNING_KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && safe(x)) : [];
  } catch {
    return [];
  }
}

export async function trackRunning(id: string): Promise<void> {
  const ids = await runningIds();
  if (!ids.includes(id)) await kvSet(RUNNING_KEY, JSON.stringify([...ids, id].slice(-200)));
}

export async function untrackRunning(id: string): Promise<void> {
  const ids = await runningIds();
  if (ids.includes(id)) await kvSet(RUNNING_KEY, JSON.stringify(ids.filter((x) => x !== id)));
}
