import { errorResponse, json } from "@/lib/api";
import { advance, elapsedMinutes } from "@/lib/engine";
import { syncInbox } from "@/lib/mailer";
import { runningIds, untrackRunning, withCampaign } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUDGET_MS = 40000;

/**
 * Background heartbeat, called every few minutes by a GitHub Actions schedule (.github/workflows/heartbeat.yml).
 * For every running campaign it reads new creator replies from Gmail, then sends whatever is due (reminders,
 * no-response, the manager's summary), so a campaign finishes on its own with nobody watching the dashboard.
 * Safe to call by anyone, any number of times: it only does what a campaign page refresh would do.
 */
export async function GET() {
  try {
    const started = Date.now();
    const done: string[] = [];
    let moved = 0;
    for (const id of await runningIds()) {
      if (Date.now() - started > BUDGET_MS) break;
      const status = await withCampaign(id, async (c) => {
        await syncInbox(c, elapsedMinutes(c));
        advance(c, elapsedMinutes(c));
        return c.status;
      });
      moved++;
      if (status === null || status !== "RUNNING") {
        await untrackRunning(id);
        done.push(id);
      }
    }
    return json({ ok: true, checked: moved, finished: done.length });
  } catch (e) {
    return errorResponse(e, "heartbeat");
  }
}
