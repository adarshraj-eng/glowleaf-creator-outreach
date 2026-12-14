import { describe, expect, it } from "vitest";
import { createCampaign } from "../lib/engine";
import { loadCampaign, runningIds, saveCampaign, trackRunning } from "../lib/store";

describe("background heartbeat (/api/cron)", () => {
  it("moves a running campaign forward on the real clock and stops tracking it once it is complete", async () => {
    const roster = {
      creators: [{ creator_id: "C001", name: "Riya", email: "riya@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 }],
      invitations: [{ invite_id: "INV-001", creator_id: "C001", campaign: "Glow", deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: "m@example.com" }],
    };
    // Started 3 hours ago: by now the reminder, NO_RESPONSE and the summary are all due.
    const c = createCampaign(roster, [], {}, Date.now() - 3 * 3600_000);
    await saveCampaign(c);
    await trackRunning(c.id);
    const { GET } = await import("../app/api/cron/route");
    const res = await (await GET()).json();
    expect(res.ok).toBe(true);
    const after = await loadCampaign(c.id);
    expect(after?.status).toBe("COMPLETE");
    expect(after?.messages.map((m) => m.kind)).toEqual(["invite", "reminder", "summary"]);
    expect(await runningIds()).not.toContain(c.id);
  });
});
