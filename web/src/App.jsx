import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCall } from "./call.js";
import { Icon } from "./icons.jsx";

const API = import.meta.env.VITE_API_URL || "";
const TOKEN = { current: null };
const get = (path) => fetch(API + path, { headers: TOKEN.current ? { Authorization: `Bearer ${TOKEN.current}` } : {} })
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
const store = { // localStorage can throw (private mode): never let it break the page
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};


const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SPEC_ICON = {
  "General Physician": "steth", Cardiologist: "heart", Dermatologist: "sparkle", Orthopedic: "bone",
  Pediatrician: "baby", Gynecologist: "venus", "ENT Specialist": "ear", Ophthalmologist: "eye", Dentist: "tooth",
  Psychiatrist: "smile", Neurologist: "brain", Gastroenterologist: "stomach", Endocrinologist: "droplet",
  Pulmonologist: "lungs", Urologist: "droplet",
};

const slug = (name) => name.toLowerCase().replace(/^dr\.?\s*/, "").replace(/\W+/g, "-");
const initials = (name) => name.replace(/^Dr\.?\s*/, "").split(" ").map((w) => w[0]).join("").slice(0, 2);
const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replaceAll("/", ".");
const masked = (p) => (p ? `${p.slice(0, 2)}••• ••${p.slice(-3)}` : "—");
const plusHour = (iso) => time(new Date(new Date(iso).getTime() + 3600e3));
// Gender is set explicitly: a seeded random avatar gave women beards and short hair.
const WOMEN = new Set(["Ananya", "Priya", "Sara", "Kavita", "Neha", "Meera", "Ritu", "Sunita"]);
const LOOK = {
  f: "top=bob,bun,curvy,longButNotTooLong,miaWallace,straight01,straight02,straightAndStrand&facialHairProbability=0",
  m: "top=shortFlat,shortRound,shortWaved,theCaesar,theCaesarAndSidePart,sides,shortCurly&facialHairProbability=45",
};
const avatar = (name) => {
  const look = WOMEN.has(name.replace(/^Dr\.?\s*/, "").split(" ")[0]) ? LOOK.f : LOOK.m;
  return `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(name)}&${look}` +
    "&skinColor=d08b5b,ae5d29,edb98a&mouth=smile&eyes=default,happy&eyebrows=default,defaultNatural" +
    "&clothing=blazerAndShirt,collarAndSweater,shirtCrewNeck&accessoriesProbability=15&backgroundColor=e6e8ee,def6fa,dcf8ef,fdeadb";
};

// Own photo in /doctors if present, else an illustrated avatar, else initials.
function Photo({ name, big }) {
  const [step, setStep] = useState(0);
  const cls = big ? "photo big" : "photo";
  if (step === 2) return <div className={`${cls} fallback`}>{initials(name)}</div>;
  return <img className={cls} src={step === 0 ? `/doctors/${slug(name)}.jpg` : `/doctors/${slug(name)}.svg`} alt={name} onError={() => setStep(step + 1)} />;
}

// Number that counts to its new value, so live updates are visible.
function Count({ n }) {
  const [shown, setShown] = useState(n);
  const from = useRef(n);
  useEffect(() => {
    if (typeof n !== "number") return setShown(n);
    const start = performance.now(), a = typeof from.current === "number" ? from.current : 0;
    let raf;
    const tick = (t) => {
      const k = Math.min(1, (t - start) / 600);
      setShown(Math.round(a + (n - a) * k));
      if (k < 1) raf = requestAnimationFrame(tick); else from.current = n;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return typeof shown === "number" ? shown.toLocaleString("en-IN") : shown;
}

// Staff accounts live in the bot's SQLite DB. Token in localStorage, sent as a Bearer header.
async function post(path, body) {
  const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || "Something went wrong. Try again.");
  return data;
}

function Auth({ onIn }) {
  const [mode, setMode] = useState("in"); // in | up | forgot | reset
  const [f, setF] = useState({ name: "", email: "", password: "", role: "staff", admin_code: "", code: "" });
  const [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const go = (m) => { setMode(m); setErr(""); setMsg(""); };
  const submit = async (e) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      if (mode === "in") onIn(await post("/api/auth/login", f));
      if (mode === "up") onIn(await post("/api/auth/signup", f));
      if (mode === "forgot") {
        const r = await post("/api/auth/forgot", { email: f.email });
        setMode("reset");
        setMsg(r.demo_code ? `Demo mode has no email service, so here is your code: ${r.demo_code}` : "If that email has an account, a code is on its way.");
      }
      if (mode === "reset") { await post("/api/auth/reset", f); go("in"); setMsg("Password changed. Sign in with the new one."); }
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const title = { in: "Sign in", up: "Create account", forgot: "Reset password", reset: "Set a new password" }[mode];
  return (
    <div className="stage login-stage">
      <div className="login card">
        <div className="login-side">
          <Logo />
          <h1>City Care Clinic</h1>
          <p>Patients phone the AI receptionist to book, move or cancel an appointment. Every booking shows up here while the call is still going.</p>
          <div className="wave idle">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ height: `${20 + 60 * Math.abs(Math.sin(i * 0.7))}%`, animationDelay: `${i * 60}ms` }} />)}</div>
        </div>
        <form className="login-form" onSubmit={submit}>
          <h2>{title}</h2>
          {mode === "up" && <label>Full name<input value={f.name} onChange={set("name")} autoComplete="name" required /></label>}
          <label>Email<input type="email" value={f.email} onChange={set("email")} autoComplete="username" required /></label>
          {mode === "reset" && <label>6-digit code<input value={f.code} onChange={set("code")} inputMode="numeric" maxLength={6} required /></label>}
          {mode !== "forgot" && (
            <label>{mode === "reset" ? "New password" : "Password"}
              <input type="password" value={f.password} onChange={set("password")} minLength={mode === "in" ? undefined : 8}
                autoComplete={mode === "in" ? "current-password" : "new-password"} required />
            </label>
          )}
          {mode === "up" && (
            <div className="roles" role="radiogroup" aria-label="Role">
              {[["staff", "Front desk", "Appointments, calls, callbacks"], ["admin", "Admin", "Also call log and voice analytics"]].map(([v, t, d]) => (
                <button type="button" key={v} role="radio" aria-checked={f.role === v} className={f.role === v ? "role on" : "role"} onClick={() => setF({ ...f, role: v })}>
                  <b>{t}</b><small>{d}</small>
                </button>
              ))}
            </div>
          )}
          {mode === "up" && f.role === "admin" && <label>Admin code<input value={f.admin_code} onChange={set("admin_code")} required /></label>}
          {msg && <p className="ok-msg" role="status">{msg}</p>}
          {err && <p className="err" role="alert">{err}</p>}
          <button className="primary" type="submit" disabled={busy}>{busy ? "Please wait..." : title} <Icon name="arrow" /></button>
          {mode === "in" && (
            <div className="demo-box">
              <small>Reviewer login, click to fill. Front desk staff: create an account.</small>
              {[["Admin", "admin@citycare.in", "admin1234"]].map(([r, e, pw]) => (
                <button type="button" key={r} onClick={() => setF({ ...f, email: e, password: pw })}>
                  <b>{r}</b><span>{e} · {pw}</span>
                </button>
              ))}
            </div>
          )}
          <div className="auth-links">
            {mode === "in" && <><button type="button" onClick={() => go("up")}>Create an account</button><button type="button" onClick={() => go("forgot")}>Forgot password?</button></>}
            {mode !== "in" && <button type="button" onClick={() => go("in")}>Back to sign in</button>}
          </div>
        </form>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <svg className="clinic-logo" viewBox="0 0 40 40" aria-label="City Care Clinic">
      <rect width="40" height="40" rx="11" fill="#33363d" />
      <path d="M16 9h8v7h7v8h-7v7h-8v-7H9v-8h7z" fill="#fff" />
      <path d="M11 20h5l2-4 4 8 2-4h5" fill="none" stroke="#27bc93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function App() {
  const [session, setSession] = useState(() => { try { return JSON.parse(store.get("cc_session")); } catch { return null; } });
  const [dark, setDark] = useState(() => store.get("cc_theme") === "dark");
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; store.set("cc_theme", dark ? "dark" : null); }, [dark]);
  TOKEN.current = session?.token;
  // A stale token (server restarted, password reset) sends you back to sign in.
  useEffect(() => { if (session) get("/api/auth/me").catch(() => out()); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const out = () => {
    if (TOKEN.current) fetch(API + "/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${TOKEN.current}` } }).catch(() => {});
    store.set("cc_session", null); setSession(null);
  };
  if (!session) return <Auth onIn={(s) => { store.set("cc_session", JSON.stringify(s)); setSession(s); }} />;
  return <Dashboard user={session.user} dark={dark} setDark={setDark} onOut={out} />;
}

function Dashboard({ user, dark, setDark, onOut }) {
  const admin = user.role === "admin";
  const [doctors, setDoctors] = useState([]);
  const [appts, setAppts] = useState([]);
  const [calls, setCalls] = useState([]);
  const [callbacks, setCallbacks] = useState([]);
  const [users, setUsers] = useState([]);
  const [view, setView] = useState("dashboard");
  const [featured, setFeatured] = useState(0);
  const [flash, setFlash] = useState(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(null); // YYYY-MM-DD from the calendar
  const [bellOpen, setBellOpen] = useState(false);
  const [seen, setSeen] = useState(() => store.get("cc_seen") || "");
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });

  const refresh = useCallback(() => Promise.all([
    get("/api/doctors").then(setDoctors),
    get("/api/appointments").then(setAppts),
    admin ? get("/api/calls").then(setCalls) : Promise.resolve(),
    admin ? get("/api/users").then(setUsers) : Promise.resolve(),
    get("/api/callbacks").then(setCallbacks),
  ]).catch(() => {}), []);

  useEffect(() => { refresh(); const t = setInterval(refresh, 5000); return () => clearInterval(t); }, [refresh]);

  // The bot tells us the moment a tool writes to the DB: refetch, spotlight the doctor, flash the row.
  const call = useCall((msg) => {
    refresh().then(() => {
      if (!msg?.appointment) return;
      setFlash(msg.appointment.id);
      setTimeout(() => setFlash(null), 2600);
      setFeatured((i) => { const j = doctors.findIndex((d) => d.name === msg.appointment.doctor); return j >= 0 ? j : i; });
    });
  });

  const q = query.trim().toLowerCase();
  const hit = (s) => !q || s.toLowerCase().includes(q);
  const booked = appts.filter((a) => a.status === "booked");
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const upcoming = booked.filter((a) => new Date(a.start) >= now).sort((a, b) => a.start.localeCompare(b.start));
  const rows = appts.filter((a) => (!picked || a.start.startsWith(picked)) && hit(`${a.patient_name} ${a.phone} ${a.doctor} ${a.speciality}`));
  const docMatches = doctors.map((d, i) => [d, i]).filter(([d]) => hit(`${d.name} ${d.speciality}`));
  // Typing a doctor or speciality spotlights the first match.
  const doc = (q && docMatches[0]?.[0]) || doctors[featured];
  const openSlots = doctors.reduce((n, d) => n + d.slots.length, 0);
  const freeToday = doctors.reduce((n, d) => n + d.slots.filter((s) => s.start.startsWith(today) && new Date(s.start) > now).length, 0);
  const todays = booked.filter((a) => a.start.startsWith(today)).length;

  const events = [
    ...appts.map((a) => ({ at: a.created_at, icon: a.status === "booked" ? "check" : "x", text: `${a.patient_name || masked(a.phone)} · ${a.status} with ${a.doctor}` })),
    ...callbacks.map((c) => ({ at: c.created_at, icon: "phone", text: `Callback requested: ${c.reason}` })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  const unread = events.filter((e) => e.at > seen).length;
  const openBell = () => { setBellOpen(!bellOpen); if (events[0]) { setSeen(events[0].at); store.set("cc_seen", events[0].at); } };

  const live = call.status !== "idle";

  return (
    <div className="stage">
      <div className="frame">
        <nav className="rail">
          <div className="logo"><Icon name="plus" /></div>
          <div className="rail-links">
            {[["grid", "dashboard", "Dashboard"], ["calendar", "doctors", "Doctors"], admin && ["chart", "voice", "Voice analytics"], ["inbox", "callbacks", "Callbacks"], admin && ["folder", "calls", "Call log"], admin && ["user", "users", "Users"]].filter(Boolean).map(([icon, v, label]) => (
              <button key={v} className={view === v ? "rail-btn active" : "rail-btn"} onClick={() => setView(v)} aria-label={label} title={label}>
                <Icon name={icon} />
              </button>
            ))}
          </div>
          <button className="rail-btn" onClick={onOut} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
        </nav>

        <main className="main">
          <header className="top">
            <label className="search">
              <Icon name="search" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search patient, phone, doctor or speciality..." aria-label="Search" />
              {query && <button className="icon-plain" onClick={() => setQuery("")} aria-label="Clear search"><Icon name="x" /></button>}
              <button className="icon-plain" onClick={call.start} aria-label="Start voice call" title="Start voice call"><Icon name="mic" /></button>
            </label>
            <div className="me">
              <div className="bell-wrap">
                <button className="dot-btn" onClick={openBell} aria-label={`Notifications${unread ? `, ${unread} new` : ""}`} aria-expanded={bellOpen}>
                  <Icon name="bell" />{unread > 0 && <i>{unread}</i>}
                </button>
                {bellOpen && (
                  <div className="dropdown card">
                    <h2>Activity</h2>
                    {events.length ? events.map((e, i) => (
                      <p key={i}><span className="slot-icon"><Icon name={e.icon} /></span><span>{e.text}<small>{e.at.replace("T", " ").slice(0, 16)}</small></span></p>
                    )) : <p className="empty">Nothing yet.</p>}
                  </div>
                )}
              </div>
              <button className="dot-btn" onClick={() => setDark(!dark)} aria-label={dark ? "Light mode" : "Dark mode"} title={dark ? "Light mode" : "Dark mode"}>
                <Icon name={dark ? "sun" : "moon"} />
              </button>
              <Logo />
              <div className="who"><b>{user.name}</b><small>{admin ? "Admin" : "Front desk"} · City Care Clinic</small></div>
            </div>
          </header>

          <div className="grid">
            <section className="left">
              {view === "dashboard" && (
                <>
                  {live ? <LiveCall call={call} /> : doc && (
                    <article className="card hero fade" key={doc.id}>
                      <Photo name={doc.name} big />
                      <div className="hero-body">
                        <div className="hero-head">
                          <div>
                            <h1>{doc.name}</h1>
                            <p className="muted">Specialist {doc.speciality}</p>
                          </div>
                          <button className="round" onClick={() => { setQuery(""); setFeatured((doctors.indexOf(doc) + 1) % doctors.length); }} aria-label="Next doctor" title="Next doctor"><Icon name="chevron" /></button>
                        </div>
                        <div className="tags">
                          <span className="tag cyan">{doc.slots.filter((s) => s.start.startsWith(today)).length} free today</span>
                          <span className="tag mint">{doc.slots.length} free this week</span>
                          <span className="tag peach">Mon to Sat, 10 to 6</span>
                        </div>
                        <p className="bio">
                          {doc.slots[0]
                            ? `Next free slot: ${new Date(doc.slots[0].start).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} at ${time(doc.slots[0].start)}.`
                            : "Fully booked for the next seven days."}{" "}
                          {booked.filter((a) => a.doctor === doc.name).length} patients booked with {doc.name.split(" ").slice(-1)} so far.
                          Callers can ask for {doc.name.split(" ").slice(-1)} by name or say they need a {doc.speciality.toLowerCase()}.
                        </p>
                        <div className="hero-actions">
                          <button className="pill dark" onClick={call.start}><Icon name="phone" /> Call to book</button>
                          <button className="pill" onClick={() => setView("doctors")}>All doctors <Icon name="arrow" /></button>
                        </div>
                      </div>
                    </article>
                  )}

                  <div className="stats">
                    {[["user", "Booked", booked.length, `${todays} today`], ["staff", "Doctors", doctors.length, "15 specialities"],
                      ["bed", "Free today", freeToday, `${openSlots} this week`],
                      admin ? ["steth", "Calls", calls.length, "handled by AI"] : ["inbox", "Callbacks", callbacks.length, "staff to call back"]].map(([i, l, n, sub]) => (
                      <div className="card stat" key={l}><span className="stat-icon"><Icon name={i} /></span><div><small>{l}</small><b><Count n={n} /></b><small className="sub">{sub}</small></div></div>
                    ))}
                  </div>

                  <article className="card table-card">
                    <div className="table-head">
                      <h2>Latest Appointments</h2>
                      <div className="chips">
                        {q && <button className="chip" onClick={() => setQuery("")}>“{query}” · {rows.length} ✕</button>}
                        {picked && <button className="chip" onClick={() => setPicked(null)}>{day(picked)} ✕</button>}
                      </div>
                    </div>
                    <div className="table-scroll">
                      <table>
                        <thead><tr><th>No</th><th>Date</th><th>Patient</th><th>Time</th><th>Doctor</th><th className="hide-sm">Speciality</th><th>Status</th></tr></thead>
                        <tbody>
                          {rows.slice(0, 10).map((a, i) => (
                            <tr key={a.id} className={flash === a.id ? "flash" : ""}>
                              <td className="muted">{String(i + 1).padStart(2, "0")}</td>
                              <td className="muted">{day(a.start)}</td>
                              <td><b>{a.patient_name || masked(a.phone)}</b></td>
                              <td className="muted">{time(a.start)}</td>
                              <td className="muted">{a.doctor}</td>
                              <td className="muted hide-sm">{a.speciality}</td>
                              <td><span className={`status ${a.status}`}>{a.status}</span></td>
                            </tr>
                          ))}
                          {!rows.length && <tr><td colSpan="7" className="empty">{q || picked ? "No appointments match." : "No appointments yet. Press the mic and book one by voice."}</td></tr>}
                        </tbody>
                      </table>
                    </div>
                  </article>
                </>
              )}
              {view === "doctors" && <Doctors list={docMatches} onPick={(i) => { setQuery(""); setFeatured(i); setView("dashboard"); }} />}
              {admin && view === "voice" && <Analytics call={call} calls={calls} appts={booked} />}
              {admin && view === "calls" && <CallLog calls={calls.filter((c) => hit(`${c.phone} ${c.outcome} ${c.summary}`))} />}
              {admin && view === "users" && <Users users={users.filter((u) => hit(`${u.name} ${u.email} ${u.role}`))} />}
              {view === "callbacks" && <Callbacks callbacks={callbacks.filter((c) => hit(`${c.phone} ${c.reason}`))} />}
            </section>

            <aside className="right">
              <VoiceCard call={call} lastCall={calls[0]} />

              <Calendar month={month} setMonth={setMonth} today={today} picked={picked}
                busy={new Set(booked.map((a) => a.start.slice(0, 10)))}
                onPick={(d) => { setPicked(d === picked ? null : d); setView("dashboard"); }} />

              {upcoming.slice(0, 2).map((a) => (
                <div className="card slot fade" key={a.id}>
                  <span className="slot-icon"><Icon name={SPEC_ICON[a.speciality] || "steth"} /></span>
                  <div><b>{a.speciality}</b><small>{day(a.start)} · {time(a.start)} - {plusHour(a.start)}</small><span>{a.doctor}</span></div>
                  <button className="round sm" onClick={() => { setQuery(""); setView("dashboard"); setFeatured(Math.max(0, doctors.findIndex((d) => d.name === a.doctor))); }} aria-label={`Show ${a.doctor}`}><Icon name="chevron" /></button>
                </div>
              ))}

              <div className="foot">
                <button className="card add" onClick={call.start}><Icon name="add" /> Book by voice</button>
                <button className="see" onClick={() => setView(admin ? "calls" : "callbacks")}>See all <Icon name="arrow" /></button>
              </div>
            </aside>
          </div>
        </main>
      </div>
      <audio ref={call.audio} autoPlay />
    </div>
  );
}

function Calendar({ month, setMonth, today, busy, picked, onPick }) {
  const cells = useMemo(() => {
    const start = new Date(month);
    const lead = (month.getDay() + 6) % 7; // days back to Monday
    start.setDate(1 - lead);
    const inMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return Array.from({ length: Math.ceil((lead + inMonth) / 7) * 7 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [month]);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const shift = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <article className="card calendar">
      <div className="cal-head">
        <h2>{month.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</h2>
        <div><button className="round" onClick={() => shift(-1)} aria-label="Previous month"><Icon name="arrowLeft" /></button>
          <button className="round dark" onClick={() => shift(1)} aria-label="Next month"><Icon name="arrow" /></button></div>
      </div>
      <div className="cal-grid">
        {WEEK.map((w) => <span key={w} className="wk">{w}</span>)}
        {cells.map((d) => {
          const k = iso(d), cls = ["d", d.getMonth() !== month.getMonth() && "out", k === today && "today", k === picked && "picked", busy.has(k) && "busy"];
          return <button key={k} className={cls.filter(Boolean).join(" ")} onClick={() => onPick(k)} aria-pressed={k === picked}>{String(d.getDate()).padStart(2, "0")}</button>;
        })}
      </div>
    </article>
  );
}

function useClock(on, since) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [on]);
  const s = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const callLabel = (c) => c.status === "connecting" ? "Connecting..." : c.speaking === "bot" ? "Receptionist speaking" : c.speaking === "you" ? "Listening..." : "On call";

// The voice agent is the product, so it sits at the top of the right column; during a call it takes the hero spot.
function VoiceCard({ call, lastCall }) {
  const live = call.status !== "idle";
  const clock = useClock(call.status === "live", call.startedAt);
  return (
    <div className={live ? "card voice live" : "card voice"}>
      <div className="voice-row">
        <span className="voice-icon"><Icon name={live ? "wave" : "mic"} /></span>
        <div>
          <b>{live ? callLabel(call) : "AI Receptionist"}</b>
          <small>{live ? `${clock} · ElevenLabs + Groq` : "Online · English and Hindi"}</small>
          <span>{live ? "Live transcript on the left" : "Book, reschedule or cancel by voice"}</span>
        </div>
        <button className={live ? "round light end" : "round light pulse"} onClick={live ? call.end : call.start} aria-label={live ? "End call" : "Start call"}>
          <Icon name={live ? "hangup" : "phone"} />
        </button>
      </div>
      {live
        ? <div className="wave">{call.levels.map((v, i) => <i key={i} style={{ height: `${8 + Math.min(1, v * 3) * 92}%` }} />)}</div>
        : lastCall?.summary && <p className="last-call"><em>Last call · {lastCall.outcome}</em>{lastCall.summary}</p>}
    </div>
  );
}

function LiveCall({ call }) {
  const clock = useClock(call.status === "live", call.startedAt);
  return (
    <article className="card hero-call fade">
      <div className="hero-call-head">
        <div>
          <span className="live-dot" /> <b>{callLabel(call)}</b>
          <small>{clock} · speak naturally, English or Hindi</small>
        </div>
        <button className="pill end" onClick={call.end}><Icon name="hangup" /> End call</button>
      </div>
      <div className="wave big">{call.levels.map((v, i) => <i key={i} style={{ height: `${6 + Math.min(1, v * 3) * 94}%` }} />)}</div>
      <div className="transcript" ref={(el) => el && (el.scrollTop = el.scrollHeight)}>
        {call.lines.length ? call.lines.map((l, i) => <p key={i} className={l.who}><em>{l.who === "bot" ? "Receptionist" : "You"}</em>{l.text}</p>)
          : <p className="bot"><em>Receptionist</em>Connecting the line...</p>}
      </div>
    </article>
  );
}

function Doctors({ list, onPick }) {
  return (
    <div className="doctor-grid">
      {list.map(([d, i], k) => (
        <button className="card doc fade" key={d.id} onClick={() => onPick(i)} style={{ animationDelay: `${k * 30}ms` }}>
          <Photo name={d.name} />
          <div><b>{d.name}</b><small>{d.speciality}</small>
            <span className="muted">{d.slots.length} open · {d.slots[0] ? `next ${day(d.slots[0].start)} ${time(d.slots[0].start)}` : "fully booked"}</span></div>
        </button>
      ))}
      {!list.length && <p className="empty">No doctor matches.</p>}
    </div>
  );
}

function Bars({ data, unit = "" }) {
  const top = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="bars">
      {data.map((d) => (
        <div className="bar-row" key={d.label}>
          <span>{d.label}</span>
          <div className="bar-track"><i style={{ width: `${(d.value / top) * 100}%` }} /></div>
          <b>{d.value.toLocaleString("en-IN")}{unit}</b>
        </div>
      ))}
    </div>
  );
}

const SERVICE = (p) => (/stt/i.test(p) ? "Speech to text" : /tts/i.test(p) ? "Text to speech" : /llm/i.test(p) ? "LLM (Groq)" : p);
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

function Analytics({ call, calls, appts }) {
  const services = Object.entries(call.ttfb.reduce((m, x) => ((m[SERVICE(x.service)] ||= []).push(x.ms), m), {}))
    .map(([label, xs]) => ({ label, value: avg(xs) }));
  const outcomes = Object.entries(calls.reduce((m, c) => ((m[c.outcome] = (m[c.outcome] || 0) + 1), m), {})).map(([label, value]) => ({ label, value }));
  const bySpec = Object.entries(appts.reduce((m, a) => ((m[a.speciality] = (m[a.speciality] || 0) + 1), m), {}))
    .sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value }));
  const turns = call.turns.slice(-14), top = Math.max(1500, ...turns);
  return (
    <div className="analytics fade">
      <div className="stats">
        {[["wave", "Avg response", call.turns.length ? `${(avg(call.turns) / 1000).toFixed(2)}s` : "—"],
          ["steth", "Calls handled", calls.length],
          ["clock", "Avg call", calls.length ? `${Math.round(avg(calls.map((c) => c.duration_s)))}s` : "—"],
          ["user", "Booked", appts.length]].map(([i, l, n]) => (
          <div className="card stat" key={l}><span className="stat-icon"><Icon name={i} /></span><div><small>{l}</small><b><Count n={n} /></b></div></div>
        ))}
      </div>
      <article className="card chart">
        <h2>Voice-to-voice latency <small>you stop talking → receptionist starts, this session</small></h2>
        <div className="columns">
          {turns.length ? turns.map((ms, i) => (
            <div key={i} className="col"><i style={{ height: `${(ms / top) * 100}%` }} className={ms > 2500 ? "slow" : ""} /><span>{(ms / 1000).toFixed(1)}</span></div>
          )) : <p className="empty">Start a call to see each reply's latency.</p>}
        </div>
      </article>
      <div className="two">
        <article className="card chart"><h2>Time to first byte <small>per service, avg</small></h2>
          {services.length ? <Bars data={services} unit=" ms" /> : <p className="empty">Fills in during a call.</p>}</article>
        <article className="card chart"><h2>Call outcomes <small>all calls</small></h2>
          {outcomes.length ? <Bars data={outcomes} /> : <p className="empty">No calls yet.</p>}</article>
      </div>
      <article className="card chart"><h2>Bookings by speciality</h2>
        {bySpec.length ? <Bars data={bySpec} /> : <p className="empty">No bookings yet.</p>}</article>
    </div>
  );
}

function CallLog({ calls }) {
  return (
    <article className="card table-card fade">
      <div className="table-head"><h2>Call Log</h2></div>
      <div className="table-scroll">
        <table>
          <thead><tr><th>When</th><th>Caller</th><th>Length</th><th>Outcome</th><th>Summary</th></tr></thead>
          <tbody>
            {calls.map((c) => (
              <tr key={c.id}><td className="muted">{day(c.started_at)} {time(c.started_at)}</td><td><b>{masked(c.phone)}</b></td>
                <td className="muted">{c.duration_s}s</td><td><span className="status booked">{c.outcome}</span></td><td className="summary">{c.summary || "—"}</td></tr>
            ))}
            {!calls.length && <tr><td colSpan="5" className="empty">No calls yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function Callbacks({ callbacks }) {
  return (
    <article className="card table-card fade">
      <div className="table-head"><h2>Staff Callbacks</h2></div>
      <div className="table-scroll">
        <table>
          <thead><tr><th>No</th><th>Requested</th><th>Phone</th><th>Reason</th></tr></thead>
          <tbody>
            {callbacks.map((c, i) => (
              <tr key={c.id}><td className="muted">{String(i + 1).padStart(2, "0")}</td><td className="muted">{c.created_at}</td><td><b>{masked(c.phone)}</b></td><td>{c.reason}</td></tr>
            ))}
            {!callbacks.length && <tr><td colSpan="4" className="empty">No callback requests.</td></tr>}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function Users({ users }) {
  return (
    <article className="card table-card fade">
      <div className="table-head"><h2>Registered Users</h2><small>{users.length} accounts</small></div>
      <div className="table-scroll">
        <table>
          <thead><tr><th>No</th><th>Name</th><th>Email</th><th>Role</th><th>Registered</th><th>Last login</th><th>Logins</th></tr></thead>
          <tbody>
            {users.map((u, i) => (
              <tr key={u.id}>
                <td className="muted">{String(i + 1).padStart(2, "0")}</td><td><b>{u.name}</b></td><td className="muted">{u.email}</td>
                <td><span className={`status ${u.role === "admin" ? "cancelled" : "booked"}`}>{u.role === "admin" ? "Admin" : "Front desk"}</span></td>
                <td className="muted">{u.registered_at}</td><td className="muted">{u.last_login || "never"}</td><td className="muted">{u.logins}</td>
              </tr>
            ))}
            {!users.length && <tr><td colSpan="7" className="empty">No accounts yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </article>
  );
}
