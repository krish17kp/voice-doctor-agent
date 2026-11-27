"""Voice agent: browser mic -> Silero VAD -> ElevenLabs STT -> Groq LLM (+tools) -> ElevenLabs TTS -> browser.

Run: uv run bot.py   (serves WebRTC signalling, the REST API for the dashboard, and a test UI at /client)
The agent's brain (prompt, tools) lives in agent.py; this file only wires it to audio.
"""

import asyncio
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime

from dotenv import load_dotenv
from fastapi import Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from loguru import logger
from openai import AsyncOpenAI
from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.adapters.llm.schemas.tools_schema import ToolsSchema
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import TTSSpeakFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frameworks.rtvi.frames import RTVIServerMessageFrame
from pipecat.runner.run import app
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.elevenlabs.stt import ElevenLabsRealtimeSTTService
from pipecat.services.elevenlabs.tts import ElevenLabsTTSService
from pipecat.services.groq.llm import GroqLLMService
from pipecat.services.llm_service import FunctionCallParams
from pipecat.transports.base_transport import TransportParams
from pipecat.turns.user_mute import AlwaysUserMuteStrategy

import agent
import db

load_dotenv()  # a GROQ_MODEL set in the shell wins, e.g. to switch models when a daily quota runs out
conn = db.connect()
db.seed_demo_users(conn)
MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
TOOLS = ToolsSchema(standard_tools=[FunctionSchema(**spec) for spec in agent.TOOL_SPECS])

# ---- Dashboard API (same process, same DB connection, all on the event loop thread) ----

app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST", "PATCH"], allow_credentials=False, allow_headers=["*"])


def _masked(rows: list[dict]) -> list[dict]:
    # The dashboard is public once deployed: never send a full caller number over the API.
    for r in rows:
        if r.get("phone"):
            r["phone"] = r["phone"][:2] + "******" + r["phone"][-2:]
    return rows


# ---- Auth: staff and admin accounts. Data routes need a session; call log and analytics need admin. ----

ADMIN_CODE = os.getenv("ADMIN_CODE", "citycare-admin")  # asked once at admin sign-up


def _whatsapp(text: str) -> None:
    """Ping the owner on WhatsApp via CallMeBot (free). Off unless WHATSAPP_PHONE and CALLMEBOT_APIKEY are set."""
    phone, key = os.getenv("WHATSAPP_PHONE"), os.getenv("CALLMEBOT_APIKEY")
    if not (phone and key):
        return
    url = "https://api.callmebot.com/whatsapp.php?" + urllib.parse.urlencode({"phone": phone, "text": text, "apikey": key})

    def send():
        try:
            urllib.request.urlopen(url, timeout=10).read()
        except Exception as e:  # an alert must never break sign-in
            logger.warning(f"whatsapp alert failed: {e}")
    asyncio.get_running_loop().run_in_executor(None, send)


def _stamp() -> str:
    return datetime.now().strftime("%d %b %Y, %I:%M %p")


class Signup(BaseModel):
    name: str
    email: str
    password: str
    role: str = "staff"
    admin_code: str = ""


class Login(BaseModel):
    email: str
    password: str


class Reset(BaseModel):
    email: str
    code: str = ""
    password: str = ""


def _token(authorization: str | None) -> str | None:
    return authorization.removeprefix("Bearer ").strip() if authorization else None


def _need(authorization: str | None, role: str | None = None) -> dict:
    user = db.user_for(conn, _token(authorization))
    if not user:
        raise HTTPException(401, "Sign in first.")
    if role and user["role"] != role:
        raise HTTPException(403, "Admins only.")
    return user


@app.post("/api/auth/signup")
async def api_signup(body: Signup):
    if body.role not in ("staff", "admin"):
        raise HTTPException(400, "Pick a role.")
    if body.role == "admin" and body.admin_code != ADMIN_CODE:
        raise HTTPException(403, "Wrong admin code.")
    r = db.signup(conn, body.name, body.email, body.password, body.role)
    if not r["ok"]:
        raise HTTPException(400, r["error"])
    _whatsapp(f"City Care: new {body.role} sign-up\n{r['user']['name']} ({r['user']['email']})\n{_stamp()}")
    return r


@app.post("/api/auth/login")
async def api_login(body: Login):
    r = db.login(conn, body.email, body.password)
    if not r["ok"]:
        raise HTTPException(401, r["error"])
    _whatsapp(f"City Care: {r['user']['role']} login\n{r['user']['name']} ({r['user']['email']})\n{_stamp()}")
    return r


@app.get("/api/users")
async def api_users(authorization: str | None = Header(None)):
    _need(authorization, "admin")
    return db.list_users(conn)


@app.get("/api/auth/me")
async def api_me(authorization: str | None = Header(None)):
    return _need(authorization)


@app.post("/api/auth/logout")
async def api_logout(authorization: str | None = Header(None)):
    db.logout(conn, _token(authorization) or "")
    return {"ok": True}


@app.post("/api/auth/forgot")
async def api_forgot(body: Reset):
    code = db.start_reset(conn, body.email)
    # ponytail: no email provider wired up, so demo mode returns the code. Send it by email in production.
    return {"ok": True, "demo_code": code}


@app.post("/api/auth/reset")
async def api_reset(body: Reset):
    r = db.finish_reset(conn, body.email, body.code, body.password)
    if not r["ok"]:
        raise HTTPException(400, r["error"])
    return r


@app.get("/api/doctors")
async def api_doctors():
    return db.list_doctors(conn)


@app.get("/api/appointments")
async def api_appointments(authorization: str | None = Header(None)):
    _need(authorization)
    return _masked(db.list_appointments(conn))


@app.get("/api/callbacks")
async def api_callbacks(authorization: str | None = Header(None)):
    _need(authorization)
    return _masked(db.list_callbacks(conn))


@app.get("/api/calls")
async def api_calls(authorization: str | None = Header(None)):
    _need(authorization, "admin")
    return _masked(db.list_calls(conn))


# ---- Post-call record ----

SUMMARY_PROMPT = ("Summarise this clinic call in at most two short sentences for the front desk. "
                  "Only appointment facts: what the caller wanted and what was done. Leave out anything else they said.\n\n")


async def summarise(messages: list) -> str | None:
    lines = [f"{m['role']}: {m['content']}" for m in messages
             if isinstance(m, dict) and isinstance(m.get("content"), str) and m.get("role") in ("user", "assistant")]
    if len(lines) < 2:
        return None
    try:
        client = AsyncOpenAI(api_key=os.environ["GROQ_API_KEY"], base_url="https://api.groq.com/openai/v1")
        r = await client.chat.completions.create(
            model=MODEL, messages=[{"role": "user", "content": SUMMARY_PROMPT + "\n".join(lines)}])
        return r.choices[0].message.content.strip()
    except Exception as e:  # a missing summary must never lose the call record
        logger.warning(f"call summary failed: {e}")
        return None


# ---- Pipeline ----

async def run_bot(transport):
    stt = ElevenLabsRealtimeSTTService(api_key=os.environ["ELEVENLABS_API_KEY"])
    tts = ElevenLabsTTSService(
        api_key=os.environ["ELEVENLABS_API_KEY"],
        settings=ElevenLabsTTSService.Settings(voice=os.getenv("ELEVENLABS_VOICE_ID", "EXAVITQu4vr4xnSDxMaL")),
    )
    llm = GroqLLMService(
        api_key=os.environ["GROQ_API_KEY"],
        settings=GroqLLMService.Settings(
            model=MODEL, system_instruction=agent.system_prompt(),
            reasoning_effort="low",  # voice needs speed; also keeps us under the free 8k tokens/min
            max_completion_tokens=600,  # stops runaway repetition; leaves room for gpt-oss reasoning tokens
        ),
    )

    call = {"started": time.monotonic(), "started_at": datetime.now().isoformat(timespec="seconds"),
            "phone": None, "outcomes": []}

    async def handle_tool(params: FunctionCallParams):
        said = [m["content"] for m in params.context.get_messages()
                if isinstance(m, dict) and m.get("role") == "user" and isinstance(m.get("content"), str)]
        result = agent.run_tool(conn, params.function_name, params.arguments, call, len(said), agent.heard_digits(said))
        if result.get("ok") and params.function_name != "check_doctor_availability":
            outcome = params.function_name.split("_")[0]  # book / cancel / reschedule / request
            call["outcomes"].append(outcome)
            call["phone"] = db.normalize_phone(str(params.arguments.get("phone")))
            # Tell the dashboard so it refetches and highlights the row.
            await params.llm.push_frame(RTVIServerMessageFrame(
                data={"type": outcome, "appointment": result.get("appointment")}))
        await params.result_callback(result)

    for spec in agent.TOOL_SPECS:
        llm.register_function(spec["name"], handle_tool)

    context = LLMContext(tools=TOOLS)
    aggregators = LLMContextAggregatorPair(
        context, user_params=LLMUserAggregatorParams(
            vad_analyzer=SileroVADAnalyzer(),
            # Ignore the mic while the bot talks: laptop mics hear the bot's own voice and it answers itself.
            # Trade-off: no barge-in; caller waits for the (short) reply to finish.
            user_mute_strategies=[AlwaysUserMuteStrategy()],
        ))

    pipeline = Pipeline([
        transport.input(), stt, aggregators.user(), llm, tts, transport.output(), aggregators.assistant(),
    ])
    # Metrics feed the dashboard's latency panel (TTFB per service, via RTVI).
    task = PipelineTask(pipeline, params=PipelineParams(enable_metrics=True))

    @transport.event_handler("on_client_connected")
    async def on_connected(_transport, _client):
        # Fixed greeting goes straight to TTS: no LLM round-trip before the caller hears us.
        await task.queue_frames([TTSSpeakFrame(agent.GREETING, append_to_context=True)])

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(_transport, _client):
        await task.cancel()
        summary = await summarise(context.get_messages())
        db.add_call(conn, call["started_at"], round(time.monotonic() - call["started"]), call["phone"],
                    ", ".join(dict.fromkeys(call["outcomes"])) or "no action", summary)

    await PipelineRunner(handle_sigint=False).run(task)


async def bot(runner_args: RunnerArguments):
    params = TransportParams(audio_in_enabled=True, audio_out_enabled=True)
    await run_bot(await create_transport(runner_args, {"webrtc": lambda: params}))


if __name__ == "__main__":
    from pipecat.runner.run import main

    main()
