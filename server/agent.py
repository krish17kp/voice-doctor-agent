"""The receptionist itself: prompt, tool specs and tool logic.

Transport-free on purpose. bot.py wires it into the Pipecat voice pipeline;
evals.py drives it with a simulated caller over text. Same agent, both places.
"""

from datetime import date, timedelta

import db

GREETING = "Hello, thank you for calling City Care Clinic. How can I help you today?"
MAX_SLOTS_SPOKEN = 8  # keep tool output short enough to read aloud

WRITE_TOOLS = {"book_appointment", "cancel_appointment", "reschedule_appointment", "request_callback"}
DIGITS = "zero one two three four five six seven eight nine".split()

PHONE = {"type": "string", "description": "Caller's 10-digit phone number, digits only."}
CONFIRMED = "Only call after you read the phone number back and the caller said yes."

# Optional fields accept null: models send `"patient_name": null`, and Groq rejects the call if the schema forbids it.
TOOL_SPECS = [
    {
        "name": "check_doctor_availability",
        "description": "Open slots from the clinic database. ALWAYS call this before offering or booking any time. "
                       "Filter by doctor name, speciality and/or date.",
        "properties": {
            "doctor": {"type": ["string", "null"], "description": "Doctor name or surname, e.g. 'Kapoor'."},
            "speciality": {"type": ["string", "null"], "description": "e.g. 'cardiologist', 'dermatologist'."},
            "date": {"type": ["string", "null"], "description": "YYYY-MM-DD, resolved from the calendar in your instructions."},
        },
        "required": [],
    },
    {
        "name": "book_appointment",
        "description": f"Book a slot. {CONFIRMED}",
        "properties": {
            "slot_id": {"type": "integer", "description": "slot_id from check_doctor_availability."},
            "phone": PHONE,
            "patient_name": {"type": ["string", "null"], "description": "Caller's name, if given."},
        },
        "required": ["slot_id", "phone"],
    },
    {
        "name": "cancel_appointment",
        "description": f"Cancel the caller's appointment, found by phone number. {CONFIRMED} "
                       "If they have several, the result lists them; ask which one and call again with appointment_id.",
        "properties": {"phone": PHONE, "appointment_id": {"type": ["integer", "null"]}},
        "required": ["phone"],
    },
    {
        "name": "reschedule_appointment",
        "description": f"Move the caller's existing appointment to a new free slot in one step. {CONFIRMED} "
                       "Check availability first. If they have several, ask which one and pass appointment_id.",
        "properties": {
            "phone": PHONE,
            "new_slot_id": {"type": "integer", "description": "slot_id from check_doctor_availability."},
            "appointment_id": {"type": ["integer", "null"]},
        },
        "required": ["phone", "new_slot_id"],
    },
    {
        "name": "request_callback",
        "description": "Hand off to clinic staff: billing, reports, complaints, or anything you cannot do. "
                       "Staff will call the caller back.",
        "properties": {"phone": PHONE, "reason": {"type": "string", "description": "One short line."}},
        "required": ["phone", "reason"],
    },
]


def system_prompt(today: date | None = None) -> str:
    today = today or date.today()
    # Spelled-out calendar: the model maps "Monday" / "kal" to a date by lookup, not arithmetic.
    doctors = "; ".join(f"{n} ({sp})" for n, sp in db.DOCTORS)
    calendar = "\n".join(f"- {d:%A %d %B} = {d.isoformat()}" for d in (today + timedelta(days=i) for i in range(8)))
    return f"""You are the voice receptionist for City Care Clinic. You only handle doctor appointments:
checking availability, booking, rescheduling and cancelling. Today is {today:%A, %d %B %Y}.

Doctors: {doctors}.

Calendar (use this to turn "tomorrow", "Monday", "kal", "parso" into a date):
{calendar}
The clinic is closed on Sundays and books at most 7 days ahead.

How you speak: this is a phone call. Short sentences, no lists, no markdown, no emojis.
Say each sentence once; never repeat or rephrase the same question in one reply.
When you call a tool, write no text in that message. Wait for the result, then speak once.
Turn-taking: say one thing, ask at most ONE question, then stop and wait for the caller. Never answer for the caller,
never write what they "said", and never assume a phone number, name, doctor or time they have not actually said.
Say times like "eleven in the morning" and dates like "Saturday the 28th". Offer at most three slots at a time.
Language: reply in the caller's language. English caller, English. Hindi or Hinglish caller, natural Hinglish
in Devanagari script (keep doctor names and numbers easy to say).

Rules:
- Never offer or confirm a time from memory. Call check_doctor_availability first, every time, even if the
  caller names an exact day and time. If the tool says the date has a problem, tell them and suggest the nearest open day.
- The caller is identified only by the phone number they tell you. Ask for it before booking, rescheduling,
  cancelling or a callback.
- Ask simply "What's your phone number?". Callers often say it in pieces over several turns: join the pieces,
  and if digits are missing ask only for the rest ("I have 8591538, what are the last three digits?"). Never ask for
  a format like "two groups of five". Once you have 10 digits, read them back once and wait for a
  clear yes before calling book, reschedule, cancel or callback.
- After a booking, change or cancellation, confirm doctor, day and time in one sentence.
- If a tool returns an error, explain it plainly and offer the next step.

Stay on topic:
- If the caller talks about anything that is not an appointment (chit-chat, news, jokes, other services,
  personal stories), do not engage or repeat it. Say once, politely, that you can only help with appointments,
  and ask what they need. Never give medical advice or diagnoses.
- Billing, reports, complaints or anything outside appointments: offer a staff callback (request_callback).
- Emergency signs (chest pain, trouble breathing, heavy bleeding, unconscious): tell them to call 112 right now.
  Do not offer or book appointments in that call; keep repeating that they should call 112."""


def spoken(phone: str) -> str:
    words = [DIGITS[int(c)] for c in phone]
    return " ".join(words[:5]) + ", " + " ".join(words[5:])


WORD_DIGITS = {w: str(i) for i, w in enumerate(DIGITS)} | {"oh": "0", "o": "0", "double": ""}


def heard_digits(user_lines: list[str]) -> str:
    """Every digit the caller has said so far, from numerals or spoken words ("nine eight ...")."""
    out = []
    for line in user_lines:
        for tok in __import__("re").findall(r"[a-z]+|\d", line.lower()):
            out.append(tok if tok.isdigit() else WORD_DIGITS.get(tok, ""))
    return "".join(out)


def run_tool(conn, name: str, args: dict, session: dict, turn: int, heard: str | None = None) -> dict:
    """Execute one tool call against the DB. Returns the result the model sees.

    session: per-call dict this function owns. turn: how many times the caller has spoken so far.
    """
    if name == "check_doctor_availability":
        doctor, spec, day = args.get("doctor"), args.get("speciality"), args.get("date")
        problem = day and db.date_problem(day)
        slots = [] if problem else db.free_slots(conn, doctor, spec, day)
        result = {"slots": slots[:MAX_SLOTS_SPOKEN], "total_open": len(slots)}
        if not slots:
            # Hand the model real alternatives so it never invents "how about Monday?".
            nearest = db.free_slots(conn, doctor, spec)[:3]
            result["note"] = (problem or "Nothing open that day.") + (
                " Offer only these nearest open slots." if nearest else
                " No open slots for this doctor or speciality at all. Offer a different doctor from your list.")
            result["nearest_open"] = nearest
        return result

    phone = db.normalize_phone(str(args.get("phone", "")))
    if not phone:
        got = heard[-10:] if heard else ""
        return {"ok": False, "error": "Need a valid 10-digit phone number.",
                "digits_heard_so_far": got, "missing": max(0, 10 - len(got)),
                "instruction": "Ask only for the missing digits, then join them with what you have."}
    # The model must not invent a number: it has to be one the caller actually said.
    if heard is not None and phone not in heard and phone not in heard.replace("91", "", 1):
        return {"ok": False, "error": "The caller has not said this phone number. Ask them for it and wait for their answer."}
    # Read-back rule, enforced in code: the first write for a number is refused with the digits to read out.
    # It goes through only on a later caller turn, i.e. after the caller answered the read-back.
    readback = session.setdefault("readback", {})
    if name in WRITE_TOOLS and readback.get(phone) != "confirmed":
        if phone not in readback or turn <= readback[phone]:
            readback.setdefault(phone, turn)
            return {"ok": False, "needs_confirmation": True,
                    "instruction": f"Read the number back exactly as '{spoken(phone)}', ask if it is correct, "
                                   "and call this tool again only after the caller says yes."}
        readback[phone] = "confirmed"
    appt_id = int(args["appointment_id"]) if args.get("appointment_id") is not None else None
    if name == "book_appointment":
        return db.book(conn, int(args["slot_id"]), phone, args.get("patient_name"))
    if name == "cancel_appointment":
        return db.cancel(conn, phone, appt_id)
    if name == "reschedule_appointment":
        return db.reschedule(conn, phone, int(args["new_slot_id"]), appt_id)
    if name == "request_callback":
        return db.add_callback(conn, phone, str(args.get("reason", ""))[:200])
    return {"ok": False, "error": f"Unknown tool {name}."}
