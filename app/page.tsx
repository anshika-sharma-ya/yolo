"use client";

import { useCallback, useEffect, useState } from "react";
import type { Brief } from "@/lib/features";
import type { MoneyItem } from "@/lib/money";
import { BADGES, level, type Rewards } from "@/lib/rewards";
import type { ActivityEvent, Application, Approval, CalEvent, Email, Task, Workflow } from "@/lib/types";

type Screen = "home" | "ask" | "schedule" | "approvals" | "tasks" | "activity" | "me" | "compose" | "apps" | "money" | "focus";
type ComposeSeed = { to?: string; prompt?: string; followUp?: boolean; subject?: string; body?: string; threadId?: string; channel?: "email" | "whatsapp" };
type State = {
  user: { name: string; prefs: string[] };
  ai: "claude" | "gemini" | null;
  google: { available: boolean; email: string | null };
  agendaError: boolean;
  workflows: Workflow[];
  approvals: Approval[];
  activity: ActivityEvent[];
  tasks: Task[];
  applications: Application[];
  money: MoneyItem[];
  rewards: Rewards;
  agenda: CalEvent[];
};

const PROMPTS = [
  "Prep me for tomorrow and handle important emails",
  "Make my resume: B.Tech CSE 2027, React + Node, built a UPI fraud detector, intern at Kite Labs",
  "Make a 6-slide ppt on climate change for my class",
  "Check my returns, renewals and bills",
  "Update my application tracker",
  "Follow up on my last meeting",
  "Plan my week",
];
const TONES = ["blue", "pink", "yellow", "lilac", "mint"];
const MAIL_TOOLS = ["gmail.send", "gmail.draft"];
const GOOGLE_RESULT: Record<string, string> = {
  connected: "Google connected ✓",
  denied: "Google wasn't connected",
  expired: "That sign-in expired. Try again.",
  failed: "Couldn't connect Google. Try again.",
  not_configured: "Google isn't set up on this server yet",
};

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const initial = (n?: string) => (!n || n === "there" ? "Y" : n[0].toUpperCase());
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

async function api<T>(url: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await res.json();
  if (!res.ok) throw Object.assign(new Error(j.error ?? "Something went wrong"), { invite: !!j.invite });
  return j;
}

export default function Home() {
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [state, setState] = useState<State | null>(null);
  const [toast, setToast] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needInvite, setNeedInvite] = useState(false);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [seed, setSeed] = useState<ComposeSeed>({});

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  };
  const refresh = useCallback(
    () =>
      api<State>("/api/state")
        .then((st) => {
          setState(st);
          setNeedInvite(false);
        })
        .catch((e) => (e.invite ? setNeedInvite(true) : flash(e.message))),
    [],
  );
  const loadBrief = useCallback((again = false) => api<Brief>(`/api/brief${again ? "?refresh=1" : ""}`).then(setBrief).catch(() => {}), []);

  useEffect(() => setOnboarded(localStorage.getItem("yolo:onboarded") === "1"), []);
  // back from Google sign-in: show the result once and clean the URL
  useEffect(() => {
    const r = new URLSearchParams(location.search).get("google");
    if (!r) return;
    flash(GOOGLE_RESULT[r] ?? "Google sign-in finished");
    setScreen("me");
    history.replaceState(null, "", "/");
  }, []);
  useEffect(() => {
    if (!onboarded) return;
    refresh().then(() => loadBrief()); // brief after state: the first state call is what creates the account
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 20000);
    return () => clearInterval(t);
  }, [onboarded, refresh, loadBrief]);

  // keyboard: "/" or Ctrl/⌘+K opens Ask, Esc closes it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setAskOpen(true);
      } else if (e.key === "Escape") setAskOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    try {
      await fn();
      if (ok) flash(ok);
    } catch (e) {
      flash((e as Error).message);
    } finally {
      setBusy(false);
      refresh();
    }
  }
  const send = (request: string, answerTo?: string) =>
    act(async () => {
      setAskOpen(false);
      setScreen("ask");
      const wf = await api<Workflow>("/api/ask", { request, answerTo });
      flash(wf.status === "blocked" && wf.question ? "yolo has a question for you" : wf.status === "blocked" ? "Plan ready. Some steps need your OK." : wf.status === "completed" ? "Done ✓" : "Plan ready");
    });
  const decide = (a: Approval, approve: boolean, args?: Record<string, unknown>) =>
    act(() => api(`/api/approvals/${a.id}`, { approve, args }), approve ? `Approved: ${a.title.toLowerCase()}` : `Skipped: ${a.title.toLowerCase()}`);
  const compose = (sd: ComposeSeed = {}) => {
    setSeed(sd);
    setScreen("compose");
  };
  const control = (wf: Workflow, action: "retry" | "cancel") => act(() => api(`/api/workflows/${wf.id}`, { action }), action === "retry" ? "Trying again" : "Cancelled");

  if (onboarded === null) return <div className="splash" />;
  if (needInvite) return <InviteGate onJoined={() => refresh().then(() => loadBrief())} />;
  if (!onboarded)
    return (
      <Welcome
        onStart={() => {
          localStorage.setItem("yolo:onboarded", "1");
          setOnboarded(true);
        }}
      />
    );

  const s = state;
  const pending = s?.approvals ?? [];
  const running = s?.workflows.filter((w) => w.status === "running" || w.status === "blocked") ?? [];
  const openTasks = s?.tasks.filter((t) => !t.done) ?? [];
  const todaySteps = s?.workflows.filter((w) => sameDay(new Date(w.createdAt), new Date())).flatMap((w) => w.steps) ?? [];
  const doneCount = todaySteps.filter((x) => x.status === "done").length;

  return (
    <div className="app">
      <header className="top">
        <span className="logo"><Mark />yolo</span>
        {s && <button className="points" aria-label={`${s.rewards.points} points, ${s.rewards.streak}-day streak`} onClick={() => setScreen("me")}>⭐ {s.rewards.points}{s.rewards.streak > 1 ? ` · 🔥${s.rewards.streak}` : ""}</button>}
        <button className="round" aria-label="Activity" onClick={() => setScreen("activity")}><Icon d="M6 8a6 6 0 1112 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 004 0" /></button>
        <button className="round" aria-label="Schedule" onClick={() => setScreen("schedule")}><Icon d="M4 6h16v14H4zM4 10h16M9 3v4M15 3v4" /></button>
        <button className="avatar" aria-label="Your profile" onClick={() => setScreen("me")}>{initial(s?.user.name)}</button>
      </header>

      <main className={`screen ${screen}`}>
        {!s && <div className="card empty">Loading your day…</div>}

        {s && screen === "home" && (
          <div className="home-grid">
            <div className="home-main">
              <p className="hello">{greeting()}{s.user.name !== "there" ? `, ${s.user.name}` : ""} 👋</p>
              {brief && <BriefCard brief={brief} waiting={pending.length} onRefresh={() => loadBrief(true)} onApprovals={() => setScreen("approvals")} onReply={(m, body) => compose({ to: m.from.match(/<(.+)>/)?.[1] ?? m.from, subject: m.subject.startsWith("Re:") ? m.subject : `Re: ${m.subject}`, body, threadId: m.threadId })} />}
              <section className="card today-card">
                <div className="today-head">
                  <div>
                    <span className="eyebrow">Today with yolo</span>
                    <p className="today-num">
                      <b>{doneCount}</b>/{todaySteps.length || 0} done
                    </p>
                  </div>
                  <button className="waiting" onClick={() => setScreen("approvals")}>
                    <b>{pending.length}</b> need you
                  </button>
                </div>
                {todaySteps.length > 0 ? (
                  <>
                    <div className="segments" style={{ gridTemplateColumns: `repeat(${Math.min(todaySteps.length, 10)}, 1fr)` }} role="img" aria-label={`${doneCount} of ${todaySteps.length} steps done`}>
                      {todaySteps.slice(0, 10).map((x, i) => <span key={x.id} className={`seg s${i % 5} ${x.status === "done" ? "done" : ""}`} title={x.description} />)}
                    </div>
                    <ul className="step-list">
                      {todaySteps.slice(0, 6).map((x) => <li key={x.id} className={x.status === "done" ? "done" : ""}>{x.description}</li>)}
                    </ul>
                  </>
                ) : (
                  <p className="muted small">Nothing delegated yet today. Ask yolo for something below.</p>
                )}
              </section>

              <section className="card promo">
                <div>
                  <h2>Delegate it, don&apos;t juggle it</h2>
                  <p>Tell yolo what you need. You approve before anything is sent.</p>
                  <button className="pill-btn" onClick={() => setAskOpen(true)}>✦ Ask yolo</button>
                </div>
                <Buddy />
              </section>

              <div className="tiles">
                <Tile tone="blue" title="Approvals" sub={`${pending.length} waiting`} onClick={() => setScreen("approvals")} art={<Icon d="M5 13l4 4L19 7" big />} />
                <Tile tone="yellow" title="Workflows" sub={`${running.length} in motion`} onClick={() => setScreen("ask")} art={<Icon d="M13 2L3 14h9l-1 8 10-12h-9z" big />} />
                <Tile tone="mint" title="Tasks" sub={`${openTasks.length} open`} onClick={() => setScreen("tasks")} art={<Icon d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" big />} />
                <Tile tone="lilac" title="Activity" sub="What yolo did" onClick={() => setScreen("activity")} art={<Icon d="M12 8v5l3 2M12 21a9 9 0 110-18 9 9 0 010 18z" big />} />
                <Tile tone="pink" title="Write an email" sub="AI drafts, you send" onClick={() => compose()} art={<Icon d="M4 6h16v12H4zM4 7l8 6 8-6" big />} />
                <Tile tone="blue" title="Applications" sub={`${s.applications.filter((a) => a.status !== "rejected").length} active`} onClick={() => setScreen("apps")} art={<Icon d="M4 7h16v12H4zM9 7V5h6v2" big />} />
                <Tile tone="yellow" title="Money & deadlines" sub={`${s.money.filter((m) => !m.done).length} to watch`} onClick={() => setScreen("money")} art={<Icon d="M3 7h18v10H3zM7 12h.01M17 12h.01M12 9.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5z" big />} />
                <Tile tone="mint" title="Focus timer" sub="Earn +15 per session" onClick={() => setScreen("focus")} art={<Icon d="M12 8v5l3 2M12 21a9 9 0 110-18 9 9 0 010 18zM9 2h6" big />} />
              </div>
            </div>
            <aside className="home-side"><Schedule agenda={s.agenda} /></aside>
          </div>
        )}

        {s && screen === "schedule" && <Schedule agenda={s.agenda} onBack={() => setScreen("home")} />}

        {s && screen === "ask" && (
          <section className="chat">
            <Back title="Ask yolo" onBack={() => setScreen("home")} />
            {!s.ai && <p className="note">Practice mode: plans come from built-in templates. Add a free GEMINI_API_KEY (or ANTHROPIC_API_KEY) to plan any request with AI.</p>}
            <AskBox busy={busy} onSend={(r) => send(r)} />
            {busy && <div className="card thinking">Planning… reading your inbox and calendar</div>}
            {s.workflows.length === 0 && !busy && <div className="card empty">Your requests and yolo&apos;s plans show up here.</div>}
            {s.workflows.map((w) => <WorkflowCard key={w.id} wf={w} onAnswer={(a) => send(a, w.id)} onOpenApprovals={() => setScreen("approvals")} onControl={(x) => control(w, x)} busy={busy} />)}
          </section>
        )}

        {s && screen === "compose" && <Compose key={JSON.stringify(seed)} seed={seed} busy={busy} onBack={() => setScreen("home")} act={act} onSent={() => setScreen("activity")} />}

        {s && screen === "money" && (
          <Money
            items={s.money}
            busy={busy}
            onBack={() => setScreen("home")}
            onScan={() => act(() => api("/api/ask", { request: "Check my returns, renewals and bills" }), "Checked your email")}
            onDone={(m) => act(() => api("/api/money", { id: m.id, done: !m.done }, "PATCH"))}
            onCancelEmail={(m) => compose({ prompt: `Please cancel my ${m.merchant} ${m.kind === "subscription" ? "subscription and stop the autopay/auto-debit" : "order and start a return"}. ${m.title}.` })}
          />
        )}

        {s && screen === "focus" && <Focus busy={busy} act={act} onBack={() => setScreen("home")} />}

        {s && screen === "apps" && <Apps apps={s.applications} busy={busy} onBack={() => setScreen("home")} onScan={() => act(() => api("/api/ask", { request: "Update my application tracker" }), "Tracker updated")} />}

        {s && screen === "approvals" && (
          <section>
            <Back title="Your OK" onBack={() => setScreen("home")} />
            <p className="muted">Nothing is sent or changed until you approve it.</p>
            {pending.length === 0 && <div className="card empty">All clear. Nothing waiting on you 🎉</div>}
            {pending.map((a) => <ApprovalCard key={a.id} a={a} busy={busy} onDecide={decide} />)}
          </section>
        )}

        {s && screen === "tasks" && (
          <Tasks
            tasks={s.tasks}
            onBack={() => setScreen("home")}
            onAdd={(title) => act(() => api("/api/tasks", { title }), "Task added")}
            onToggle={(t) => act(() => api("/api/tasks", { id: t.id, done: !t.done }, "PATCH"))}
            onNudge={(t) => compose({ to: t.check!.to, prompt: `Politely follow up on my earlier email (${t.title.replace(/^Reply from [^:]+:\s*/, "")}) and ask if they had a chance to look at it.`, followUp: true })}
          />
        )}

        {s && screen === "activity" && (
          <section>
            <Back title="Activity" onBack={() => setScreen("home")} />
            <p className="muted">Everything yolo read, planned, drafted or changed, newest first.</p>
            <ol className="card log">
              {s.activity.map((e) => (
                <li key={e.id} className={`ev ${e.kind} ${e.ok === false ? "bad" : ""}`}>
                  <span className="ev-dot" />
                  <div>
                    <p>{e.message}</p>
                    <span className="time">{new Date(e.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{e.tool ? ` · ${e.tool}` : ""}</span>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {s && screen === "me" && (
          <section>
            <Back title="Me" onBack={() => setScreen("home")} />
            <div className="card me">
              <span className="avatar xl">{initial(s.user.name)}</span>
              <h3>{s.user.name === "there" ? "You" : s.user.name}</h3>
              <p className="muted small">{s.ai ? `Planning with ${s.ai === "claude" ? "Claude" : "Gemini"}` : "Practice mode: built-in plans"} · {s.google.email ? "Your Gmail and Calendar" : "Practice inbox and calendar"}</p>
            </div>
            <div className="card">
              <h3 className="card-title">Google</h3>
              {s.google.email ? (
                <>
                  <p className="muted small">Connected as <b>{s.google.email}</b>. yolo reads your inbox and calendar, and only sends or changes things after you approve.</p>
                  {s.agendaError && <p className="note">Couldn&apos;t reach your calendar just now. If this keeps happening, reconnect Google.</p>}
                  <button className="btn ghost wide" disabled={busy} onClick={() => act(() => api("/api/google/disconnect", {}), "Google disconnected")}>Disconnect Google</button>
                </>
              ) : s.google.available ? (
                <>
                  <p className="muted small">Connect Gmail and Google Calendar so yolo works on your real inbox and schedule. Nothing is sent or changed without your OK.</p>
                  <a className="btn go wide" href="/api/google/connect">Connect Google</a>
                </>
              ) : (
                <p className="muted small">Using a practice inbox and calendar. To use real Gmail and Calendar, add Google keys on the server (see .env.example).</p>
              )}
            </div>
            <div className="card">
              <h3 className="card-title">What yolo remembers</h3>
              <ul className="prefs">{s.user.prefs.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
            <RewardsCard r={s.rewards} />
            <FeedbackCard busy={busy} onSend={(rating, text) => act(() => api("/api/feedback", { rating, text }), "Thanks! Feedback sent 💜")} />
            <div className="card">
              <h3 className="card-title">Your data</h3>
              <p className="muted small">Download everything yolo keeps about you, or erase it for good.</p>
              <a className="btn ghost wide" href="/api/me" download>Download my data</a>
              <button
                className="btn danger wide"
                disabled={busy}
                onClick={() => {
                  if (!confirm("Delete your yolo account? This erases your workflows, tasks and history, and disconnects Google. It can't be undone.")) return;
                  act(async () => {
                    await api("/api/me", {}, "DELETE");
                    localStorage.removeItem("yolo:onboarded");
                    setState(null);
                    setOnboarded(false);
                  }, "Your account was deleted");
                }}
              >
                Delete my account
              </button>
            </div>
            <button
              className="btn ghost wide"
              onClick={() => {
                localStorage.removeItem("yolo:onboarded");
                setOnboarded(false);
              }}
            >
              Show welcome again
            </button>
          </section>
        )}
      </main>

      {toast && <div className="toast" role="status">{toast}</div>}

      {askOpen && (
        <div className="scrim" onClick={() => setAskOpen(false)}>
          <div className="ask-sheet" onClick={(e) => e.stopPropagation()}>
            <span className="grab" aria-hidden />
            <h2>What should I get moving?</h2>
            <AskBox busy={busy} onSend={(r) => send(r)} autoFocus />
          </div>
        </div>
      )}

      <nav className="bottom" aria-label="Main">
        <span className="side-logo"><Mark />yolo</span>
        <NavBtn on={screen === "home"} onClick={() => setScreen("home")} label="Home" d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z" />
        <NavBtn on={screen === "schedule"} onClick={() => setScreen("schedule")} label="Schedule" d="M4 6h16v14H4zM4 10h16M9 3v4M15 3v4" />
        <button className="ask-fab" aria-label="Ask yolo" onClick={() => setAskOpen(true)}>
          <Icon d="M12 5v14M5 12h14" />
          <span className="fab-text">Ask yolo <kbd>/</kbd></span>
        </button>
        <NavBtn on={screen === "approvals"} onClick={() => setScreen("approvals")} label="Approve" d="M5 13l4 4L19 7" dot={pending.length > 0} />
        <NavBtn on={screen === "tasks"} onClick={() => setScreen("tasks")} label="Tasks" d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
        <NavBtn on={screen === "activity"} onClick={() => setScreen("activity")} label="Activity" d="M12 8v5l3 2M12 21a9 9 0 110-18 9 9 0 010 18z" desktopOnly />
        <NavBtn on={screen === "me"} onClick={() => setScreen("me")} label="Me" d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0" desktopOnly />
      </nav>
    </div>
  );
}

function AskBox({ onSend, busy, autoFocus }: { onSend: (r: string) => void; busy: boolean; autoFocus?: boolean }) {
  const [v, setV] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim().length > 1 && !busy) {
          onSend(v.trim());
          setV("");
        }
      }}
    >
      <div className="prompts">
        {PROMPTS.map((p) => <button type="button" key={p} className="chip" onClick={() => setV(p)}>{p}</button>)}
      </div>
      <div className="composer">
        <input autoFocus={autoFocus} value={v} onChange={(e) => setV(e.target.value)} placeholder="Ask yolo to… (or tap the mic)" aria-label="Ask yolo" maxLength={2000} />
        <Mic onText={(t) => setV((p) => (p ? `${p} ${t}` : t))} />
        <button type="submit" className="icon-btn send" aria-label="Send" disabled={busy}><Icon d="M12 19V5M5 12l7-7 7 7" /></button>
      </div>
    </form>
  );
}

const STATUS_LABEL: Record<string, string> = { running: "running", blocked: "needs you", scheduled: "scheduled ⏰", paused: "paused", failed: "failed", completed: "done ✓", cancelled: "cancelled" };
const STEP_ICON: Record<string, string> = { pending: "○", waiting_approval: "•", scheduled: "⏰", done: "✓", failed: "!", skipped: "–" };
type StepOut = { fileId?: string; name?: string; link?: string };

function WorkflowCard({ wf, onAnswer, onOpenApprovals, onControl, busy }: { wf: Workflow; onAnswer: (a: string) => void; onOpenApprovals: () => void; onControl: (a: "retry" | "cancel") => void; busy: boolean }) {
  const [ans, setAns] = useState("");
  const waiting = wf.steps.some((x) => x.status === "waiting_approval");
  return (
    <article className="wf">
      <p className="bubble">{wf.request.split("\n")[0]}</p>
      <div className="card wf-card">
        <div className="wf-head">
          <h3>{wf.title}</h3>
          <span className={`state ${wf.status}`}>{STATUS_LABEL[wf.status]}</span>
        </div>
        {wf.summary && <p className="muted small">{wf.summary}</p>}
        {wf.question && wf.status === "blocked" && (
          <form
            className="question"
            onSubmit={(e) => {
              e.preventDefault();
              if (ans.trim()) onAnswer(ans.trim());
            }}
          >
            <p>{wf.question}</p>
            <div className="composer">
              <input value={ans} onChange={(e) => setAns(e.target.value)} placeholder="Your answer" aria-label="Answer yolo's question" />
              <button className="icon-btn send" aria-label="Send answer" disabled={busy}><Icon d="M12 19V5M5 12l7-7 7 7" /></button>
            </div>
          </form>
        )}
        <ol className="steps">
          {wf.steps.map((x) => (
            <li key={x.id} className={x.status}>
              <span className="step-ic" aria-hidden>{STEP_ICON[x.status]}</span>
              <span>
                {x.description}
                {x.error && <em className="err"> · {x.error}</em>}
                {x.status === "done" && (x.result as StepOut)?.fileId && (
                  <a className="file-chip" href={`/api/files/${(x.result as StepOut).fileId}`} download>⬇ {(x.result as StepOut).name}</a>
                )}
                {x.status === "done" && (x.result as StepOut)?.link && (
                  <a className="file-chip wa" href={(x.result as StepOut).link} target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>
                )}
              </span>
            </li>
          ))}
        </ol>
        {waiting && <button className="btn go wide" onClick={onOpenApprovals}>Review what needs your OK</button>}
        {(wf.status === "failed" || wf.status === "blocked" || wf.status === "scheduled") && (
          <div className="actions">
            <button className="btn ghost" disabled={busy} onClick={() => onControl("cancel")}>Cancel</button>
            {wf.status === "failed" && wf.steps.some((x) => x.status === "failed") && <button className="btn go" disabled={busy} onClick={() => onControl("retry")}>Retry</button>}
          </div>
        )}
      </div>
    </article>
  );
}

function ApprovalCard({ a, busy, onDecide }: { a: Approval; busy: boolean; onDecide: (a: Approval, ok: boolean, args?: Record<string, unknown>) => void }) {
  const editable = MAIL_TOOLS.includes(a.tool);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(a.preview.split("\n\n").slice(1).join("\n\n"));
  return (
    <article className="card approval">
      <span className="kind">{a.title}</span>
      <h3>{a.target}</h3>
      {editing ? (
        <textarea className="preview edit" value={body} onChange={(e) => setBody(e.target.value)} rows={8} aria-label="Edit message" />
      ) : (
        <p className="preview">{a.preview}</p>
      )}
      {a.consequence && <p className="muted small">⚠ {a.consequence}</p>}
      <p className="muted small">Why: {a.why}</p>
      <div className="actions">
        <button className="btn ghost" disabled={busy} onClick={() => onDecide(a, false)}>Skip</button>
        {editable && <button className="btn ghost" onClick={() => setEditing(!editing)}>{editing ? "Preview" : "Edit"}</button>}
        <button className="btn go" disabled={busy} onClick={() => onDecide(a, true, editing ? { body } : undefined)}>Approve</button>
      </div>
    </article>
  );
}

function Tasks({ tasks, onBack, onAdd, onToggle, onNudge }: { tasks: Task[]; onBack: () => void; onAdd: (t: string) => void; onToggle: (t: Task) => void; onNudge: (t: Task) => void }) {
  const [v, setV] = useState("");
  const sorted = [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || (a.due ?? "~").localeCompare(b.due ?? "~"));
  return (
    <section>
      <Back title="My tasks" onBack={onBack} />
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) {
            onAdd(v.trim());
            setV("");
          }
        }}
      >
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Add a task" aria-label="New task" maxLength={200} />
        <button className="icon-btn send" aria-label="Add task"><Icon d="M12 5v14M5 12h14" /></button>
      </form>
      {sorted.length === 0 && <div className="card empty">No tasks yet. yolo adds them when it plans your work.</div>}
      <ul className="task-list">
        {sorted.map((t) => (
          <li key={t.id} className={`card task-row ${t.done ? "done" : ""}`}>
            <button className="check" aria-label={t.done ? "Mark as not done" : "Mark as done"} onClick={() => onToggle(t)}>{t.done ? "✓" : ""}</button>
            <div>
              <p>{t.title}</p>
              <span className="time">{t.source === "followup" ? (t.notified ? "no reply yet" : "watching for a reply") : t.moneyId ? "money & deadlines" : t.source === "workflow" ? "from yolo" : "added by you"}{t.due ? ` · due ${new Date(t.due).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}</span>
            </div>
            {t.check && !t.done && t.notified && <button className="chip nudge" onClick={() => onNudge(t)}>Send a nudge</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Welcome({ onStart }: { onStart: () => void }) {
  return (
    <div className="welcome">
      <span className="logo light"><Mark />yolo</span>
      <div className="welcome-art"><Buddy /></div>
      <div className="welcome-panel">
        <div className="welcome-copy">
          <span className="tag">Your AI to-do doer</span>
          <h1>Don&apos;t manage everything. Delegate it.</h1>
          <p>Tell yolo what you need. It plans, drafts and follows through, and asks you first.</p>
        </div>
        <div className="welcome-foot">
          <button className="link" onClick={onStart}>Skip</button>
          <button className="start" onClick={onStart}>
            Let&apos;s go <span className="arrow"><Icon d="M5 12h14M13 6l6 6-6 6" /></span>
          </button>
        </div>
      </div>
    </div>
  );
}

function Schedule({ agenda, onBack }: { agenda: CalEvent[]; onBack?: () => void }) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const hours = agenda.filter((e) => sameDay(new Date(e.start), d)).reduce((h, e) => h + (Date.parse(e.end) - Date.parse(e.start)) / 36e5, 0);
    return { d, hours };
  });
  const firstBusy = days.find((x) => x.hours > 0)?.d ?? new Date();
  const list = agenda.filter((e) => sameDay(new Date(e.start), firstBusy));
  return (
    <section className="schedule">
      {onBack ? <Back title="Schedule" onBack={onBack} /> : <h2 className="section-title">Schedule</h2>}
      <div className="card week" role="img" aria-label="Hours booked each day this week">
        {days.map((x, i) => (
          <div key={i} className={`wday ${i === 0 ? "today" : ""}`}>
            <span className="load"><i style={{ height: `${Math.min(x.hours / 8, 1) * 100}%` }} /></span>
            <span className="dname">{x.d.toLocaleDateString("en-IN", { weekday: "short" })}</span>
            <b>{x.d.getDate()}</b>
          </div>
        ))}
      </div>
      <h3 className="section-title sm">{sameDay(firstBusy, new Date()) ? "Today" : firstBusy.toLocaleDateString("en-IN", { weekday: "long" })}</h3>
      {list.length === 0 && <div className="card empty">Nothing booked this week.</div>}
      {list.map((t, i) => (
        <article key={t.id} className={`task ${TONES[i % TONES.length]}`}>
          <div>
            <span className="time">{time(t.start)} – {time(t.end)}</span>
            <h4>{t.title}</h4>
          </div>
          <span className="faces">
            {(t.attendees ?? []).slice(0, 3).map((p, j) => <span key={p} className={`face f${j}`}>{p[0].toUpperCase()}</span>)}
          </span>
        </article>
      ))}
    </section>
  );
}

function BriefCard({ brief, waiting, onRefresh, onApprovals, onReply }: { brief: Brief; waiting: number; onRefresh: () => void; onApprovals: () => void; onReply: (m: Email, body: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [replies, setReplies] = useState<string[] | null>(null);
  const showReplies = (m: Email) => {
    if (open === m.id) return setOpen(null);
    setOpen(m.id);
    setReplies(null);
    api<{ replies: string[] }>("/api/replies", m).then((r) => setReplies(r.replies)).catch(() => setReplies([]));
  };
  return (
    <section className="card brief">
      <div className="today-head">
        <span className="eyebrow">Your brief</span>
        <button className="link small" onClick={onRefresh}>Refresh</button>
      </div>
      <p className="brief-head">{brief.headline}</p>
      <ul className="brief-list">
        {brief.meetings.slice(0, 3).map((m) => <li key={m.id}>📅 {time(m.start)} {m.title}</li>)}
        {brief.emails.slice(0, 3).map((m) => (
          <li key={m.id}>
            <div className="mail-line">
              <span>✉️ {m.from.replace(/<.*>/, "").trim()}: {m.subject}</span>
              <button className="chip tiny" aria-expanded={open === m.id} onClick={() => showReplies(m)}>Reply</button>
            </div>
            {open === m.id && (
              <div className="replies">
                {!replies && <span className="muted small">Thinking of replies…</span>}
                {replies?.map((r) => <button key={r} className="chip reply" onClick={() => onReply(m, r)}>{r}</button>)}
              </div>
            )}
          </li>
        ))}
        {brief.due.map((t) => <li key={t.id}>✅ Due: {t.title}</li>)}
        {brief.followUps > 0 && <li>⏳ {brief.followUps} email{brief.followUps > 1 ? "s" : ""} still waiting for a reply</li>}
      </ul>
      {waiting > 0 && <button className="waiting" onClick={onApprovals}><b>{waiting}</b> need your OK</button>}
    </section>
  );
}

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);

function Compose({ seed, busy, onBack, onSent, act }: { seed: ComposeSeed; busy: boolean; onBack: () => void; onSent: () => void; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [channel, setChannel] = useState<"email" | "whatsapp">(seed.channel ?? "email");
  const [to, setTo] = useState(seed.to ?? "");
  const [phone, setPhone] = useState("");
  const [prompt, setPrompt] = useState(seed.prompt ?? "");
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(seed.body ? { subject: seed.subject ?? "", body: seed.body } : null);
  const [followUp, setFollowUp] = useState(seed.followUp ?? false);
  const [later, setLater] = useState("");
  const email = channel === "email";
  const validTo = email ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim()) : phone === "" || /^\+?\d[\d\s-]{7,16}$/.test(phone.trim());
  const digits = phone.replace(/\D/g, "");
  const waLink = draft && `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(draft.body)}`;
  return (
    <section>
      <Back title="Write a message" onBack={onBack} />
      <p className="muted">Say what you want. yolo writes it, you check it, then one tap sends it.</p>
      <div className="seg-toggle" role="tablist" aria-label="Send by">
        <button role="tab" aria-selected={email} className={email ? "on" : ""} onClick={() => setChannel("email")}>✉️ Email</button>
        <button role="tab" aria-selected={!email} className={!email ? "on" : ""} onClick={() => setChannel("whatsapp")}>💬 WhatsApp</button>
      </div>
      <div className="card compose">
        {email ? (
          <label className="field">To<input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" autoComplete="email" /></label>
        ) : (
          <label className="field">Phone (optional)<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210 — or leave empty to pick a contact" /></label>
        )}
        <label className="field">
          What should it say?
          <div className="with-mic">
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={2000} placeholder="Ask Prof. Mehta for 2 more days on the report because I was unwell" />
            <Mic onText={(t) => setPrompt((p) => (p ? `${p} ${t}` : t))} />
          </div>
        </label>
        <button className="btn go wide" disabled={busy || !validTo || prompt.trim().length < 2} onClick={() => act(async () => setDraft(await api("/api/compose", { to: email ? to.trim() : "", prompt, channel })))}>
          {draft ? "✦ Rewrite" : "✦ Write it for me"}
        </button>
      </div>
      {draft && (
        <div className="card compose">
          {email && <label className="field">Subject<input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>}
          <label className="field">Message<textarea className="preview edit" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={10} /></label>
          {email ? (
            <>
              <label className="check-row"><input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} /> Remind me if they don&apos;t reply in 3 days</label>
              <label className="field">Send later (optional)<input type="datetime-local" value={later} min={localInput(new Date())} onChange={(e) => setLater(e.target.value)} /></label>
              <p className="muted small">⚠ This sends from your account to {to.trim() || "…"}{later ? ` on ${new Date(later).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}` : ""} and can&apos;t be unsent{later ? " after that" : ""}.</p>
              <button
                className="btn go wide"
                disabled={busy || !draft.body.trim() || !validTo}
                onClick={() =>
                  act(async () => {
                    const wf = await api<Workflow>("/api/compose/send", { to: to.trim(), ...draft, threadId: seed.threadId, followUpDays: followUp ? 3 : undefined, sendAt: later ? new Date(later).toISOString() : undefined });
                    if (wf.status !== "completed" && wf.status !== "scheduled") throw new Error(wf.steps[0]?.error ?? "Couldn't send. Check Activity.");
                    onSent();
                  }, later ? "Scheduled ⏰" : "Sent ✓")
                }
              >
                {later ? "Schedule" : "Send"}
              </button>
            </>
          ) : (
            <>
              <p className="muted small">WhatsApp opens with this message typed in{digits ? "" : " and lets you pick the contact"}. Tap Send there.</p>
              <a className="btn go wide" href={waLink ?? "#"} target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Voice input with the browser's speech recognition (Chrome, Edge, Safari). Hidden where unsupported. */
function Mic({ onText }: { onText: (t: string) => void }) {
  const [on, setOn] = useState(false);
  const [ok, setOk] = useState(false);
  useEffect(() => setOk("webkitSpeechRecognition" in window || "SpeechRecognition" in window), []);
  if (!ok) return null;
  const listen = () => {
    const W = window as unknown as Record<string, new () => { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void }>;
    const r = new (W.SpeechRecognition ?? W.webkitSpeechRecognition)();
    r.lang = "en-IN";
    r.interimResults = false;
    r.onresult = (e) => onText(Array.from(e.results).map((x) => x[0].transcript).join(" "));
    r.onend = r.onerror = () => setOn(false);
    setOn(true);
    r.start();
  };
  return (
    <button type="button" className={`icon-btn mic ${on ? "live" : ""}`} aria-label={on ? "Listening…" : "Speak instead of typing"} aria-pressed={on} onClick={listen} disabled={on}>
      <Icon d="M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3" />
    </button>
  );
}

const MONEY_ICON: Record<string, string> = { order: "📦", subscription: "🔁", bill: "🧾", deadline: "📌" };
const MONEY_VERB: Record<string, string> = { order: "Return by", subscription: "Renews", bill: "Due", deadline: "Due" };

function Money({ items, busy, onBack, onScan, onDone, onCancelEmail }: { items: MoneyItem[]; busy: boolean; onBack: () => void; onScan: () => void; onDone: (m: MoneyItem) => void; onCancelEmail: (m: MoneyItem) => void }) {
  const sorted = [...items].sort((a, b) => Number(a.done) - Number(b.done) || (a.date ?? "~").localeCompare(b.date ?? "~"));
  const daysLeft = (d?: string) => (d ? Math.ceil((Date.parse(d) - Date.now()) / 864e5) : null);
  return (
    <section>
      <Back title="Money & deadlines" onBack={onBack} />
      <p className="muted">Return windows, subscriptions and autopays, bills and deadlines from your email. yolo reminds you a day before.</p>
      <p className="note">Shops and UPI apps don&apos;t let other apps cancel or return for you. yolo opens the right page or drafts the email, and you finish it there.</p>
      <button className="btn go wide scan" disabled={busy} onClick={onScan}>{busy ? "Checking your email…" : "✦ Check my email"}</button>
      {sorted.length === 0 && <div className="card empty">Nothing tracked yet. Tap above and yolo will look through your email.</div>}
      <ul className="task-list">
        {sorted.map((m) => {
          const left = daysLeft(m.date);
          return (
            <li key={m.id} className={`card money-row ${m.done ? "done" : ""}`}>
              <div className="money-top">
                <span className="money-ic" aria-hidden>{MONEY_ICON[m.kind]}</span>
                <div>
                  <p><b>{m.merchant}</b>{m.amount ? ` · ${m.amount}` : ""}</p>
                  <span className="time">{m.title}</span>
                  {m.date && (
                    <p className={`small ${left !== null && left <= 2 && !m.done ? "urgent" : ""}`}>
                      {MONEY_VERB[m.kind]} {new Date(m.date).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                      {left !== null && !m.done ? (left < 0 ? " · passed" : left === 0 ? " · today" : ` · in ${left} day${left > 1 ? "s" : ""}`) : ""}
                    </p>
                  )}
                </div>
              </div>
              <div className="actions">
                {m.manageUrl && <a className="btn ghost" href={m.manageUrl} target="_blank" rel="noopener noreferrer">{m.kind === "order" ? "Return page" : m.kind === "subscription" ? "Cancel page" : "Open"}</a>}
                {(m.kind === "subscription" || m.kind === "order") && !m.done && <button className="btn ghost" onClick={() => onCancelEmail(m)}>Draft email</button>}
                <button className="btn go" onClick={() => onDone(m)}>{m.done ? "Undo" : "Handled"}</button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Focus({ busy, act, onBack }: { busy: boolean; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void>; onBack: () => void }) {
  const [minutes, setMinutes] = useState(25);
  const [block, setBlock] = useState(true);
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!endsAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [endsAt]);
  const left = endsAt ? Math.max(0, endsAt - now) : minutes * 6e4;
  useEffect(() => {
    if (endsAt && left === 0) {
      setEndsAt(null);
      act(() => api("/api/focus", { action: "done", minutes }), "Focus session done! +15 points ⭐");
    }
  }, [endsAt, left, minutes, act]);
  const mm = String(Math.floor(left / 6e4)).padStart(2, "0");
  const ss = String(Math.floor((left % 6e4) / 1000)).padStart(2, "0");
  return (
    <section>
      <Back title="Focus timer" onBack={onBack} />
      <div className="card focus">
        <p className="clock" role="timer" aria-live="off">{mm}:{ss}</p>
        {!endsAt ? (
          <>
            <div className="seg-toggle" role="radiogroup" aria-label="Length">
              {[25, 50, 90].map((m) => <button key={m} role="radio" aria-checked={minutes === m} className={minutes === m ? "on" : ""} onClick={() => setMinutes(m)}>{m} min</button>)}
            </div>
            <label className="check-row"><input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} /> Block this time on my calendar</label>
            <button className="btn go wide" disabled={busy} onClick={() => act(async () => { await api("/api/focus", { action: "start", minutes, block }); setNow(Date.now()); setEndsAt(Date.now() + minutes * 6e4); }, "Focus on. You've got this 💪")}>Start focusing</button>
          </>
        ) : (
          <button className="btn ghost wide" onClick={() => setEndsAt(null)}>Stop (no points)</button>
        )}
        <p className="muted small">Finish a session to earn +15 points. Keep it up daily for a streak 🔥</p>
      </div>
    </section>
  );
}

function RewardsCard({ r }: { r: Rewards }) {
  const lv = level(r.points);
  const next = lv * lv * 25;
  const prev = (lv - 1) * (lv - 1) * 25;
  return (
    <div className="card rewards">
      <h3 className="card-title">Your rewards</h3>
      <div className="reward-stats">
        <div><b>{r.points}</b><span>points</span></div>
        <div><b>Lv {lv}</b><span>level</span></div>
        <div><b>🔥 {r.streak}</b><span>day streak</span></div>
      </div>
      <div className="lvl-bar" role="progressbar" aria-valuemin={prev} aria-valuemax={next} aria-valuenow={r.points} aria-label="Progress to next level"><i style={{ width: `${Math.min(100, ((r.points - prev) / (next - prev)) * 100)}%` }} /></div>
      <p className="muted small">{next - r.points} points to level {lv + 1}. Finish workflows (+10), tasks (+5), emails (+5) and focus sessions (+15).</p>
      <ul className="badges">
        {BADGES.map((b) => {
          const got = r.badges.includes(b.id);
          return <li key={b.id} className={got ? "got" : ""} title={b.how}><span aria-hidden>{got ? b.emoji : "🔒"}</span><b>{b.name}</b><small>{b.how}</small></li>;
        })}
      </ul>
    </div>
  );
}

const APP_TONE: Record<string, string> = { applied: "lilac", assessment: "yellow", interview: "blue", offer: "mint", rejected: "pink" };

function Apps({ apps, busy, onBack, onScan }: { apps: Application[]; busy: boolean; onBack: () => void; onScan: () => void }) {
  const sorted = [...apps].sort((a, b) => Number(a.status === "rejected") - Number(b.status === "rejected") || b.lastEmailAt.localeCompare(a.lastEmailAt));
  return (
    <section>
      <Back title="Applications" onBack={onBack} />
      <p className="muted">Internships and jobs yolo found in your email.</p>
      <button className="btn go wide scan" disabled={busy} onClick={onScan}>{busy ? "Checking your email…" : "✦ Check my email for updates"}</button>
      {sorted.length === 0 && <div className="card empty">No applications yet. Tap above and yolo will look through your email.</div>}
      <ul className="task-list">
        {sorted.map((a) => (
          <li key={a.id} className="card app-row">
            <div>
              <p><b>{a.company}</b></p>
              <span className="time">{a.role} · last email {new Date(a.lastEmailAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
              {a.nextStep && <p className="small">Next: {a.nextStep}</p>}
            </div>
            <span className={`state app-status ${APP_TONE[a.status]}`}>{a.status}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function FeedbackCard({ busy, onSend }: { busy: boolean; onSend: (rating: number, text: string) => void }) {
  const [rating, setRating] = useState(0);
  const [text, setText] = useState("");
  return (
    <div className="card">
      <h3 className="card-title">How is yolo working for you?</h3>
      <div className="stars" role="radiogroup" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} className={n <= rating ? "on" : ""} onClick={() => setRating(n)}>★</button>
        ))}
      </div>
      <textarea className="preview edit" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} placeholder="What should yolo do better?" aria-label="Feedback" />
      <button
        className="btn go wide"
        disabled={busy || !rating}
        onClick={() => {
          onSend(rating, text);
          setRating(0);
          setText("");
        }}
      >
        Send feedback
      </button>
    </div>
  );
}

function InviteGate({ onJoined }: { onJoined: () => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  return (
    <div className="welcome">
      <span className="logo light"><Mark />yolo</span>
      <div className="welcome-art"><Buddy /></div>
      <div className="welcome-panel">
        <form
          className="welcome-copy"
          onSubmit={(e) => {
            e.preventDefault();
            api("/api/join", { code }).then(onJoined).catch((x) => setErr(x.message));
          }}
        >
          <span className="tag">Private beta</span>
          <h1>You&apos;re early 👀</h1>
          <p>yolo is invite-only for now. Enter your invite code to get started.</p>
          <div className="composer">
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Invite code" aria-label="Invite code" autoCapitalize="off" />
            <button className="icon-btn send" aria-label="Join" disabled={!code.trim()}><Icon d="M5 12h14M13 6l6 6-6 6" /></button>
          </div>
          {err && <p className="err" role="alert">{err}</p>}
        </form>
      </div>
    </div>
  );
}

function Tile({ tone, title, sub, art, onClick }: { tone: string; title: string; sub: string; art: React.ReactNode; onClick: () => void }) {
  return (
    <button className={`tile ${tone}`} onClick={onClick}>
      <span className="tile-title">{title}</span>
      <span className="tile-sub">{sub}</span>
      <span className="tile-art">{art}</span>
      <span className="go-arrow"><Icon d="M7 17L17 7M9 7h8v8" /></span>
    </button>
  );
}

function Back({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="back-row">
      <button className="round" aria-label="Back" onClick={onBack}><Icon d="M15 18l-6-6 6-6" /></button>
      <h2>{title}</h2>
    </div>
  );
}

function NavBtn({ on, onClick, label, d, dot, desktopOnly }: { on: boolean; onClick: () => void; label: string; d: string; dot?: boolean; desktopOnly?: boolean }) {
  return (
    <button className={`nav ${on ? "on" : ""} ${desktopOnly ? "desk" : ""}`} onClick={onClick} aria-current={on ? "page" : undefined}>
      <Icon d={d} />
      {label}
      {dot && <span className="dot-badge" />}
    </button>
  );
}

function Icon({ d, big }: { d: string; big?: boolean }) {
  return (
    <svg width={big ? 34 : 22} height={big ? 34 : 22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="5" transform="rotate(45 12 12)" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

// friendly blob that holds a checklist (own illustration)
function Buddy() {
  return (
    <svg className="buddy" viewBox="0 0 120 120" aria-hidden>
      <path d="M60 14c26 0 44 16 44 42s-14 50-44 50S16 86 16 58 34 14 60 14z" fill="#d9cdfb" stroke="#2b2118" strokeWidth="2.5" />
      <circle cx="46" cy="52" r="5" fill="#2b2118" />
      <circle cx="74" cy="52" r="5" fill="#2b2118" />
      <path d="M50 66q10 9 20 0" stroke="#2b2118" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      <rect x="70" y="70" width="34" height="40" rx="6" fill="#fff" stroke="#2b2118" strokeWidth="2.5" transform="rotate(10 87 90)" />
      <path d="M78 82l3 3 6-6M77 94l3 3 6-6" stroke="#7a68d8" strokeWidth="2.5" fill="none" strokeLinecap="round" transform="rotate(10 87 90)" />
      <path d="M18 24l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#ffc9a8" />
    </svg>
  );
}
