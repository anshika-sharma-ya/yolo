"use client";

import { useEffect, useState } from "react";

// shortcut: mock data until the agent backend exists (blueprint phase 1 uses mock tools)
type Approval = { id: number; kind: string; target: string; preview: string; why: string };
type Screen = "home" | "schedule" | "approvals" | "me";

const APPROVALS: Approval[] = [
  { id: 1, kind: "Send email", target: "Prof. Mehta", preview: "Hi Professor, thank you for the extension. I'll share the revised report by Friday 5 PM…", why: "Replying to your thread from this morning" },
  { id: 2, kind: "Move event", target: "Team sync → 7:00 PM", preview: "Clashes with your 6:30 PM dentist slot. Everyone is free at 7:00 PM.", why: "Found a calendar clash" },
  { id: 3, kind: "Submit application", target: "Design Intern · Kite Labs", preview: "Tailored resume v3 + cover note. Deadline is tomorrow, 11:59 PM.", why: "You asked me to apply this week" },
];

const DAILY = [
  { from: "10:00", to: "11:00 am", title: "DSA lab", tone: "blue", people: ["R", "K"] },
  { from: "14:30", to: "15:00 pm", title: "Call with Riya · hackathon", tone: "pink", people: ["R"] },
  { from: "18:30", to: "19:00 pm", title: "Dentist", tone: "yellow", people: [] },
  { from: "19:00", to: "19:45 pm", title: "Team sync (proposed)", tone: "lilac", people: ["A", "M", "S"] },
];

const DAYS = [
  { d: "Sat", n: 21 }, { d: "Sun", n: 22 }, { d: "Mon", n: 23 }, { d: "Tue", n: 24 },
  { d: "Wed", n: 25 }, { d: "Thu", n: 26 }, { d: "Fri", n: 27 },
];
// busy-ness per hour block (rows) per day (cols), 0–3
const HEAT = [
  [1, 0, 2, 1, 0, 1, 3],
  [0, 1, 3, 2, 1, 2, 3],
  [2, 0, 1, 3, 2, 1, 2],
  [1, 1, 2, 1, 3, 2, 3],
  [0, 0, 1, 2, 1, 1, 2],
];
const TODAY = 6;

const PROMPTS = ["Prep me for tomorrow", "Handle important emails", "Plan my week", "Track this job link"];

export default function Home() {
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [pending, setPending] = useState(APPROVALS);
  const [toast, setToast] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [ask, setAsk] = useState("");

  useEffect(() => setOnboarded(localStorage.getItem("yolo:onboarded") === "1"), []);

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

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 2600);
  };
  const decide = (a: Approval, ok: boolean) => {
    setPending((p) => p.filter((x) => x.id !== a.id));
    flash(ok ? `Approved: ${a.kind.toLowerCase()}. I'll confirm once it's done.` : `Skipped: ${a.kind.toLowerCase()}`);
  };

  if (onboarded === null) return <div className="splash" />;
  if (!onboarded)
    return (
      <Welcome
        onStart={() => {
          localStorage.setItem("yolo:onboarded", "1");
          setOnboarded(true);
        }}
      />
    );

  const cleared = APPROVALS.length - pending.length;
  const ring = { done: 60, approved: Math.round((cleared / APPROVALS.length) * 100), follow: 15 };

  return (
    <div className="app">
      <header className="top">
        <span className="logo"><Mark />yolo</span>
        <button className="round" aria-label="Notifications"><Icon d="M6 8a6 6 0 1112 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 004 0" /></button>
        <button className="round" aria-label="Schedule" onClick={() => setScreen("schedule")}><Icon d="M4 6h16v14H4zM4 10h16M9 3v4M15 3v4" /></button>
        <button className="avatar" aria-label="Your profile" onClick={() => setScreen("me")}>A</button>
      </header>

      <main className={`screen ${screen}`}>
        {screen === "home" && (
          <div className="home-grid">
            <div className="home-main">
              <p className="hello">Good evening, Ansy 👋</p>
              <section className="card ring-card">
                <Ring {...ring} />
                <ul className="legend">
                  <li><i className="o" />Tasks done<b>{ring.done}%</b></li>
                  <li><i className="b" />Approvals cleared<b>{ring.approved}%</b></li>
                  <li><i className="p" />Follow-ups due<b>{ring.follow}%</b></li>
                </ul>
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
                <Tile tone="yellow" title="Running" sub="2 workflows" onClick={() => flash("Running workflows: coming soon")} art={<Icon d="M13 2L3 14h9l-1 8 10-12h-9z" big />} />
                <Tile tone="mint" title="Inbox" sub="4 drafts ready" onClick={() => flash("Inbox: coming soon")} art={<Icon d="M3 6h18v12H3zM3 7l9 6 9-6" big />} />
                <Tile tone="lilac" title="Follow-ups" sub="HR · 3 days" onClick={() => flash("Follow-ups: coming soon")} art={<Icon d="M12 8v5l3 2M12 21a9 9 0 110-18 9 9 0 010 18z" big />} />
              </div>
            </div>
            {/* on laptops the schedule sits beside the dashboard */}
            <aside className="home-side"><Schedule /></aside>
          </div>
        )}

        {screen === "schedule" && <Schedule onBack={() => setScreen("home")} />}

        {screen === "approvals" && (
          <section>
            <Back title="Your OK" onBack={() => setScreen("home")} />
            <p className="muted">Nothing is sent until you approve it.</p>
            {pending.length === 0 && <div className="card empty">All clear. Nothing waiting on you 🎉</div>}
            {pending.map((a) => (
              <article key={a.id} className="card approval">
                <span className="kind">{a.kind}</span>
                <h3>{a.target}</h3>
                <p className="preview">{a.preview}</p>
                <p className="muted small">Why: {a.why}</p>
                <div className="actions">
                  <button className="btn ghost" onClick={() => decide(a, false)}>Skip</button>
                  <button className="btn ghost">Edit</button>
                  <button className="btn go" onClick={() => decide(a, true)}>Approve</button>
                </div>
              </article>
            ))}
          </section>
        )}

        {screen === "me" && (
          <section>
            <Back title="Me" onBack={() => setScreen("home")} />
            <div className="card me">
              <span className="avatar xl">A</span>
              <h3>Ansy</h3>
              <p className="muted">Connections, memory and permissions will live here.</p>
              <button
                className="btn ghost"
                onClick={() => {
                  localStorage.removeItem("yolo:onboarded");
                  setOnboarded(false);
                }}
              >
                Show welcome again
              </button>
            </div>
          </section>
        )}
      </main>

      {toast && <div className="toast" role="status">{toast}</div>}

      {askOpen && (
        <div className="scrim" onClick={() => setAskOpen(false)}>
          <form
            className="ask-sheet"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              setAskOpen(false);
              if (ask) flash("Got it. Planning steps, I'll show you before acting.");
              setAsk("");
            }}
          >
            <span className="grab" aria-hidden />
            <h2>What should I get moving?</h2>
            <div className="prompts">
              {PROMPTS.map((p) => (
                <button type="button" key={p} className="chip" onClick={() => setAsk(p)}>{p}</button>
              ))}
            </div>
            <div className="composer">
              <input autoFocus value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask yolo to…" aria-label="Ask yolo" />
              <button type="button" className="icon-btn" aria-label="Speak instead"><Icon d="M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3" /></button>
              <button type="submit" className="icon-btn send" aria-label="Send"><Icon d="M12 19V5M5 12l7-7 7 7" /></button>
            </div>
          </form>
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
        <NavBtn on={screen === "me"} onClick={() => setScreen("me")} label="Me" d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0" />
      </nav>
    </div>
  );
}

function Welcome({ onStart }: { onStart: () => void }) {
  return (
    <div className="welcome">
      <span className="logo light"><Mark />yolo</span>
      <div className="welcome-art"><Runner /></div>
      <div className="welcome-copy">
        <span className="tag">Your AI to-do doer</span>
        <h1>Don&apos;t manage everything. Delegate it.</h1>
        <p>Tell yolo what you need. It plans, drafts and follows through, and asks you first.</p>
      </div>
      <div className="welcome-foot">
        <button className="link" onClick={onStart}>Skip</button>
        <button className="start" onClick={onStart}>
          Get started <span className="arrow"><Icon d="M7 17L17 7M9 7h8v8" /></span>
        </button>
      </div>
    </div>
  );
}

function Schedule({ onBack }: { onBack?: () => void }) {
  return (
    <section className="schedule">
      {onBack ? <Back title="Schedule" onBack={onBack} /> : <h2 className="section-title">Schedule</h2>}
      <div className="card heat">
        <div className="heat-grid" role="img" aria-label="How busy each day this week is">
          {HEAT.flatMap((row, r) =>
            row.map((v, c) => <span key={`${r}-${c}`} className={`dot l${v} ${c === TODAY ? "today" : ""}`} />),
          )}
          {DAYS.map((x, i) => (
            <span key={x.d} className={`day ${i === TODAY ? "today" : ""}`}>
              {x.d}<b>{x.n}</b>
            </span>
          ))}
        </div>
      </div>
      <h3 className="section-title sm">Daily tasks</h3>
      {DAILY.map((t) => (
        <article key={t.from} className={`task ${t.tone}`}>
          <div>
            <span className="time">{t.from} – {t.to}</span>
            <h4>{t.title}</h4>
          </div>
          <span className="faces">
            {t.people.map((p, i) => <span key={i} className={`face f${i}`}>{p}</span>)}
          </span>
        </article>
      ))}
    </section>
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

function NavBtn({ on, onClick, label, d, dot }: { on: boolean; onClick: () => void; label: string; d: string; dot?: boolean }) {
  return (
    <button className={`nav ${on ? "on" : ""}`} onClick={onClick} aria-current={on ? "page" : undefined}>
      <Icon d={d} />
      {label}
      {dot && <span className="dot-badge" />}
    </button>
  );
}

function Ring({ done, approved, follow }: { done: number; approved: number; follow: number }) {
  const arc = (r: number, pct: number) => ({ r, strokeDasharray: `${(2 * Math.PI * r * pct) / 100} 999`, opacity: pct ? 1 : 0 });
  return (
    <svg className="ring" viewBox="0 0 120 120" role="img" aria-label={`Tasks done ${done}%, approvals cleared ${approved}%`}>
      <circle cx="60" cy="60" r="50" className="track" />
      <circle cx="60" cy="60" className="arc o" {...arc(50, done)} />
      <circle cx="60" cy="60" r="34" className="track" />
      <circle cx="60" cy="60" className="arc b" {...arc(34, approved)} />
      <circle cx="60" cy="60" r="20" className="track" />
      <circle cx="60" cy="60" className="arc p" {...arc(20, follow)} />
    </svg>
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
      <path d="M60 14c26 0 44 16 44 42s-14 50-44 50S16 86 16 58 34 14 60 14z" fill="#ffb8d2" stroke="#2b2118" strokeWidth="2.5" />
      <circle cx="46" cy="52" r="5" fill="#2b2118" />
      <circle cx="74" cy="52" r="5" fill="#2b2118" />
      <path d="M50 66q10 9 20 0" stroke="#2b2118" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      <rect x="70" y="70" width="34" height="40" rx="6" fill="#fff" stroke="#2b2118" strokeWidth="2.5" transform="rotate(10 87 90)" />
      <path d="M78 82l3 3 6-6M77 94l3 3 6-6" stroke="#ff8a00" strokeWidth="2.5" fill="none" strokeLinecap="round" transform="rotate(10 87 90)" />
      <path d="M18 24l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#ff8a00" />
    </svg>
  );
}

// person dashing forward with a paper plane (own illustration)
function Runner() {
  return (
    <svg viewBox="0 0 260 200" aria-hidden>
      <ellipse cx="130" cy="150" rx="110" ry="40" fill="#ffb347" />
      <path d="M20 120c20-10 40-10 60 0" stroke="#fff" strokeWidth="4" strokeLinecap="round" fill="none" opacity=".6" />
      <path d="M10 140c25-8 45-8 70 0" stroke="#fff" strokeWidth="4" strokeLinecap="round" fill="none" opacity=".4" />
      <circle cx="140" cy="44" r="16" fill="#ffd9b8" stroke="#2b2118" strokeWidth="3" />
      <path d="M126 38c4-14 26-14 30 0-8-4-22-4-30 0z" fill="#2b2118" />
      <path d="M134 62l-20 44 34 6 10-48z" fill="#5b8def" stroke="#2b2118" strokeWidth="3" strokeLinejoin="round" />
      <path d="M138 70l-34 10M152 68l30-18" stroke="#2b2118" strokeWidth="6" strokeLinecap="round" />
      <path d="M120 108l-30 30M146 112l24 34" stroke="#2b2118" strokeWidth="7" strokeLinecap="round" />
      <path d="M84 140h14M166 150h16" stroke="#2b2118" strokeWidth="7" strokeLinecap="round" />
      <path d="M186 40l46-18-20 44-8-16z" fill="#fff" stroke="#2b2118" strokeWidth="3" strokeLinejoin="round" />
      <path d="M204 50l28-28" stroke="#2b2118" strokeWidth="3" />
      <path d="M60 50l4 9 9 4-9 4-4 9-4-9-9-4 9-4z" fill="#fff" />
    </svg>
  );
}
