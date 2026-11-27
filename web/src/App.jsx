import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCall } from "./call.js";
import { Icon } from "./icons.jsx";

const API = import.meta.env.VITE_API_URL || "";
const get = (path) => fetch(API + path).then((r) => r.json());
const store = { // localStorage can throw (private mode): never let it break the page
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const TAGS = [["cyan", "Accepting today"], ["mint", "Voice booking"], ["peach", "Mon to Sat"]];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SPEC_ICON = {
  "General Physician": "steth", Cardiologist: "heart", Dermatologist: "sparkle", Orthopedic: "bone",
  Pediatrician: "baby", Gynecologist: "venus", "ENT Specialist": "ear", Ophthalmologist: "eye", Dentist: "tooth",
  Psychiatrist: "smile", Neurologist: "brain", Gastroenterologist: "stomach", Endocrinologist: "droplet",
  Pulmonologist: "lungs", Urologist: "droplet",
};
// Demo gate only: there is no user system behind this dashboard.
const DEMO = { email: "frontdesk@citycare.in", password: "citycare" };

const slug = (name) => name.toLowerCase().replace(/^dr\.?\s*/, "").replace(/\W+/g, "-");
const initials = (name) => name.replace(/^Dr\.?\s*/, "").split(" ").map((w) => w[0]).join("").slice(0, 2);
const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replaceAll("/", ".");
const masked = (p) => (p ? `${p.slice(0, 2)}••• ••${p.slice(-3)}` : "—");
const plusHour = (iso) => time(new Date(new Date(iso).getTime() + 3600e3));
const avatar = (name) => `https://api.dicebear.com/9.x/notionists/svg?seed=${encodeURIComponent(name)}&backgroundColor=e6e8ee,def6fa,dcf8ef,fdeadb`;

// Own photo in /doctors if present, else an illustrated avatar, else initials.
function Photo({ name, big }) {
  const [step, setStep] = useState(0);
  const cls = big ? "photo big" : "photo";
  if (step === 2) return <div className={`${cls} fallback`}>{initials(name)}</div>;
  return <img className={cls} src={step === 0 ? `/doctors/${slug(name)}.jpg` : avatar(name)} alt={name} onError={() => setStep(step + 1)} />;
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

function Login({ onIn }) {
  const [email, setEmail] = useState(DEMO.email), [pw, setPw] = useState(""), [err, setErr] = useState("");
  const submit = (e) => {
    e.preventDefault();
    if (email.trim().toLowerCase() === DEMO.email && pw === DEMO.password) onIn();
    else setErr("Wrong email or password.");
  };
  return (
    <div className="stage login-stage">
      <div className="login card">
        <div className="login-side">
          <div className="logo"><Icon name="plus" /></div>
          <h1>City Care Clinic</h1>
          <p>Front desk with an AI voice receptionist. Patients call, it books, the board updates live.</p>
          <div className="wave idle">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ height: `${20 + 60 * Math.abs(Math.sin(i * 0.7))}%`, animationDelay: `${i * 60}ms` }} />)}</div>
        </div>
        <form className="login-form" onSubmit={submit}>
          <h2>Sign in</h2>
          <small>Front desk staff only</small>
          <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label>Password<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required autoFocus /></label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="primary" type="submit">Sign in <Icon name="arrow" /></button>
          <p className="hint">Demo: {DEMO.email} / {DEMO.password}</p>
        </form>
      </div>
    </div>
  );
}

export default function App() {
  const [authed, setAuthed] = useState(() => store.get("cc_auth") === "1");
  const [dark, setDark] = useState(() => store.get("cc_theme") === "dark");
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; store.set("cc_theme", dark ? "dark" : null); }, [dark]);
  if (!authed) return <Login onIn={() => { store.set("cc_auth", "1"); setAuthed(true); }} />;
  return <Dashboard dark={dark} setDark={setDark} onOut={() => { store.set("cc_auth", null); setAuthed(false); }} />;
}

function Dashboard({ dark, setDark, onOut }) {
  const [doctors, setDoctors] = useState([]);
  const [appts, setAppts] = useState([]);
  const [calls, setCalls] = useState([]);
  const [callbacks, setCallbacks] = useState([]);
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
    get("/api/calls").then(setCalls),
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
            {[["grid", "dashboard", "Dashboard"], ["calendar", "doctors", "Doctors"], ["chart", "voice", "Voice analytics"], ["inbox", "callbacks", "Callbacks"], ["folder", "calls", "Call log"]].map(([icon, v, label]) => (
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
              <div className="avatar">FD</div>
              <div className="who"><b>Front Desk</b><small>City Care Clinic</small></div>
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
                        <div className="tags">{TAGS.map(([c, t]) => <span key={t} className={`tag ${c}`}>{t}</span>)}</div>
                        <p className="bio">
                          {doc.name.split(" ").slice(-1)} consults Monday to Saturday, 10 AM to 6 PM. {doc.slots.length} open slots
                          this week{doc.slots[0] ? `, next one ${new Date(doc.slots[0].start).toLocaleDateString("en-GB", { weekday: "long" })} at ${time(doc.slots[0].start)}` : ""}.
                          Patients book, move or cancel by phone with the AI receptionist; every slot is checked against the live clinic database.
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
                      ["bed", "Open slots", openSlots, "next 7 days"], ["steth", "Calls", calls.length, "handled by AI"]].map(([i, l, n, sub]) => (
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
              {view === "voice" && <Analytics call={call} calls={calls} appts={booked} />}
              {view === "calls" && <CallLog calls={calls.filter((c) => hit(`${c.phone} ${c.outcome} ${c.summary}`))} />}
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
                <button className="see" onClick={() => setView("calls")}>See all <Icon name="arrow" /></button>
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
          <small>{live ? `${clock} · ElevenLabs + Groq` : "Online · English & Hindi · 24×7"}</small>
          <span>{live ? "Transcript is on the left" : "Book, reschedule or cancel by voice"}</span>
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
