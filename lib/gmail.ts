// Google OAuth + Gmail API, with plain fetch (no SDK).
//
// The brand manager connects her Gmail once (OAuth "Sign in with Google"). The refresh token is kept server-side
// (Redis when configured) and never returned by the API. Emails are then sent from her Gmail with gmail.send,
// and creator replies are read back from the same threads with gmail.readonly.
//
// Env (set in Vercel): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SEND_PASSCODE.
// The app is public with no login, so connecting Gmail and sending real email both require SEND_PASSCODE.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { kvDel, kvGet, kvSet } from "./store";

export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
].join(" ");

const TOKEN_KEY = "gmail:connection";
const TIMEOUT_MS = 4000;

export type Connection = { refresh_token: string; email: string; connected_at: string };

export function oauthConfig(): { id: string; secret: string; passcode: string } | null {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const passcode = process.env.SEND_PASSCODE?.trim();
  if (!id || !secret || !passcode) return null;
  return { id, secret, passcode };
}

/** Constant-time passcode check. False when no passcode is configured. */
export function passcodeOk(given: unknown): boolean {
  const cfg = oauthConfig();
  if (!cfg || typeof given !== "string" || !given) return false;
  const a = createHash("sha256").update(given.trim()).digest();
  const b = createHash("sha256").update(cfg.passcode).digest();
  return timingSafeEqual(a, b);
}

const MAX_FAILS = 8;
const FAIL_WINDOW_S = 900;

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
}

/**
 * Passcode check for a request (header X-Send-Passcode), with a lockout after repeated wrong guesses
 * (per IP and overall, 15 minutes). Every real-email action goes through this.
 */
export async function checkPasscode(req: Request): Promise<{ ok: true } | { ok: false; status: 403 | 429; message: string }> {
  const ipKey = `pc-fail:${clientIp(req)}`;
  const allKey = "pc-fail:all";
  const fails = Number((await kvGet(ipKey)) ?? 0);
  const allFails = Number((await kvGet(allKey)) ?? 0);
  if (fails >= MAX_FAILS || allFails >= MAX_FAILS * 5) {
    return { ok: false, status: 429, message: "Too many wrong passcodes. Try again in 15 minutes." };
  }
  if (passcodeOk(req.headers.get("x-send-passcode"))) return { ok: true };
  await kvSet(ipKey, String(fails + 1), FAIL_WINDOW_S);
  await kvSet(allKey, String(allFails + 1), FAIL_WINDOW_S);
  return { ok: false, status: 403, message: "Wrong passcode." };
}

export function redirectUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/api/auth/google/callback`;
}

export const STATE_COOKIE = "glowleaf_oauth";
export const stateHash = (state: string) => createHash("sha256").update(state).digest("base64url");

/**
 * Start the consent flow. Returns the Google URL and the one-time state; the caller also sets the state's hash in
 * an httpOnly cookie, so only the browser that started the flow can finish it.
 */
export async function authUrl(origin: string): Promise<{ url: string; state: string }> {
  const cfg = oauthConfig();
  if (!cfg) throw new Error("Google sign-in is not configured on the server");
  const state = randomBytes(24).toString("base64url");
  await kvSet(`oauth-state:${state}`, "1", 600);
  const p = new URLSearchParams({
    client_id: cfg.id,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${p}`, state };
}

/** One-time state check. With `cookieHash`, the state must also match the browser that started the flow. */
export async function consumeState(state: string | null, cookieHash?: string | null): Promise<boolean> {
  if (!state || !/^[A-Za-z0-9_-]{20,64}$/.test(state)) return false;
  if (cookieHash !== undefined) {
    const want = Buffer.from(stateHash(state));
    const got = Buffer.from(String(cookieHash ?? ""));
    if (got.length !== want.length || !timingSafeEqual(got, want)) return false;
  }
  const ok = (await kvGet(`oauth-state:${state}`)) !== null;
  if (ok) await kvDel(`oauth-state:${state}`);
  return ok;
}

type TokenResponse = { access_token?: string; refresh_token?: string; id_token?: string; error?: string; error_description?: string };

async function tokenRequest(body: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenResponse> {
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || data.error) {
    const permanent = data.error === "invalid_grant" || data.error === "unauthorized_client" || data.error === "invalid_client";
    throw Object.assign(new Error(`Google token error: ${data.error ?? res.status}`), { permanent });
  }
  return data;
}

/** Exchange the callback code, read the account email from the ID token, and store the connection. */
export async function completeConnection(code: string, origin: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const cfg = oauthConfig();
  if (!cfg) throw new Error("Google sign-in is not configured on the server");
  const t = await tokenRequest(
    { code, client_id: cfg.id, client_secret: cfg.secret, redirect_uri: redirectUri(origin), grant_type: "authorization_code" },
    fetchImpl,
  );
  if (!t.refresh_token) throw new Error("Google did not return a refresh token; remove the app's access in your Google account and connect again");
  let email = "";
  try {
    email = JSON.parse(Buffer.from(String(t.id_token).split(".")[1], "base64url").toString("utf8")).email ?? "";
  } catch {
    /* fall through */
  }
  if (!email) throw new Error("Could not read the Google account's email address");
  const conn: Connection = { refresh_token: t.refresh_token, email, connected_at: new Date().toISOString() };
  await kvSet(TOKEN_KEY, JSON.stringify(conn));
  return email;
}

export async function getConnection(): Promise<Connection | null> {
  const raw = await kvGet(TOKEN_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Connection;
  } catch {
    return null;
  }
}

export async function disconnect(): Promise<void> {
  await kvDel(TOKEN_KEY);
}

/** "a***@gmail.com": enough to recognise the account without publishing the address. */
export function maskEmail(email: string): string {
  const [u, d] = email.split("@");
  return d ? `${u.slice(0, 1)}***@${d}` : "***";
}

/** A fresh access token for the connected account (or null when nothing is connected). */
export async function accessToken(fetchImpl: typeof fetch = fetch): Promise<{ token: string; email: string } | null> {
  const cfg = oauthConfig();
  const conn = await getConnection();
  if (!cfg || !conn) return null;
  let t: TokenResponse;
  try {
    t = await tokenRequest(
      { client_id: cfg.id, client_secret: cfg.secret, refresh_token: conn.refresh_token, grant_type: "refresh_token" },
      fetchImpl,
    );
  } catch (err) {
    // Access revoked or the client changed: forget the connection so the app shows "not connected".
    if ((err as { permanent?: boolean }).permanent) await disconnect();
    throw err;
  }
  if (!t.access_token) throw new Error("Google did not return an access token");
  return { token: t.access_token, email: conn.email };
}

/** RFC 2822 message, base64url-encoded, for users.messages.send. Header values are sanitised. */
export function rawMessage(from: string, to: string, subject: string, body: string): string {
  const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
  const encSubject = `=?UTF-8?B?${Buffer.from(clean(subject), "utf8").toString("base64")}?=`;
  const mime = [
    `From: Glowleaf Creator Partnerships <${clean(from)}>`,
    `To: ${clean(to)}`,
    `Subject: ${encSubject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(body, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
  ].join("\r\n");
  return Buffer.from(mime, "utf8").toString("base64url");
}

export async function sendEmail(
  token: string,
  raw: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; threadId: string }> {
  const res = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; threadId?: string; error?: { message?: string } };
  if (!res.ok || !data.id) throw Object.assign(new Error(data.error?.message ?? `Gmail send failed (HTTP ${res.status})`), { status: res.status });
  return { id: data.id, threadId: data.threadId ?? data.id };
}

export type GmailMessage = { id: string; labelIds?: string[]; from: string; subject: string; text: string; internalDate: number; contentType: string };

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] };

function textOf(p: Part | undefined): string {
  if (!p) return "";
  if (p.mimeType === "text/plain" && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  for (const c of p.parts ?? []) {
    const t = textOf(c);
    if (t) return t;
  }
  if (p.mimeType === "text/html" && p.body?.data) {
    return Buffer.from(p.body.data, "base64url").toString("utf8").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
  }
  return "";
}

/** All messages in a Gmail thread, with sender, subject and plain text. */
export async function getThread(token: string, threadId: string, fetchImpl: typeof fetch = fetch): Promise<GmailMessage[]> {
  const res = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const why = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "";
    throw new Error(`Gmail thread read failed (HTTP ${res.status}) ${why}`.trim());
  }
  const data = (await res.json()) as { messages?: { id: string; labelIds?: string[]; internalDate?: string; payload?: Part }[] };
  return (data.messages ?? []).map((m) => {
    const h = (name: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? "";
    return {
      id: m.id,
      labelIds: m.labelIds,
      from: h("from"),
      subject: h("subject"),
      text: textOf(m.payload),
      internalDate: Number(m.internalDate ?? 0),
      contentType: (m.payload?.mimeType ?? h("content-type")).toLowerCase(),
    };
  });
}
