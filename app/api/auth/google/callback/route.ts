import { completeConnection, consumeState } from "@/lib/gmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Google redirects here after consent. Checks the one-time state, stores the connection, returns to the app. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = process.env.APP_URL?.trim() || url.origin;
  const back = (q: string) => Response.redirect(`${origin}/?gmail=${q}`, 302);
  try {
    if (url.searchParams.get("error")) return back("cancelled");
    const cookie = /(?:^|;\s*)glowleaf_oauth=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? null;
    if (!(await consumeState(url.searchParams.get("state"), cookie))) return back("expired");
    const code = url.searchParams.get("code");
    if (!code) return back("error");
    await completeConnection(code, origin);
    return back("connected");
  } catch (e) {
    console.error("[auth] Google callback failed", e instanceof Error ? e.message : e);
    return back("error");
  }
}
