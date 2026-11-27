"""SQLite store for doctors, slots and appointments.

Rules live in the schema, not app code: a slot can have at most one active booking
(partial unique index), so double-booking fails at the DB even across processes.
"""

import re
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path

DB_PATH = Path(__file__).with_name("clinic.db")

DOCTORS = [
    ("Dr. Ananya Mehta", "General Physician"),
    ("Dr. Rohan Kapoor", "Cardiologist"),
    ("Dr. Priya Nair", "Dermatologist"),
    ("Dr. Vikram Shah", "Orthopedic"),
    ("Dr. Sara Iyer", "Pediatrician"),
    ("Dr. Arjun Rao", "General Physician"),
    ("Dr. Nikhil Bose", "Cardiologist"),
    ("Dr. Kavita Menon", "Gynecologist"),
    ("Dr. Sameer Joshi", "ENT Specialist"),
    ("Dr. Neha Gupta", "Ophthalmologist"),
    ("Dr. Farhan Qureshi", "Dentist"),
    ("Dr. Meera Pillai", "Psychiatrist"),
    ("Dr. Aditya Verma", "Neurologist"),
    ("Dr. Ritu Banerjee", "Gastroenterologist"),
    ("Dr. Karan Malhotra", "Endocrinologist"),
    ("Dr. Sunita Reddy", "Pulmonologist"),
    ("Dr. Imran Sheikh", "Urologist"),
]
# What callers (and the LLM) actually say -> speciality. Matched as word prefixes, so
# "cardiology", "cardiologist" and "heart doctor" all find the Cardiologists.
SPECIALITIES = {
    "General Physician": ["general", "physician", "gp", "family", "fever"],
    "Cardiologist": ["cardi", "heart"],
    "Dermatologist": ["derma", "skin", "hair", "acne"],
    "Orthopedic": ["ortho", "bone", "joint", "fracture", "back"],
    "Pediatrician": ["pediat", "paediat", "child", "kid", "baby", "infant"],
    "Gynecologist": ["gyn", "obstet", "women", "pregnan"],
    "ENT Specialist": ["ent", "ear", "nose", "throat", "sinus"],
    "Ophthalmologist": ["ophthal", "eye", "vision"],
    "Dentist": ["dent", "teeth", "tooth"],
    "Psychiatrist": ["psych", "mental", "anxiety", "depress"],
    "Neurologist": ["neuro", "brain", "nerve", "migraine"],
    "Gastroenterologist": ["gastro", "stomach", "digest", "liver"],
    "Endocrinologist": ["endocrin", "diabet", "thyroid", "hormone", "sugar"],
    "Pulmonologist": ["pulmo", "lung", "breath", "asthma"],
    "Urologist": ["uro", "bladder", "urine", "kidney"],
}
SLOT_HOURS = ["10:00", "11:00", "12:00", "15:00", "16:00", "17:00"]
SLOT_DAYS = 7

SCHEMA = """
CREATE TABLE IF NOT EXISTS doctors (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, speciality TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY, doctor_id INTEGER NOT NULL REFERENCES doctors(id),
    start TEXT NOT NULL, UNIQUE (doctor_id, start));
CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY, slot_id INTEGER NOT NULL REFERENCES slots(id),
    phone TEXT NOT NULL, patient_name TEXT,
    status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE UNIQUE INDEX IF NOT EXISTS one_booking_per_slot
    ON appointments(slot_id) WHERE status = 'booked';
CREATE TABLE IF NOT EXISTS callbacks (
    id INTEGER PRIMARY KEY, phone TEXT NOT NULL, reason TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS logins (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS resets (
    user_id INTEGER PRIMARY KEY REFERENCES users(id), code TEXT NOT NULL, expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS calls (
    id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, duration_s INTEGER NOT NULL,
    phone TEXT, outcome TEXT NOT NULL, summary TEXT);
"""

FREE_SLOTS = """
SELECT s.id AS slot_id, s.start, d.id AS doctor_id, d.name AS doctor, d.speciality
FROM slots s JOIN doctors d ON d.id = s.doctor_id
WHERE s.start > :now
  AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status = 'booked')
"""

APPOINTMENTS = """
SELECT a.id, a.phone, a.patient_name, a.status, a.created_at,
       s.start, d.name AS doctor, d.speciality
FROM appointments a JOIN slots s ON s.id = a.slot_id JOIN doctors d ON d.id = s.doctor_id
"""


def connect(path=DB_PATH) -> sqlite3.Connection:
    # ponytail: one connection shared by API routes and bot tools; safe because every caller
    # is an async handler on the same event loop. Use a pool if work moves to threads.
    conn = sqlite3.connect(path, check_same_thread=False, timeout=5)  # wait, don't fail, if another writer holds the lock
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")  # readers never block the writer
    conn.executescript(SCHEMA)
    _seed(conn)
    return conn


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M")


def _seed(conn):
    # ponytail: tops up slots for the next SLOT_DAYS on every start; fine for mock data,
    # a real clinic would own its own calendar.
    conn.executemany(  # adds any doctor missing by name, so older DBs pick up new doctors
        "INSERT INTO doctors (name, speciality) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM doctors WHERE name = ?)",
        [(n, sp, n) for n, sp in DOCTORS])
    days = [date.today() + timedelta(days=i) for i in range(SLOT_DAYS)]
    conn.executemany(
        "INSERT OR IGNORE INTO slots (doctor_id, start) VALUES (?, ?)",
        [(d, f"{day}T{h}") for (d,) in conn.execute("SELECT id FROM doctors").fetchall()
         for day in days if day.weekday() != 6 for h in SLOT_HOURS],
    )
    conn.commit()


def date_problem(day: str) -> str | None:
    """Why a requested date can't have slots, in words the agent can say. None if it's fine."""
    try:
        d = date.fromisoformat(day)
    except ValueError:
        return "Use a date like 2026-12-01."
    if d < date.today():
        return "That date has already passed."
    if d >= date.today() + timedelta(days=SLOT_DAYS):
        return f"We only book up to {SLOT_DAYS} days ahead."
    if d.weekday() == 6:
        return "The clinic is closed on Sundays."
    return None


def normalize_phone(raw: str) -> str | None:
    """Spoken numbers arrive as '98765 43210', '+91-98765-43210', etc. Keep 10 digits."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    return digits if len(digits) == 10 else None


def _rows(cur) -> list[dict]:
    return [dict(r) for r in cur]


def list_doctors(conn) -> list[dict]:
    doctors = _rows(conn.execute("SELECT * FROM doctors ORDER BY id"))
    free = free_slots(conn)
    for d in doctors:
        d["slots"] = [s for s in free if s["doctor_id"] == d["id"]]
    return doctors


def free_slots(conn, doctor=None, speciality=None, day=None) -> list[dict]:
    sql, args = FREE_SLOTS, {"now": _now()}
    if doctor:
        # Match on surname too: callers say "Dr. Kapoor", not "Dr. Rohan Kapoor".
        name = re.sub(r"^\s*dr\.?\s*", "", doctor, flags=re.I).strip()
        sql += " AND d.name LIKE :doctor"
        args["doctor"] = f"%{name}%"
    if day:
        sql += " AND s.start LIKE :day"
        args["day"] = f"{day}%"
    rows = _rows(conn.execute(sql + " ORDER BY s.start, d.id", args))
    if speciality:
        wanted = specialities_for(speciality)
        rows = [r for r in rows if r["speciality"] in wanted]
    return rows


def specialities_for(query: str) -> set[str]:
    words = re.findall(r"[a-z]+", query.lower())
    return {spec for spec, stems in SPECIALITIES.items()
            if spec.lower() == query.strip().lower() or any(w.startswith(st) for w in words for st in stems)}


def list_appointments(conn, phone=None) -> list[dict]:
    if phone:
        return _rows(conn.execute(
            APPOINTMENTS + " WHERE a.phone = ? AND a.status = 'booked' ORDER BY s.start", (phone,)))
    return _rows(conn.execute(APPOINTMENTS + " ORDER BY a.id DESC"))


def book(conn, slot_id: int, phone: str, patient_name: str | None = None) -> dict:
    if not conn.execute(FREE_SLOTS + " AND s.id = :id", {"now": _now(), "id": slot_id}).fetchone():
        return {"ok": False, "error": "That slot is not available any more."}
    try:
        cur = conn.execute(
            "INSERT INTO appointments (slot_id, phone, patient_name) VALUES (?, ?, ?)", (slot_id, phone, patient_name))
        conn.commit()
    except sqlite3.IntegrityError:  # another caller won the same slot between our check and insert
        conn.rollback()
        return {"ok": False, "error": "That slot was just taken."}
    return {"ok": True, "appointment": _get(conn, cur.lastrowid)}


def _pick(conn, phone, appointment_id):
    """The one active appointment the caller means, or an error dict the agent can act on."""
    active = list_appointments(conn, phone)
    if appointment_id is not None:
        active = [a for a in active if a["id"] == appointment_id]
    if not active:
        return None, {"ok": False, "error": "No active appointment found for this phone number."}
    if len(active) > 1:
        return None, {"ok": False, "error": "Multiple appointments; ask which one.", "appointments": active}
    return active[0], None


def cancel(conn, phone: str, appointment_id: int | None = None) -> dict:
    appt, err = _pick(conn, phone, appointment_id)
    if err:
        return err
    conn.execute("UPDATE appointments SET status = 'cancelled' WHERE id = ?", (appt["id"],))
    conn.commit()
    return {"ok": True, "appointment": _get(conn, appt["id"])}


def reschedule(conn, phone: str, new_slot_id: int, appointment_id: int | None = None) -> dict:
    """Move a booking in one UPDATE: the caller never ends up with zero or two appointments."""
    appt, err = _pick(conn, phone, appointment_id)
    if err:
        return err
    if not conn.execute(FREE_SLOTS + " AND s.id = :id", {"now": _now(), "id": new_slot_id}).fetchone():
        return {"ok": False, "error": "That new slot is not available."}
    try:
        conn.execute("UPDATE appointments SET slot_id = ? WHERE id = ?", (new_slot_id, appt["id"]))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        return {"ok": False, "error": "That new slot was just taken."}
    return {"ok": True, "appointment": _get(conn, appt["id"]), "previous_start": appt["start"]}


def add_callback(conn, phone: str, reason: str) -> dict:
    conn.execute("INSERT INTO callbacks (phone, reason) VALUES (?, ?)", (phone, reason))
    conn.commit()
    return {"ok": True}


def list_callbacks(conn) -> list[dict]:
    return _rows(conn.execute("SELECT * FROM callbacks ORDER BY id DESC"))


def add_call(conn, started_at: str, duration_s: int, phone, outcome: str, summary) -> None:
    conn.execute("INSERT INTO calls (started_at, duration_s, phone, outcome, summary) VALUES (?, ?, ?, ?, ?)",
                 (started_at, duration_s, phone, outcome, summary))
    conn.commit()


def list_calls(conn) -> list[dict]:
    return _rows(conn.execute("SELECT * FROM calls ORDER BY id DESC LIMIT 50"))


def _get(conn, appointment_id: int) -> dict:
    return dict(conn.execute(APPOINTMENTS + " WHERE a.id = ?", (appointment_id,)).fetchone())


# ---- Staff accounts: salted scrypt hashes, random session tokens, 15-minute reset codes ----

import hashlib, hmac, secrets


def _hash(pw: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    return salt.hex() + ":" + hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1).hex()


def _check(pw: str, stored: str) -> bool:
    salt, _ = stored.split(":")
    return hmac.compare_digest(_hash(pw, bytes.fromhex(salt)), stored)


def _user(row) -> dict:
    return {"id": row["id"], "name": row["name"], "email": row["email"], "role": row["role"]}


def _session(conn, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO sessions (token, user_id) VALUES (?, ?)", (token, user_id))
    conn.commit()
    return token


def signup(conn, name: str, email: str, password: str, role: str) -> dict:
    email = email.strip().lower()
    if len(password) < 8:
        return {"ok": False, "error": "Password needs at least 8 characters."}
    try:
        cur = conn.execute("INSERT INTO users (name, email, pw_hash, role) VALUES (?, ?, ?, ?)",
                           (name.strip(), email, _hash(password), role))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        return {"ok": False, "error": "An account with this email already exists."}
    row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"ok": True, "token": _session(conn, row["id"]), "user": _user(row)}


def login(conn, email: str, password: str) -> dict:
    row = conn.execute("SELECT * FROM users WHERE email = ?", (email.strip().lower(),)).fetchone()
    if not row or not _check(password, row["pw_hash"]):
        return {"ok": False, "error": "Wrong email or password."}
    conn.execute("INSERT INTO logins (user_id) VALUES (?)", (row["id"],))
    return {"ok": True, "token": _session(conn, row["id"]), "user": _user(row)}


def user_for(conn, token: str | None) -> dict | None:
    row = token and conn.execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?", (token,)).fetchone()
    return _user(row) if row else None


def logout(conn, token: str) -> None:
    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
    conn.commit()


def start_reset(conn, email: str) -> str | None:
    row = conn.execute("SELECT id FROM users WHERE email = ?", (email.strip().lower(),)).fetchone()
    if not row:
        return None
    code = f"{secrets.randbelow(10**6):06d}"
    expires = (datetime.now() + timedelta(minutes=15)).isoformat(timespec="seconds")
    conn.execute("INSERT OR REPLACE INTO resets (user_id, code, expires) VALUES (?, ?, ?)", (row["id"], code, expires))
    conn.commit()
    return code


def finish_reset(conn, email: str, code: str, password: str) -> dict:
    if len(password) < 8:
        return {"ok": False, "error": "Password needs at least 8 characters."}
    row = conn.execute("SELECT r.user_id, r.code, r.expires FROM resets r JOIN users u ON u.id = r.user_id "
                       "WHERE u.email = ?", (email.strip().lower(),)).fetchone()
    if not row or not hmac.compare_digest(row["code"], code.strip()) or row["expires"] < datetime.now().isoformat():
        return {"ok": False, "error": "That code is wrong or has expired."}
    conn.execute("UPDATE users SET pw_hash = ? WHERE id = ?", (_hash(password), row["user_id"]))
    conn.execute("DELETE FROM resets WHERE user_id = ?", (row["user_id"],))
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (row["user_id"],))  # old logins stop working
    conn.commit()
    return {"ok": True}


# Demo logins for reviewers, shown on the sign-in page. Created once if missing.
DEMO_USERS = [("Clinic Admin", "admin@citycare.in", "admin1234", "admin")]  # front-desk users sign up themselves


def seed_demo_users(conn) -> None:
    for name, email, pw, role in DEMO_USERS:
        if not conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
            conn.execute("INSERT INTO users (name, email, pw_hash, role) VALUES (?, ?, ?, ?)", (name, email, _hash(pw), role))
    conn.commit()


def list_users(conn) -> list[dict]:
    """Who registered and when, for the admin Users page. Newest first."""
    return _rows(conn.execute("""
        SELECT u.id, u.name, u.email, u.role, u.created_at AS registered_at,
               (SELECT max(at) FROM logins l WHERE l.user_id = u.id) AS last_login,
               (SELECT count(*) FROM logins l WHERE l.user_id = u.id) AS logins
        FROM users u ORDER BY u.id DESC"""))
