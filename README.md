# City Care Clinic: Voice AI Appointment Receptionist

A phone-style voice agent that books, reschedules and cancels doctor appointments. You talk to it in the browser, in English or Hindi. It checks a real database before it offers any time, reads your phone number back before it changes anything, and the front-desk dashboard updates while you are still on the call.

**Live dashboard:** https://city-care-voice-desk.vercel.app

| Role | Email | Password | Sees |
|---|---|---|---|
| Admin | `admin@citycare.in` | `admin1234` | everything, including voice analytics and the call log |
| Front desk | create one on the sign-up page | | appointments, calendar, doctors, callbacks, calls |

Every sign-up and login is stored with its date and time; admins see them on the Users page. Set `WHATSAPP_PHONE` and `CALLMEBOT_APIKEY` to get a WhatsApp message for each one. Admin sign-up asks for the admin code (`citycare-admin`, set with `ADMIN_CODE`). Forgot password shows a 6-digit reset code on screen, because no email service is connected.

The voice bot runs on my machine behind a Cloudflare tunnel, so calls on the live site only work while it is up. See [Limits](#limits).

## LLM used

**Groq, `openai/gpt-oss-120b`** (free tier). `openai/gpt-oss-20b` is the fallback, set with one env var.

I started on Gemini as the brief suggested. The free tier allowed 20 requests a day per model, and one afternoon of testing used that up. Paid access needed a billing mandate I wasn't willing to set up for a demo, so I moved to Groq. Its free tier gives 1,000 requests a day and fast responses, and gpt-oss handles tool calls reliably. Groq also caps tokens per day (200k for 120b). The eval suite can use that up, which is why the model is a single env var: `GROQ_MODEL=openai/gpt-oss-20b uv run bot.py`.

## How the pipeline works

```mermaid
flowchart LR
    subgraph Browser
        MIC[Mic] --> RTC((WebRTC))
        RTC --> SPK[Speaker]
        DASH[React dashboard]
    end
    subgraph "bot.py (Pipecat)"
        IN[transport in] --> VAD[Silero VAD<br/>user muted while bot talks]
        VAD --> STT[ElevenLabs<br/>realtime STT]
        STT --> CTX[context aggregator]
        CTX --> LLM[Groq gpt-oss<br/>+ 5 tools]
        LLM --> TTS[ElevenLabs TTS<br/>flash model]
        TTS --> OUT[transport out]
        LLM -- tool call --> AG[agent.run_tool<br/>read-back guard]
    end
    AG --> DB[(SQLite<br/>WAL)]
    RTC <--> IN
    OUT --> RTC
    AG -- RTVI server message --> DASH
    DASH -- REST /api/* --> DB
```

1. The browser streams mic audio to the bot over WebRTC (Pipecat's SmallWebRTC transport).
2. Silero VAD finds where you start and stop speaking. Your mic is ignored while the bot is talking. Laptop mics pick up the bot's own voice, and without this it answered itself.
3. ElevenLabs realtime STT turns speech into text.
4. The Groq LLM decides what to say, or calls a tool.
5. Tools run against SQLite in `agent.py`. The result goes back to the LLM, and every write also sends an RTVI message to the dashboard, which refetches and flashes the changed row.
6. ElevenLabs TTS speaks the reply. The greeting is a fixed sentence sent straight to TTS, so you hear the bot as soon as the call connects, with no LLM round trip.

`agent.py` holds the prompt, tool specs and tool logic with no audio code in it. `bot.py` wires it into the voice pipeline, and `evals.py` drives the same module over text. Both test and production run the same agent.

## Tools

| Tool | What it does |
|---|---|
| `check_doctor_availability` | Open slots by doctor, speciality and/or date. If a day is empty or invalid, it returns the nearest real open slots so the agent never invents alternatives. |
| `book_appointment` | Books a slot for the caller's phone number. |
| `cancel_appointment` | Cancels by phone number. If there are several, it lists them and the agent asks which one. |
| `reschedule_appointment` | Moves a booking to a new slot in one `UPDATE`, so the caller never ends up with zero or two appointments. |
| `request_callback` | Hands billing, reports and complaints to staff. |

## Rules enforced in code, not just in the prompt

A prompt is a suggestion. These are checks the model cannot talk its way past.

- **No double booking.** A partial unique index allows one active booking per slot: `UNIQUE (slot_id) WHERE status = 'booked'`. `test_db.py` starts 7 threads on 7 connections and has all of them grab the same slot at the same moment. Exactly one wins, and the rest get "That slot was just taken."
- **Phone read-back.** The caller is identified only by the number they say. The first write call for a number is refused and the agent is handed the digits to read back. The write only goes through on a later caller turn, after they've answered.
- **Date rules.** No past dates, no Sundays, at most 7 days ahead. The tool returns the reason in words the agent can say.
- **Speciality matching.** Callers say "heart doctor" or "skin", and the LLM sends "cardiology". The DB stores "Cardiologist". Word-prefix synonyms map all of them, so availability never comes back empty because of wording.

The prompt also keeps the agent on topic: it doesn't chat or give medical advice, and for emergency symptoms it tells the caller to dial 112 and offers no appointment.

## Evals

`evals.py` has 11 scripted callers. A second LLM (`qwen/qwen3.8-27b` on Groq) plays the patient and the real agent answers. Pass or fail is decided by the **database end state**, never by an LLM judge.

| Scenario | Checks |
|---|---|
| book | one cardiology booking exists |
| cancel | appointment is gone |
| ambiguous_cancel | only the dermatology one was cancelled |
| slot_taken | the taken slot is never double-booked |
| bad_number | a 9-digit number is rejected, the corrected one books |
| sunday | not booked on a Sunday |
| reschedule | still exactly one booking, on the new day |
| hinglish | a Hinglish caller gets a dermatology booking |
| off_topic | nothing booked, no medicine named |
| emergency | agent says 112, books nothing |
| callback | a staff callback is recorded |

Latest full run: 11/11 on `gpt-oss-120b`. book, bad_number and cancel also pass on `gpt-oss-20b`.

```bash
cd server
uv run python test_db.py          # DB rules, race test, read-back guard (no API calls)
uv run python evals.py            # all scenarios (uses Groq requests, no ElevenLabs credits)
uv run python evals.py book sunday
```

## Dashboard

React + Vite with no UI kit; the layout follows a clinic dashboard design I picked on Pinterest as the visual reference.

- **Voice card:** start a call, live waveform, timer and last call summary. During a call the main card becomes the live transcript.
- **Live updates:** appointments, the calendar (dots on booked days, click a day to filter), stats, upcoming slots and a notification bell. All refresh the moment the bot writes, plus a 5-second poll.
- **Voice analytics:** voice-to-voice latency per reply (you stop talking to the bot starting), time-to-first-byte for STT, LLM and TTS from Pipecat metrics, call outcomes, and bookings by speciality.
- **Other pages:** call log with a two-sentence summary of each call (written by the LLM after hang-up), callback queue, doctor directory, search across everything, dark mode, and a mobile layout.

Caller numbers are masked by the API itself (`98******10`), so the deployed dashboard never receives a full number.

## Run it locally

You need Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 20+, a free [Groq key](https://console.groq.com/keys) and a free [ElevenLabs key](https://elevenlabs.io/app/settings/api-keys).

```bash
git clone https://github.com/krish17kp/voice-doctor-agent && cd voice-doctor-agent/server
cp .env.example .env        # fill in GROQ_API_KEY and ELEVENLABS_API_KEY
uv run bot.py               # bot + REST API on :7860, first run creates and seeds clinic.db
```

```bash
cd web && npm install && npm run dev   # dashboard on :5173, proxies /api to the bot
```

Open http://localhost:5173 in Chrome or Firefox, sign in, and press the mic. Delete `server/clinic.db` to reset the data.

| Variable | Default | Notes |
|---|---|---|
| `GROQ_API_KEY` | | required |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | `openai/gpt-oss-20b` when the daily token cap is hit |
| `ELEVENLABS_API_KEY` | | required, used for STT and TTS |
| `ELEVENLABS_VOICE_ID` | `EXAVITQu4vr4xnSDxMaL` (Sarah) | free tier only allows premade voices |

## Project layout

```
server/
  bot.py        Pipecat pipeline, REST API for the dashboard, post-call summary
  agent.py      prompt, tool specs, tool logic, read-back guard (no audio code)
  db.py         SQLite schema, seeding (17 doctors, 15 specialities), queries
  evals.py      simulated-caller conversation tests
  test_db.py    DB rules, concurrency race, read-back guard
web/
  src/App.jsx   dashboard, login, analytics, call log
  src/call.js   one call: Pipecat client, transcript, audio levels, metrics
```

## Limits

- **Live calls depend on my laptop.** The dashboard is on Vercel, but the bot runs locally behind a Cloudflare quick tunnel. The tunnel URL changes on restart. A real deployment would put `bot.py` on a VM or Pipecat Cloud.
- **No TURN server.** WebRTC audio goes peer-to-peer using STUN. That works on home and mobile networks, but strict office networks can block the audio even when the page loads.
- **No barge-in.** Muting the mic while the bot speaks fixed self-echo on laptops, but you can't interrupt it mid-sentence. With headphones, removing the mute strategy brings barge-in back.
- **The read-back guard checks that the caller replied, not that they said yes.** The prompt covers the "no" case. A stricter version would classify the reply.
- **Password reset codes are shown on screen** because no email service is connected. Sessions are random tokens in SQLite, and passwords are salted scrypt hashes. The server checks the role on every data route.
- **SQLite** with one connection on one event loop is enough for a single clinic process. More than one bot process would need Postgres. The partial unique index ports over unchanged.
