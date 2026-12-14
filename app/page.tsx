"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Msg = {
  id: number; direction: "out" | "in"; kind: string; to?: string; from?: string; subject: string; body: string;
  at_minute: number; invite_id?: string; audience: "creator" | "manager";
  delivery?: { status: "sent" | "failed" | "skipped" | "unknown"; error?: string };
};
type ThreadView = {
  invite_id: string; creator_id: string; creator_name: string; creator_email: string; campaign: string;
  status: "PENDING" | "CONFIRMED" | "DECLINED" | "NO_RESPONSE" | "ESCALATED"; phase: string; fee: number | null;
  standard_fee: number; max_fee: number; standing_fee: number; reminders: number; clarifications: number;
  reason: string | null; last_note: string | null; escalation_topics: string[];
};
type Issue = { severity: string; message: string; sheet?: string; row?: number };
type View = {
  campaign_id: string; status: "RUNNING" | "COMPLETE" | "REJECTED"; elapsed_minutes: number;
  options: { reminder_after_minutes: number; final_wait_minutes: number; window_minutes: number };
  counts: Record<string, number>; summary_lines: string[]; threads: ThreadView[]; messages: Msg[];
  emails_to_manager: Msg[]; warnings: Issue[]; errors: Issue[]; message?: string;
};

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const SAMPLES: { label: string; text: string }[] = [
  { label: "Yes", text: "Yes, happy to do it!" },
  { label: "Counter within max", text: "Thanks! I'd need ₹12,000 for this." },
  { label: "Way above max", text: "My rate is 40k. Other brands pay me 30k and I have 400k followers." },
  { label: "Exclusivity", text: "Yes at that fee. Will you want exclusivity from me?" },
  { label: "Ad reuse", text: "Fine with the fee. Can you also reuse my reel in your paid ads?" },
  { label: "Maybe", text: "Maybe, let me check." },
  { label: "No", text: "Not interested right now, thanks." },
  { label: "Stop emailing", text: "Please stop emailing me." },
];

export default function Home() {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [over, setOver] = useState(false);
  const [reminder, setReminder] = useState(45);
  const [finalWait, setFinalWait] = useState(45);
  const [gmail, setGmail] = useState<{ configured: boolean; connected: boolean; account: string | null }>({
    configured: false,
    connected: false,
    account: null,
  });
  const [passcode, setPasscode] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const id = view?.campaign_id;
  const running = view?.status === "RUNNING";

  const call = useCallback(async (url: string, init?: RequestInit) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(url, init);
      const data = await res.json();
      if (!res.ok && !data.campaign_id) throw new Error(data.message ?? `Request failed (${res.status})`);
      setView(data);
      setSelected((s) => s ?? data.threads?.[0]?.invite_id ?? null);
      return data as View;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Something went wrong");
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const upload = useCallback(
    async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("reminder_after_minutes", String(reminder));
      fd.append("final_wait_minutes", String(finalWait));
      setSelected(null);
      await call("/api/campaigns", { method: "POST", body: fd });
    },
    [call, reminder, finalWait],
  );

  // Is a Gmail account connected for real sending? Also report the result of a Google sign-in redirect.
  useEffect(() => {
    fetch("/api/auth/google", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setGmail({ configured: Boolean(d.configured), connected: Boolean(d.connected), account: d.account ?? null }))
      .catch(() => {});
    const q = new URLSearchParams(window.location.search).get("gmail");
    if (q) {
      const msg: Record<string, string> = {
        connected: "Gmail connected. Rosters uploaded here now send real emails.",
        cancelled: "Google sign-in was cancelled.",
        expired: "The sign-in link expired. Please try again.",
        error: "Google sign-in failed. Please try again.",
      };
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotice(msg[q] ?? null);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  const connectGmail = async () => {
    setErr(null);
    const res = await fetch("/api/auth/google", { method: "POST", headers: { "X-Send-Passcode": passcode } });
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.url) window.location.href = d.url;
    else setErr(d.message ?? "Could not start Google sign-in");
  };

  const disconnectGmail = async () => {
    setErr(null);
    const res = await fetch("/api/auth/google", { method: "DELETE", headers: { "X-Send-Passcode": passcode } });
    const d = await res.json().catch(() => ({}));
    if (res.ok) setGmail((g) => ({ ...g, connected: false, account: null }));
    else setErr(d.message ?? "Could not disconnect Gmail");
  };

  const useDemo = async () => {
    const res = await fetch("/api/template?demo=1");
    const blob = await res.blob();
    await upload(new File([blob], "glowleaf-demo-roster.xlsx"));
  };

  // Keep the clock honest: re-read the campaign every 15 s while it is running.
  useEffect(() => {
    if (!id || !running) return;
    const t = setInterval(() => {
      fetch(`/api/campaigns/${id}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => d.campaign_id && setView(d))
        .catch(() => {});
    }, 15000);
    return () => clearInterval(t);
  }, [id, running]);

  const thread = useMemo(() => view?.threads.find((t) => t.invite_id === selected) ?? null, [view, selected]);
  const threadMsgs = useMemo(
    () => (view && selected ? view.messages.filter((m) => m.invite_id === selected && m.audience === "creator") : []),
    [view, selected],
  );
  const summaryMail = view?.messages.find((m) => m.kind === "summary");
  const escalations = view?.emails_to_manager.filter((m) => m.kind === "escalation") ?? [];

  const sendReply = async () => {
    if (!id || !selected || !reply.trim()) return;
    const data = await call(`/api/campaigns/${id}/reply`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(passcode ? { "X-Send-Passcode": passcode } : {}) },
      body: JSON.stringify({ invite_id: selected, body: reply }),
    });
    if (data) setReply("");
  };

  const c = view?.counts ?? {};

  return (
    <main className="wrap">
      <header className="top">
        <div>
          <h1>Glowleaf Creator Outreach</h1>
          <p className="lede">
            Upload the creator list for a campaign. Every creator is emailed, negotiated with inside the approved
            fees, and you hear back once, with every creator either confirmed or clearly accounted for.
          </p>
        </div>
        <div className="row">
          <a className="btn small" href="/api/template" download>Download template</a>
          <a className="btn small" href="/api/template?demo=1" download>Download demo roster</a>
        </div>
      </header>

      <section className="card" aria-labelledby="start">
        <h2 id="start">1. Start a campaign</h2>
        <div
          className={`drop${over ? " over" : ""}`}
          role="button"
          tabIndex={0}
          aria-label="Upload the roster Excel file"
          onClick={() => fileRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) upload(f);
          }}
        >
          <strong>Drop the roster here</strong>, or click to choose an .xlsx file
          <div className="small">Two sheets: Creators and Invitations</div>
          <input
            ref={fileRef} type="file" accept=".xlsx" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }}
          />
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="primary" onClick={useDemo} disabled={busy}>Try the demo roster (11 creators)</button>
          <span className="muted small">Uses made-up creators so you can see every case: yes, counter, over the cap, exclusivity, silence.</span>
        </div>
        <p className="small" style={{ margin: "12px 0 0" }}>
          {gmail.connected
            ? `✉ Emails go out for real from ${gmail.account} to the addresses in your roster, and replies are read automatically. example.com addresses are simulated.`
            : "Emails are simulated and shown below (no Gmail account is connected)."}
        </p>
        {gmail.configured && (
          <details style={{ marginTop: 12 }}>
            <summary>Owner settings</summary>
            <div className="row" style={{ marginTop: 10 }}>
              <input
                type="password"
                aria-label="Owner passcode"
                placeholder="Owner passcode"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                style={{ width: 170, font: "inherit", padding: "6px 10px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--bg)", color: "var(--text)" }}
              />
              {gmail.connected ? (
                <button className="small" onClick={disconnectGmail} disabled={!passcode}>Disconnect Gmail</button>
              ) : (
                <button className="small" onClick={connectGmail} disabled={!passcode}>Connect Gmail (Sign in with Google)</button>
              )}
            </div>
          </details>
        )}
        {notice && <div className="alert warn" style={{ marginTop: 12, marginBottom: 0 }}>{notice}</div>}
        <details style={{ marginTop: 12 }}>
          <summary>Timing options</summary>
          <div className="opts">
            <div>
              <label htmlFor="rem">Reminder after (minutes)</label>
              <input id="rem" type="number" min={1} value={reminder} onChange={(e) => setReminder(Number(e.target.value) || 45)} />
            </div>
            <div>
              <label htmlFor="fin">Then wait (minutes) before closing</label>
              <input id="fin" type="number" min={1} value={finalWait} onChange={(e) => setFinalWait(Number(e.target.value) || 45)} />
            </div>
            <div>
              <label>Hard stop</label>
              <div className="mono" style={{ paddingTop: 8 }}>120 minutes</div>
            </div>
          </div>
        </details>
      </section>

      {err && <div className="alert bad" role="alert">{err}</div>}

      {view?.status === "REJECTED" && (
        <section className="card" aria-labelledby="rej">
          <h2 id="rej">The roster has problems</h2>
          <div className="alert bad" role="alert">
            <strong>Nothing was sent to any creator.</strong> The manager was told what to fix.
            <ul>{view.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
          </div>
          {view.emails_to_manager.map((m) => (
            <div className="mail" key={m.id}>
              <div className="small muted">To {m.to}</div>
              <div className="subj">{m.subject}</div>
              <pre>{m.body}</pre>
            </div>
          ))}
          {!view.emails_to_manager.length && (
            <p className="muted small">No manager email was found in the file, so there was nobody to notify.</p>
          )}
        </section>
      )}

      {view && view.status !== "REJECTED" && (
        <>
          {view.warnings.length > 0 && (
            <div className="alert warn">
              <strong>Heads up</strong>
              <ul>{view.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
            </div>
          )}

          <section className="card" aria-labelledby="camp">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
              <h2 id="camp" style={{ margin: 0 }}>2. Campaign {view.campaign_id.replace("cmp_", "")}</h2>
              <div className="row">
                <span className="mono muted">
                  minute {Math.min(view.elapsed_minutes, view.options.window_minutes).toFixed(0)} / {view.options.window_minutes}
                </span>
                <button className="small" disabled={busy || !running} onClick={() => call(`/api/campaigns/${id}/simulate`, { method: "POST" })}>
                  Simulate all creators
                </button>
                <button className="small" disabled={busy || !running} onClick={() => call(`/api/campaigns/${id}/tick`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ minutes: 30 }) })}>
                  Fast-forward 30 min
                </button>
                <button className="small" disabled={busy} onClick={() => call(`/api/campaigns/${id}`)}>Refresh</button>
              </div>
            </div>

            <div className="chips" aria-label="Outcome counts">
              <span className="chip ok">{c.CONFIRMED ?? 0} confirmed · {rupees(c.committed ?? 0)}</span>
              <span className="chip warn">{c.PENDING ?? 0} waiting</span>
              <span className="chip esc">{c.ESCALATED ?? 0} need you</span>
              <span className="chip bad">{c.DECLINED ?? 0} declined</span>
              <span className="chip">{c.NO_RESPONSE ?? 0} no response</span>
              <span className="chip">{view.status === "COMPLETE" ? "Summary sent" : "Running"}</span>
            </div>

            <div className="grid2">
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr><th>Invite</th><th>Creator</th><th>Status</th><th>Fee</th><th>Offer / cap</th></tr>
                  </thead>
                  <tbody>
                    {view.threads.map((t) => (
                      <tr key={t.invite_id} className={t.invite_id === selected ? "sel" : ""} onClick={() => setSelected(t.invite_id)}>
                        <td className="mono">{t.invite_id}</td>
                        <td>
                          {t.creator_name}
                          <div className="small muted">{t.last_note ?? t.reason ?? "Waiting for a reply"}</div>
                        </td>
                        <td><span className={`pill ${t.status}`}>{t.status.replace("_", " ")}</span></td>
                        <td className="mono">{t.fee !== null ? rupees(t.fee) : "-"}</td>
                        <td className="mono small">{rupees(t.standard_fee)} / {rupees(t.max_fee)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                {thread ? (
                  <>
                    <h3>{thread.creator_name} <span className="mono muted small">{thread.invite_id}</span></h3>
                    <div className="thread" aria-live="polite">
                      {threadMsgs.map((m) => (
                        <div key={m.id} className={`msg ${m.direction}`}>
                          <div className="meta">
                            <span>{m.direction === "out" ? `To ${m.to}` : `From ${m.from}`}</span>
                            <span>minute {m.at_minute.toFixed(0)}</span>
                            <span>{m.kind}</span>
                            {m.delivery && (
                              <span title={m.delivery.error ?? "Delivered to the test inbox"}>
                                {m.delivery.status === "sent"
                                  ? "✉ sent for real"
                                  : m.delivery.status === "failed"
                                    ? "⚠ delivery failed"
                                    : m.delivery.status === "unknown"
                                      ? "? delivery unconfirmed"
                                      : "not sent"}
                              </span>
                            )}
                          </div>
                          <div className="subj">{m.subject}</div>
                          <pre>{m.body}</pre>
                        </div>
                      ))}
                    </div>
                    {thread.status === "PENDING" ? (
                      <>
                        <label htmlFor="reply">Reply as {thread.creator_name.split(" ")[0]}</label>
                        <textarea id="reply" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Type what the creator would write back..." />
                        <div className="samples">
                          {SAMPLES.map((s) => (
                            <button key={s.label} className="small" onClick={() => setReply(s.text)}>{s.label}</button>
                          ))}
                        </div>
                        <button className="primary" disabled={busy || !reply.trim()} onClick={sendReply}>Send reply</button>
                      </>
                    ) : (
                      <p className="muted small">This invitation is closed: {thread.reason}.</p>
                    )}
                  </>
                ) : (
                  <p className="muted">Pick an invitation to see its emails.</p>
                )}
              </div>
            </div>
          </section>

          <section className="card" aria-labelledby="mgr">
            <h2 id="mgr">3. Brand manager&rsquo;s inbox</h2>
            {escalations.length === 0 && !summaryMail && <p className="muted">Nothing yet. Escalations and the final summary land here.</p>}
            {escalations.map((m) => (
              <div className="mail" key={m.id}>
                <div className="small muted">To {m.to} · minute {m.at_minute.toFixed(0)}</div>
                <div className="subj">{m.subject}</div>
                <pre>{m.body}</pre>
              </div>
            ))}
            {summaryMail && (
              <div className="mail">
                <div className="small muted">To {summaryMail.to} · minute {summaryMail.at_minute.toFixed(0)}</div>
                <div className="subj">{summaryMail.subject}</div>
                <pre>{summaryMail.body}</pre>
              </div>
            )}
          </section>
        </>
      )}

      <section className="card" aria-labelledby="api">
        <h2 id="api">For automated testing</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Everything above is also an API. Emails are simulated: every email the system &ldquo;sends&rdquo; is returned in the
          response, and creator replies are posted back in.
        </p>
        <details>
          <summary>Endpoints and examples</summary>
          <pre className="code">{`# Start a campaign from the roster (201 started, 422 invalid roster)
curl -F file=@roster.xlsx $URL/api/campaigns

# Creator replies (matched by invite_id, the [INV-xxx] subject tag, or sender email)
curl -X POST $URL/api/campaigns/$ID/reply -H 'content-type: application/json' \\
  -d '{"invite_id":"INV-001","body":"I would need 12,000"}'

# Move the clock (reminders, no-response) and read the result
curl -X POST $URL/api/campaigns/$ID/tick -H 'content-type: application/json' -d '{"minutes":120}'
curl $URL/api/campaigns/$ID

# One shot: roster + scripted replies in, finished campaign out
curl -F file=@roster.xlsx -F 'replies=[{"invite_id":"INV-001","body":"Yes!"}]' $URL/api/run`}</pre>
          <p className="small muted">
            Response fields: <span className="mono">status</span>, <span className="mono">summary_lines</span> (e.g.{" "}
            <span className="mono">INV-001 | CONFIRMED | 12000</span>), <span className="mono">emails_to_creators</span>,{" "}
            <span className="mono">emails_to_manager</span>, <span className="mono">threads</span>, <span className="mono">errors</span>.
          </p>
        </details>
      </section>
    </main>
  );
}
