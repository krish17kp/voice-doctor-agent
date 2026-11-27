"""Run: uv run python test_db.py"""

import tempfile
import threading
from datetime import date, timedelta
from pathlib import Path

import db


def seven_callers_one_slot():
    """7 callers on separate connections grab the same slot at once: exactly one wins."""
    path = Path(tempfile.mkdtemp()) / "race.db"
    slot = db.free_slots(db.connect(path))[0]["slot_id"]
    conns = [db.connect(path) for _ in range(7)]
    start, results = threading.Barrier(7), []

    def caller(i):
        start.wait()
        results.append(db.book(conns[i], slot, f"90000000{i:02d}")["ok"])

    threads = [threading.Thread(target=caller, args=(i,)) for i in range(7)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert results.count(True) == 1, results


def main():
    conn = db.connect(":memory:")

    assert db.normalize_phone("+91 98765-43210") == "9876543210"
    assert db.normalize_phone("98765 43210") == "9876543210"
    assert db.normalize_phone("12345") is None

    kapoor = db.free_slots(conn, doctor="Dr. Kapoor")
    assert kapoor and all(s["doctor"] == "Dr. Rohan Kapoor" for s in kapoor)
    assert db.free_slots(conn, speciality="cardio")
    # what the LLM really sends: "cardiology" must find the Cardiologists (live-call bug)
    for q, spec in [("cardiology", "Cardiologist"), ("heart doctor", "Cardiologist"), ("skin", "Dermatologist"),
                    ("ENT", "ENT Specialist"), ("eye specialist", "Ophthalmologist"), ("Neurologist", "Neurologist")]:
        assert {s["speciality"] for s in db.free_slots(conn, speciality=q)} == {spec}, q

    slot = kapoor[0]["slot_id"]
    r = db.book(conn, slot, "9876543210", "Asha")
    assert r["ok"] and r["appointment"]["doctor"] == "Dr. Rohan Kapoor"
    assert not db.book(conn, slot, "9999999999")["ok"], "double booking must fail"
    assert slot not in {s["slot_id"] for s in db.free_slots(conn)}

    db.book(conn, kapoor[1]["slot_id"], "9876543210")
    r = db.cancel(conn, "9876543210")
    assert not r["ok"] and len(r["appointments"]) == 2, "ambiguous cancel must ask"
    assert db.cancel(conn, "9876543210", r["appointments"][0]["id"])["ok"]
    assert db.cancel(conn, "9876543210")["ok"]
    assert not db.cancel(conn, "9876543210")["ok"]
    assert db.book(conn, slot, "9999999999")["ok"], "cancelled slot is free again"

    # reschedule moves the one booking; target must be free
    free = db.free_slots(conn)
    r = db.reschedule(conn, "9999999999", free[0]["slot_id"])
    assert r["ok"] and len(db.list_appointments(conn, "9999999999")) == 1
    taken = db.book(conn, free[1]["slot_id"], "8888888888")["appointment"]
    assert not db.reschedule(conn, "9999999999", free[1]["slot_id"])["ok"], "can't move onto a taken slot"
    assert taken

    # date rules the agent reads out
    today = date.today()
    assert db.date_problem(str(today - timedelta(days=1))) == "That date has already passed."
    assert "days ahead" in db.date_problem(str(today + timedelta(days=30)))
    sunday = today + timedelta(days=(6 - today.weekday()) % 7)
    assert db.date_problem(str(sunday)) == "The clinic is closed on Sundays."
    assert db.date_problem("next tuesday") is not None

    # read-back guard: first write is refused with the digits; same turn stays refused; next turn goes through
    import agent
    s, slot2 = {}, db.free_slots(conn)[0]["slot_id"]
    first = agent.run_tool(conn, "book_appointment", {"slot_id": slot2, "phone": "7000000001"}, s, turn=3)
    assert first.get("needs_confirmation") and "seven zero zero zero zero, zero zero zero zero one" in first["instruction"]
    assert agent.run_tool(conn, "book_appointment", {"slot_id": slot2, "phone": "7000000001"}, s, turn=3).get("needs_confirmation")
    assert agent.run_tool(conn, "book_appointment", {"slot_id": slot2, "phone": "7000000001"}, s, turn=4)["ok"]

    # empty day -> real nearest slots, so the agent never guesses alternatives
    r = agent.run_tool(conn, "check_doctor_availability", {"speciality": "cardiology", "date": str(sunday)}, {}, 1)
    assert not r["slots"] and r["nearest_open"] and "Sundays" in r["note"]

    seven_callers_one_slot()
    print("ok")


if __name__ == "__main__":
    main()
