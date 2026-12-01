# Glowleaf Creator Outreach

Mesa T2 AI mid-term build (Section B, Glowleaf Skincare). A brand manager uploads the creator roster for a
campaign. The system emails every creator, negotiates inside the approved fees, and sends the manager one
summary with every invitation either confirmed or clearly accounted for.

## How it works

```
Trigger        Input         Context              Processing                         AI / reading        Output
upload  ->  roster.xlsx ->  fees, cap, brief -> validate roster, timers, fee cap ->  understand reply ->  emails + summary
                                                  (plain code, no model)             (words -> intent)
                                                                  human review gate: exclusivity / ad reuse -> manager
```

- `lib/parse.ts` reads the Creators and Invitations sheets and checks them. A bad roster (missing sheet, empty
  list, creator with no email, invitation for an unknown creator, invitation with no manager email, max fee below
  standard fee, duplicates, bad numbers) produces one email to the manager and **nothing to any creator**.
- `lib/classify.ts` reads a reply in the creator's own words: accept, decline, counter with a fee, opt-out,
  unclear, plus any topic the brief does not cover. It ignores quoted history, other-brand rates, follower
  counts, dates and phone numbers when looking for the fee being asked.
- `lib/engine.ts` is the state machine. **The rules live in code, not in a prompt:**
  - Offer the standard fee. Agree to any ask up to the approved maximum.
  - Ask above the maximum: come back **once** with the maximum, then a polite no. Audience size or other offers
    never move it. A hard guard throws if any email would carry a fee above the maximum.
  - A deal exists only when the creator clearly says yes to a specific fee.
  - Exclusivity, ad reuse or other out-of-brief asks: neither agreed nor refused. The manager gets
    `ESCALATION [INV-004]`, the creator gets a neutral holding note.
  - Unclear reply: one clarifying email, then it counts as a no.
  - No reply: one reminder, then `NO_RESPONSE`. Hard stop at 120 minutes so the summary always arrives inside
    two hours.
  - Opt-out ("stop emailing me"): `DECLINED`, never emailed again, across all of that creator's invitations.
  - After the counter at the maximum, a refusal or "still too low" gets the polite no and `DECLINED`.
  - Out-of-office and other automatic replies are ignored; the reminder clock keeps running.
- `lib/emails.ts` holds all wording. Creator emails start with `[INV-001]`.
- Every API route returns JSON, including for broken input (400 when the body can't be read, 422 when the roster
  is unusable, 404 for an unknown campaign). Each campaign change runs under a per-campaign lock.

## Run it

```
npm install
npm run dev       # http://localhost:3000
npm test          # 372 tests: reply reading, fee cap, every rule above, roster validation, API errors,
                  # parallel requests, and a 250-reply regression corpus from an adversarial review
```

Click **Try the demo roster** to watch 11 made-up creators play every case, or **Simulate all creators**.

## API (for automated testing)

Emails are simulated: everything the system sends comes back in the response, and creator replies are posted in.

| Call | What it does |
|---|---|
| `POST /api/campaigns` | Start a campaign. Multipart file field (any name), raw `.xlsx` body, or JSON `{creators, invitations}`. `201` started, `422` invalid roster. |
| `POST /api/campaigns/:id/reply` | A creator reply `{invite_id?, from?, subject?, body}`. Matched by invite ID, then the `[INV-xxx]` tag in the subject, then sender email. |
| `POST /api/campaigns/:id/tick` | Fast-forward the clock `{minutes}`. Fires reminders and no-response. |
| `GET /api/campaigns/:id` | Current state (also applies timers due now). |
| `POST /api/run` | One shot: roster + `replies: [{invite_id, body, at_minute?}]` (or `simulate: true`) in, finished campaign out. |
| `GET /api/template`, `?demo=1` | Blank roster template, or the filled 11-creator demo roster. |

Response fields: `status`, `summary_lines` (`INV-001 | CONFIRMED | 12000`), `emails_to_creators`,
`emails_to_manager`, `threads`, `errors`, `warnings`.

Subjects: `ESCALATION [INV-004]` and `Creator outreach summary` are exactly as the brief words them. Every
creator-facing subject starts with the invite ID. The summary body is only the one-line-per-invitation list.

## Assumptions (decided because the brief is silent)

- Reminder after 45 minutes of silence, then 45 more before `NO_RESPONSE` (both adjustable on upload).
- A creator asking for **less** than the standard fee is agreed at the lower fee they asked for.
- An ask that is a range ("12-15k") is read as the upper figure.
- A creator declining outright gets no further email (the brief only asks for a polite no when they push above the cap).
- A creator whose reply covers something the brief already states (e.g. deliverables mention usage rights) is not escalated.

## Storage on Vercel

Campaign state is kept in memory plus a temp file, which is fine for a single warm instance. For durable
state across serverless instances, add an Upstash Redis store from the Vercel Marketplace; the app picks up
`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`) automatically.
`POST /api/run` needs no storage at all.

## Real email from Gmail (optional)

The brand manager can connect her Gmail with Google sign-in. A campaign started with **Send real emails** ticked
then sends every email from that Gmail to the real recipients, and reads creator replies back from the Gmail
threads automatically (each time the campaign is opened or refreshed). Everything is still recorded in the app.

Setup (Google Cloud Console): enable the Gmail API, create an OAuth consent screen (External, Testing, add your
Gmail as a test user) and a Web OAuth client with the redirect URI
`https://<your-app>/api/auth/google/callback`. In Vercel set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
`SEND_PASSCODE` (a long passphrase). Optional: `APP_URL` if the app runs on a custom domain.

Safety: the site is public, so connecting Gmail, sending real email and typing replies on a real campaign all need
the passcode (locked for 15 minutes after repeated wrong guesses). Sign-in is tied to the browser that started it.
`/api/run` never sends. At most 30 real emails per campaign. Only the invited creator's own replies are read
(bounces and third parties are ignored), in the order they arrived. Fast-forward and simulated creators are
disabled on real campaigns. Tokens are kept server-side only; a revoked connection is detected and dropped.
