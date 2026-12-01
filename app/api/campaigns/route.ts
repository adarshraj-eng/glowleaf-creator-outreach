import { json, persistAndRespond, preflight, readRoster, startFromInput } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Upload a roster and start outreach.
 *  - multipart/form-data with the .xlsx as a file field, OR a raw .xlsx body, OR JSON { creators, invitations }
 *  - 201 when outreach started; 422 when the roster is invalid (manager told, nothing sent to creators)
 */
export async function POST(req: Request) {
  const input = await readRoster(req);
  const c = await startFromInput(input);
  return persistAndRespond(c, c.status === "REJECTED" ? 422 : 201);
}

export async function GET() {
  return json({
    name: "Glowleaf creator outreach",
    usage: "POST a roster (.xlsx) to this URL to start a campaign. See /api/docs.",
  });
}
