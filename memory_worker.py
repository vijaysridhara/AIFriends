import ipaddress
import json
import logging
import re
from urllib.parse import urlsplit

from providers import stream_reply

KINDS = ("Fact", "Event", "Secret", "Instruction", "Preference")
SCHEMA = {
    "type": "array",
    "maxItems": 5,
    "items": {
        "type": "object",
        "properties": {"kind": {"enum": list(KINDS)}, "content": {"type": "string"}},
        "required": ["kind", "content"],
        "additionalProperties": False,
    },
}


def next_job(library):
    return library.one("""
        SELECT j.message_id, j.generation, m.chat_id, m.content, f.*
        FROM memory_jobs j JOIN messages m ON m.id=j.message_id
        JOIN friends f ON f.id=j.friend_id
        WHERE j.status='queued' AND f.suggest_memories=1 AND f.provider='ollama' ORDER BY j.message_id LIMIT 1
    """)


def extract(library, job):
    settings = library.settings()
    host = urlsplit(settings["ollama_url"]).hostname
    if not host or not ipaddress.ip_address("127.0.0.1" if host == "localhost" else host).is_loopback:
        raise ValueError("Memory suggestions require local Ollama.")
    history = library.all("""
        SELECT role, substr(content,1,300) AS content FROM messages
        WHERE chat_id=? AND id<? ORDER BY id DESC LIMIT 3
    """, (job["chat_id"], job["message_id"]))
    source = job["content"]
    source = source[:4000]
    inputs = [
        {"role": "system", "content": (
            "Extract durable facts about the user. A birthday month and a favorite food are durable profile facts. "
            "Record stated details even without an explicit request to remember. "
            "Output only records grounded in the latest user message."
        )},
        {"role": "user", "content": json.dumps({"earlier": history[::-1], "latest": source}, ensure_ascii=False)},
    ]
    result = json.loads("".join(stream_reply({**job, "provider": "ollama"}, settings, inputs, schema=SCHEMA)))
    if not isinstance(result, list) or len(result) > 5:
        raise ValueError("Invalid extraction response.")
    candidates = set()
    for item in result:
        if not isinstance(item, dict) or item.get("kind") not in KINDS or not isinstance(item.get("content"), str):
            raise ValueError("Invalid memory candidate.")
        content = item["content"].strip()
        if not 0 < len(content) <= 1500:
            raise ValueError("Invalid memory candidate length.")
        candidates.add((item["kind"], content))
    with library.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        job_state = db.execute("""SELECT f.auto_memory FROM memory_jobs j JOIN friends f ON f.id=j.friend_id
            WHERE j.message_id=? AND j.generation=? AND j.status='queued' AND f.suggest_memories=1
            AND f.provider='ollama'""", (job["message_id"], job["generation"])).fetchone()
        if not job_state:
            return
        previous = {row["content"].casefold() for row in db.execute("""SELECT content FROM memories WHERE friend_id=?
            UNION ALL SELECT content FROM memory_suggestions WHERE friend_id=?""", (job["id"],job["id"]))}
        explicitly_private = bool(re.search(
            r"\b(?:secret|confidential|between us|keep (?:this|it) private|don.t tell (?:anyone|anybody))\b",
            source, re.IGNORECASE
        ))
        private_source = explicitly_private or any(kind == "Secret" for kind, _ in candidates)
        for kind, content in sorted(candidates):
            if explicitly_private and kind != "Instruction":
                kind = "Secret"
            if content.casefold() in previous:
                continue
            if job_state["auto_memory"] and not private_source and kind in {"Fact", "Event", "Preference"}:
                library.insert_memory(db, job["id"], (kind, content, False, True), job["message_id"])
                previous.add(content.casefold())
                continue
            db.execute("""
                INSERT INTO memory_suggestions(message_id,friend_id,kind,content)
                SELECT ?,id,?,? FROM friends WHERE id=? AND suggest_memories=1
                AND EXISTS (SELECT 1 FROM memory_jobs WHERE message_id=? AND generation=? AND status='queued')
                AND NOT EXISTS (SELECT 1 FROM memories WHERE friend_id=? AND content=? COLLATE NOCASE)
                AND NOT EXISTS (SELECT 1 FROM memory_suggestions WHERE friend_id=? AND content=? COLLATE NOCASE)
            """, (job["message_id"], kind, content, job["id"], job["message_id"], job["generation"], job["id"], content, job["id"], content))
        db.execute("""UPDATE memory_jobs SET status=CASE
            WHEN EXISTS(SELECT 1 FROM friends WHERE id=? AND suggest_memories=1) THEN 'done' ELSE 'queued' END, candidate_count=?
            WHERE message_id=? AND generation=?""", (job["id"], len(candidates), job["message_id"], job["generation"]))


def run_worker(library, stop):
    while not stop.wait(2):
        job = next_job(library)
        if job is None:
            continue
        try:
            extract(library, job)
        except Exception:
            logging.warning("Memory extraction failed for message %s", job["message_id"])
            library.write("UPDATE memory_jobs SET status='failed' WHERE message_id=? AND generation=?", (job["message_id"], job["generation"]))
