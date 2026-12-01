// Campaign storage.
// Default: in-memory plus a temp-file copy (survives dev reloads and warm serverless instances).
// For durable storage on Vercel set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN
// (Upstash Redis from the Vercel Marketplace) and campaigns are kept there for 24 hours.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Campaign } from "./types";

const g = globalThis as unknown as { __glowleaf?: Map<string, Campaign> };
const mem = (g.__glowleaf ??= new Map<string, Campaign>());
const dir = path.join(os.tmpdir(), "glowleaf-outreach");
const safe = (id: string) => /^[a-z0-9_]{3,40}$/i.test(id);

const redisUrl = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;

async function redis(cmd: (string | number)[]) {
  const res = await fetch(redisUrl!, {
    method: "POST",
    headers: { Authorization: `Bearer ${redisToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Redis ${res.status}`);
  return (await res.json()) as { result: unknown };
}

export async function saveCampaign(c: Campaign): Promise<void> {
  if (!safe(c.id)) throw new Error("bad campaign id");
  mem.set(c.id, c);
  const json = JSON.stringify(c);
  if (redisUrl && redisToken) {
    try {
      await redis(["SET", `glowleaf:${c.id}`, json, "EX", 86400]);
    } catch {
      /* fall through to the file copy */
    }
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${c.id}.json`), json);
  } catch {
    /* read-only filesystem: memory still works */
  }
}

export async function loadCampaign(id: string): Promise<Campaign | null> {
  if (!safe(id)) return null;
  if (redisUrl && redisToken) {
    try {
      const r = await redis(["GET", `glowleaf:${id}`]);
      if (typeof r.result === "string") {
        const c = JSON.parse(r.result) as Campaign;
        mem.set(id, c);
        return c;
      }
    } catch {
      /* fall back */
    }
  }
  const cached = mem.get(id);
  if (cached) return cached;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8")) as Campaign;
    mem.set(id, c);
    return c;
  } catch {
    return null;
  }
}
