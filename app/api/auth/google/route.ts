import { errorResponse, json, preflight } from "@/lib/api";
import { STATE_COOKIE, authUrl, checkPasscode, disconnect, getConnection, maskEmail, oauthConfig, stateHash } from "@/lib/gmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const origin = (req: Request) => process.env.APP_URL?.trim() || new URL(req.url).origin;

/** Connection status (never the full address or any token). */
export async function GET() {
  try {
    const conn = oauthConfig() ? await getConnection() : null;
    return json({ configured: Boolean(oauthConfig()), connected: Boolean(conn), account: conn ? maskEmail(conn.email) : null });
  } catch (e) {
    return errorResponse(e, "Gmail status");
  }
}

/**
 * Start "Sign in with Google". Needs the passcode (header X-Send-Passcode). Returns { url } to open, and sets an
 * httpOnly cookie so only this browser can complete the sign-in.
 */
export async function POST(req: Request) {
  try {
    if (!oauthConfig()) return json({ ok: false, message: "Google sign-in is not configured on the server." }, 503);
    const pc = await checkPasscode(req);
    if (!pc.ok) return json({ ok: false, message: pc.message }, pc.status);
    const { url, state } = await authUrl(origin(req));
    const res = json({ ok: true, url });
    const secure = origin(req).startsWith("https:") ? "; Secure" : "";
    res.headers.append("Set-Cookie", `${STATE_COOKIE}=${stateHash(state)}; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    return res;
  } catch (e) {
    return errorResponse(e, "Google sign-in");
  }
}

/** Disconnect the Gmail account. Needs the passcode. */
export async function DELETE(req: Request) {
  try {
    const pc = await checkPasscode(req);
    if (!pc.ok) return json({ ok: false, message: pc.message }, pc.status);
    await disconnect();
    return json({ ok: true, connected: false });
  } catch (e) {
    return errorResponse(e, "Gmail disconnect");
  }
}
