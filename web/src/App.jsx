import { useCallback, useEffect, useMemo, useState } from "react";
import { useCall } from "./call.js";
import { Icon } from "./icons.jsx";

const API = import.meta.env.VITE_API_URL || "";
const get = (path) => fetch(API + path).then((r) => r.json());

const TAGS = [["cyan", "Accepting today"], ["mint", "Voice booking"], ["peach", "Mon to Sat"]];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const slug = (name) => name.toLowerCase().replace(/^dr\.?\s*/, "").replace(/\W+/g, "-");
const initials = (name) => name.replace(/^Dr\.?\s*/, "").split(" ").map((w) => w[0]).join("").slice(0, 2);
const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replaceAll("/", ".");
const masked = (p) => (p ? `${p.slice(0, 2)}••• ••${p.slice(-3)}` : "—");
const plusHour = (iso) => time(new Date(new Date(iso).getTime() + 3600e3));

function Photo({ name, big }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <div className={big ? "photo big fallback" : "photo fallback"}>{initials(name)}</div>
  ) : (
    <img className={big ? "photo big" : "photo"} src={`/doctors/${slug(name)}.jpg`} alt={name} onError={() => setFailed(true)} />
  );
}

export default function App() {
  const [doctors, setDoctors] = useState([]);
  const [appts, setAppts] = useState([]);
  const [calls, setCalls] = useState([]);
  const [callbacks, setCallbacks] = useState([]);
  const [view, setView] = useState("dashboard");
  const [featured, setFeatured] = useState(0);
  const [flash, setFlash] = useState(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(null); // YYYY-MM-DD from the calendar
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });

  const refresh = useCallback(() => Promise.all([
    get("/api/doctors").then(setDoctors),
    get("/api/appointments").then(setAppts),
    get("/api/calls").then(setCalls),
    get("/api/callbacks").then(setCallbacks),
  ]).catch(() => {}), []);

  useEffect(() => { refresh(); const t = setInterval(refresh, 15000); return () => clearInterval(t); }, [refresh]);

  // The bot tells us the moment a tool writes to the DB: refetch, spotlight the doctor, flash the row.
  const call = useCall((msg) => {
    refresh().then(() => {
      if (!msg?.appointment) return;
      setFlash(msg.appointment.id);
      setTimeout(() => setFlash(null), 2600);
      setFeatured((i) => { const j = doctors.findIndex((d) => d.name === msg.appointment.doctor); return j >= 0 ? j : i; });
    });
  });

  const booked = appts.filter((a) => a.status === "booked");
  const today = new Date().toISOString().slice(0, 10);
  const doc = doctors[featured];
  const upcoming = booked.filter((a) => a.start >= new Date().toISOString().slice(0, 16)).sort((a, b) => a.start.localeCompare(b.start));
  const rows = appts.filter((a) =>
    (!picked || a.start.startsWith(picked)) &&
    (!query || `${a.patient_name} ${a.phone} ${a.doctor} ${a.speciality}`.toLowerCase().includes(query.toLowerCase())));

  return (
    <div className="stage">
      <div className="frame">
        <nav className="rail">
          <div className="logo"><Icon name="plus" /></div>
          <div className="rail-links">
            {[["calendar", "doctors", "Doctors"], ["chart", "voice", "Voice analytics"], ["grid", "dashboard", "Dashboard"], ["inbox", "callbacks", "Callbacks"], ["folder", "calls", "Call log"]].map(([icon, v, label]) => (
              <button key={v} className={view === v ? "rail-btn active" : "rail-btn"} onClick={() => setView(v)} aria-label={label} title={label}>
                <Icon name={icon} />
              </button>
            ))}
          </div>
          <button className="rail-btn" onClick={call.status === "idle" ? call.start : call.end} aria-label="Call" title="Call the receptionist">
            <Icon name={call.status === "idle" ? "logout" : "hangup"} />
          </button>
        </nav>

        <main className="main">
          <header className="top">
            <label className="search">
              <Icon name="search" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search patient, phone or doctor..." />
              <button className="icon-plain" onClick={call.start} aria-label="Start voice call" title="Start voice call"><Icon name="mic" /></button>
              <Icon name="qr" />
            </label>
            <div className="me">
              <span className="dot-btn"><Icon name="bell" />{callbacks.length > 0 && <i />}</span>
              <span className="dot-btn"><Icon name="gear" /></span>
              <div className="avatar">FD</div>
              <div><b>Front Desk</b><small>City Care Clinic</small></div>
            </div>
          </header>

          <div className="grid">
            <section className="left">
              {view === "dashboard" && (
                <>
                  {doc && (
                    <article className="card hero fade" key={doc.id}>
                      <Photo name={doc.name} big />
                      <div className="hero-body">
                        <div className="hero-head">
                          <div>
                            <h1>{doc.name}</h1>
                            <p className="muted">Specialist {doc.speciality}</p>
                          </div>
                          <button className="round" onClick={() => setFeatured((featured + 1) % doctors.length)} aria-label="Next doctor"><Icon name="more" /></button>
                        </div>
                        <div className="tags">{TAGS.map(([c, t]) => <span key={t} className={`tag ${c}`}>{t}</span>)}</div>
                        <p className="bio">
                          {doc.name.split(" ").slice(-1)} consults Monday to Saturday, 10 AM to 6 PM. {doc.slots.length} open slots
                          this week{doc.slots[0] ? `, next one ${new Date(doc.slots[0].start).toLocaleDateString("en-GB", { weekday: "long" })} at ${time(doc.slots[0].start)}` : ""}.
                          Patients book, move or cancel by phone with the AI receptionist; every slot is checked against the live clinic database.
                        </p>
                        <div className="hero-actions">
                          <button className="round" onClick={call.start} aria-label="Call to book" title="Call to book"><Icon name="phone" /></button>
                          <button className="round" onClick={() => setView("doctors")} aria-label="All doctors" title="All doctors"><Icon name="send" /></button>
                        </div>
                      </div>
                    </article>
                  )}

                  <div className="stats">
                    {[["user", "Booked", booked.length], ["staff", "Doctors", doctors.length],
                      ["bed", "Open slots", doctors.reduce((n, d) => n + d.slots.length, 0)], ["steth", "Calls", calls.length]].map(([i, l, n]) => (
                      <div className="card stat" key={l}><span className="stat-icon"><Icon name={i} /></span><div><small>{l}</small><b>{n.toLocaleString("en-IN")}</b></div></div>
                    ))}
                  </div>

                  <article className="card table-card">
                    <div className="table-head">
                      <h2>Latest Appointments</h2>
                      {picked && <button className="chip" onClick={() => setPicked(null)}>{day(picked)} ✕</button>}
                    </div>
                    <table>
                      <thead><tr><th>No</th><th>Date</th><th>Patient</th><th>Time</th><th>Doctor</th><th>Speciality</th><th>Status</th></tr></thead>
                      <tbody>
                        {rows.slice(0, 10).map((a, i) => (
                          <tr key={a.id} className={flash === a.id ? "flash" : ""}>
                            <td className="muted">{String(i + 1).padStart(2, "0")}</td>
                            <td className="muted">{day(a.start)}</td>
                            <td><b>{a.patient_name || masked(a.phone)}</b></td>
                            <td className="muted">{time(a.start)}</td>
                            <td className="muted">{a.doctor}</td>
                            <td className="muted">{a.speciality}</td>
                            <td><span className={`status ${a.status}`}>{a.status}</span></td>
                          </tr>
                        ))}
                        {!rows.length && <tr><td colSpan="7" className="empty">No appointments yet. Press the mic and book one by voice.</td></tr>}
                      </tbody>
                    </table>
                  </article>
                </>
              )}
              {view === "doctors" && <Doctors doctors={doctors} onPick={(i) => { setFeatured(i); setView("dashboard"); }} />}
              {view === "voice" && <Analytics call={call} calls={calls} appts={booked} />}
              {view === "calls" && <CallLog calls={calls} />}
              {view === "callbacks" && <Callbacks callbacks={callbacks} />}
            </section>

            <aside className="right">
              <Calendar month={month} setMonth={setMonth} today={today} picked={picked}
                busy={new Set(booked.map((a) => a.start.slice(0, 10)))}
                onPick={(d) => { setPicked(d === picked ? null : d); setView("dashboard"); }} />

              <VoiceCard call={call} />

              {upcoming.slice(0, call.status === "idle" ? 2 : 1).map((a) => (
                <div className="card slot fade" key={a.id}>
                  <span className="slot-icon"><Icon name={a.speciality === "Cardiologist" ? "heart" : "pill"} /></span>
                  <div><b>{a.speciality}</b><small>{day(a.start)} · {time(a.start)} - {plusHour(a.start)}</small><span>{a.doctor}</span></div>
                  <button className="round sm" onClick={() => setFeatured(Math.max(0, doctors.findIndex((d) => d.name === a.doctor)))} aria-label="Show doctor"><Icon name="chevron" /></button>
                </div>
              ))}

              <div className="foot">
                <button className="card add" onClick={call.start}><Icon name="add" /> Book by voice</button>
                <button className="see" onClick={() => setView("voice")}>See all <Icon name="arrow" /></button>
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
          return <button key={k} className={cls.filter(Boolean).join(" ")} onClick={() => onPick(k)}>{String(d.getDate()).padStart(2, "0")}</button>;
        })}
      </div>
    </article>
  );
}

function VoiceCard({ call }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (call.status !== "live") return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [call.status]);
  const secs = call.startedAt ? Math.max(0, Math.floor((now - call.startedAt) / 1000)) : 0;
  const live = call.status !== "idle";
  return (
    <div className={live ? "card voice live" : "card voice"}>
      <div className="voice-row">
        <span className="voice-icon"><Icon name={live ? "wave" : "mic"} /></span>
        <div>
          <b>{live ? (call.status === "connecting" ? "Connecting..." : call.speaking === "bot" ? "Receptionist speaking" : call.speaking === "you" ? "Listening..." : "On call") : "AI Receptionist"}</b>
          <small>{live ? `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")} · ElevenLabs + Groq` : "Voice booking · 24×7"}</small>
          <span>{live ? "Speak naturally, English or Hindi" : "Book, reschedule or cancel by voice"}</span>
        </div>
        <button className={live ? "round light end" : "round light pulse"} onClick={live ? call.end : call.start} aria-label={live ? "End call" : "Start call"}>
          <Icon name={live ? "hangup" : "phone"} />
        </button>
      </div>
      {live && (
        <>
          <div className="wave">{call.levels.map((v, i) => <i key={i} style={{ height: `${8 + Math.min(1, v * 3) * 92}%` }} />)}</div>
          <Transcript lines={call.lines} />
        </>
      )}
    </div>
  );
}

function Transcript({ lines }) {
  return (
    <div className="transcript" ref={(el) => el && (el.scrollTop = el.scrollHeight)}>
      {lines.map((l, i) => <p key={i} className={l.who}><em>{l.who === "bot" ? "Receptionist" : "You"}</em>{l.text}</p>)}
    </div>
  );
}

function Doctors({ doctors, onPick }) {
  return (
    <div className="doctor-grid">
      {doctors.map((d, i) => (
        <button className="card doc fade" key={d.id} onClick={() => onPick(i)} style={{ animationDelay: `${i * 30}ms` }}>
          <Photo name={d.name} />
          <div><b>{d.name}</b><small>{d.speciality}</small>
            <span className="muted">{d.slots.length} open · {d.slots[0] ? `next ${day(d.slots[0].start)} ${time(d.slots[0].start)}` : "fully booked"}</span></div>
        </button>
      ))}
    </div>
  );
}

function Bars({ data, unit = "", max }) {
  const top = max || Math.max(1, ...data.map((d) => d.value));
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
          <div className="card stat" key={l}><span className="stat-icon"><Icon name={i} /></span><div><small>{l}</small><b>{n}</b></div></div>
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
    </article>
  );
}

function Callbacks({ callbacks }) {
  return (
    <article className="card table-card fade">
      <div className="table-head"><h2>Staff Callbacks</h2></div>
      <table>
        <thead><tr><th>No</th><th>Requested</th><th>Phone</th><th>Reason</th></tr></thead>
        <tbody>
          {callbacks.map((c, i) => (
            <tr key={c.id}><td className="muted">{String(i + 1).padStart(2, "0")}</td><td className="muted">{c.created_at}</td><td><b>{masked(c.phone)}</b></td><td>{c.reason}</td></tr>
          ))}
          {!callbacks.length && <tr><td colSpan="4" className="empty">No callback requests.</td></tr>}
        </tbody>
      </table>
    </article>
  );
}
