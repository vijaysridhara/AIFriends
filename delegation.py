from contextlib import closing
import re
import sqlite3

from photo_reader import local_model

TURN_LIMIT = 6
DECISION = re.compile(r"(?im)^Decision:[ \t]*(ACCEPT|DECLINE|CONTINUE)[ \t]*$")


def initialize(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS delegations(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            initiator INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
            recipient INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
            task TEXT NOT NULL, excerpt TEXT NOT NULL,
            local_only INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
            memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS active_delegation ON delegations(chat_id) WHERE status='active';
        CREATE TABLE IF NOT EXISTS delegation_turns(
            delegation_id INTEGER NOT NULL REFERENCES delegations(id) ON DELETE CASCADE,
            turn INTEGER NOT NULL, speaker TEXT NOT NULL, content TEXT NOT NULL,
            PRIMARY KEY(delegation_id,turn)
        );
        CREATE TABLE IF NOT EXISTS delegation_notes(
            delegation_id INTEGER NOT NULL REFERENCES delegations(id) ON DELETE CASCADE,
            friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
            content TEXT NOT NULL, PRIMARY KEY(delegation_id,friend_id)
        );
    """)


def active(db, chat_id):
    return db.one("SELECT id FROM delegations WHERE chat_id=? AND status='active'", (chat_id,))


def snapshot(db, chat_id):
    with db.connect() as conn:
        conn.execute("BEGIN")
        row = conn.execute("""SELECT d.*, a.name AS initiator_name, b.name AS recipient_name
            FROM delegations d JOIN friends a ON a.id=d.initiator JOIN friends b ON b.id=d.recipient
            WHERE d.chat_id=? ORDER BY d.id DESC LIMIT 1""", (chat_id,)).fetchone()
        if not row:
            return None
        return {**dict(row), "turns": [dict(turn) for turn in turns(conn, row["id"])],
                "notes": {note["friend_id"]: note["content"] for note in conn.execute(
                    "SELECT friend_id,content FROM delegation_notes WHERE delegation_id=?", (row["id"],))}}


def turns(conn, delegation_id):
    return conn.execute("SELECT * FROM delegation_turns WHERE delegation_id=? ORDER BY turn",
                        (delegation_id,)).fetchall()


def is_local(friend, settings):
    return friend["provider"] == "ollama" and local_model(friend["model"], settings)


def start(db, chat_id, data):
    task, excerpt = data["task"].strip(), data.get("excerpt", "").strip()
    if not 0 < len(task) <= 1200 or len(excerpt) > 1200:
        raise ValueError("Enter a task and optional excerpt of up to 1200 characters each.")
    chat = db.one("SELECT * FROM chats WHERE id=? AND is_group=0", (chat_id,))
    if not chat:
        raise ValueError("Start a discussion from a one-to-one conversation.")
    a = db.one("SELECT * FROM friends WHERE id=?", (chat["friend_id"],))
    b = db.one("SELECT * FROM friends WHERE id=?", (int(data["recipient_id"]),))
    if not b or a["id"] == b["id"]:
        raise ValueError("Choose a different friend.")
    restricted = bool(data.get("local_only") or db.one(
        "SELECT 1 FROM messages WHERE chat_id=? AND local_only=1 LIMIT 1", (chat_id,)))
    settings = db.settings()
    if restricted and not all(is_local(friend, settings) for friend in (a, b)):
        raise ValueError("An on-device discussion requires two local Ollama friends.")
    with db.connect() as conn:
        conn.execute("INSERT INTO delegations(chat_id,initiator,recipient,task,excerpt,local_only) VALUES(?,?,?,?,?,?)",
                     (chat_id, a["id"], b["id"], task, excerpt, restricted))


def finish(db, conn, row, status):
    friends = dict(conn.execute("SELECT id,name FROM friends WHERE id IN (?,?)",
                                (row["initiator"], row["recipient"])))
    a, b = friends[row["initiator"]], friends[row["recipient"]]
    outcome = {"agreed": f"{b} agreed to the task.", "declined": f"{b} declined the task.",
               "limit": "The turn limit was reached without a decision.",
               "stopped": "The user stopped the discussion before a decision.",
               "failed": "The discussion ended due to a model error before a decision."}[status]
    history = turns(conn, row["id"])
    excerpts = "\n".join(f"{turn['speaker']}: {turn['content'][:220]}" for turn in history)
    content = f"{a} discussed this task with {b} at the user's request: {row['task']}\n{outcome}\n{excerpts}".strip()
    memory_id = db.insert_memory(conn, row["initiator"], ("Event", content[:3000], False, bool(row["local_only"])),
                                 recipients=(row["recipient"],))
    conn.execute("DELETE FROM delegation_notes WHERE delegation_id=?", (row["id"],))
    conn.execute("UPDATE delegations SET status=?,memory_id=? WHERE id=?", (status, memory_id, row["id"]))


def control(db, chat_id, data):
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM delegations WHERE id=? AND chat_id=?",
                           (int(data["id"]), chat_id)).fetchone()
        if not row or row["status"] != "active":
            raise ValueError("This discussion has already ended.")
        if data["action"] == "stop":
            finish(db, conn, row, "stopped")
        elif data["action"] == "note":
            friend_id, content = int(data["friend_id"]), data["content"].strip()
            if friend_id not in (row["initiator"], row["recipient"]) or len(content) > 600:
                raise ValueError("Choose a participant and enter up to 600 characters.")
            conn.execute("""INSERT INTO delegation_notes VALUES (?,?,?)
                ON CONFLICT(delegation_id,friend_id) DO UPDATE SET content=excluded.content""",
                         (row["id"], friend_id, content))
        else:
            raise ValueError("Unknown discussion action.")


def generate_turn(db, discussion, context, stream):
    key = discussion["id"]
    history = discussion["turns"]
    is_recipient = len(history) % 2 == 1
    friend_id = discussion["recipient"] if is_recipient else discussion["initiator"]
    friend = db.one("SELECT * FROM friends WHERE id=?", (friend_id,))
    if not friend:
        return
    other = discussion["initiator_name"] if is_recipient else discussion["recipient_name"]
    note = discussion["notes"].get(friend_id)
    settings = db.settings()
    status, reply = "active", ""
    try:
        if discussion["local_only"] and not is_local(friend, settings):
            raise ValueError("This discussion requires a local Ollama model.")
        instruction = (
            f"Speak directly to {other} in a short conversation between two AI Friends. "
            "Address the assigned task as yourself. Do not speak for the other friend or claim to have performed an external action. "
            + ("Respond with your position. End your reply with exactly one line: Decision: ACCEPT, "
               "Decision: DECLINE, or Decision: CONTINUE. Only accept or decline if you have decided."
               if is_recipient else "Try to persuade the other friend. Ask for their decision.")
        )
        prompt = f"Assigned task: {discussion['task']}"
        if discussion["excerpt"]:
            prompt += f"\nUser-provided context: {discussion['excerpt']}"
        # Keep the task in every turn, even when older dialogue is trimmed.
        previous = [{"role": "user", "content": f"{turn['speaker']}: {turn['content']}"}
                    for turn in history]
        previous.append({"role": "user", "content": prompt})
        messages, _ = context(db, friend, previous, False, recall=False, extra_instruction=instruction,
                              director_note={"content": note} if note else None)
        parts = []
        with closing(stream(friend, settings, messages, num_predict=256)) as tokens:
            for index, part in enumerate(tokens):
                if index % 16 == 0 and not db.one("SELECT 1 FROM delegations WHERE id=? AND status='active'", (key,)):
                    return
                parts.append(part)
        response = "".join(parts).strip()
        marker = DECISION.fullmatch(response.splitlines()[-1]) if is_recipient and response else None
        reply = "\n".join(response.splitlines()[:-1]).strip() if marker else response
        if not reply:
            raise ValueError("Empty discussion reply.")
        decision = marker[1].upper() if marker else "CONTINUE"
        status = {"ACCEPT": "agreed", "DECLINE": "declined"}.get(decision, "active")
        if status == "active" and len(history) + 1 == TURN_LIMIT:
            status = "limit"
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as exc:
        print(f"Discussion {key} model error ({type(exc).__name__}).", flush=True)
        status = "failed"
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM delegations WHERE id=? AND status='active'", (key,)).fetchone()
        if not row:
            return
        if reply:
            conn.execute("INSERT INTO delegation_turns VALUES(?,?,?,?)", (key, len(history) + 1, friend["name"], reply))
            conn.execute("DELETE FROM delegation_notes WHERE delegation_id=? AND friend_id=? AND content=?",
                         (key, friend_id, note))
        if status != "active":
            finish(db, conn, row, status)


def worker(db, stop, context, stream):
    while not stop.is_set():
        try:
            row = db.one("SELECT chat_id FROM delegations WHERE status='active' ORDER BY id LIMIT 1")
            if row:
                discussion = snapshot(db, row["chat_id"])
                if discussion and discussion["status"] == "active":
                    generate_turn(db, discussion, context, stream)
                    continue
        except sqlite3.Error as exc:
            print(f"Discussion storage error: {exc}", flush=True)
        stop.wait(0.5)
