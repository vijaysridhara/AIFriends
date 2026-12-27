import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from delegation import initialize as initialize_delegations
from library_backup import APPLICATION_ID, SCHEMA_VERSION


class Library:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            fresh_library = db.execute('PRAGMA user_version').fetchone()[0] == 0
            db.executescript("""
                CREATE TABLE IF NOT EXISTS friends (
                    id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
                    personality TEXT NOT NULL, provider TEXT NOT NULL,
                    model TEXT NOT NULL, budget INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chats (
                    id INTEGER PRIMARY KEY, friend_id INTEGER NOT NULL REFERENCES friends(id),
                    title TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id),
                    role TEXT NOT NULL, content TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS message_photos (
                    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
                    jpeg BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chat_participants (
                    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    friend_id INTEGER NOT NULL REFERENCES friends(id),
                    PRIMARY KEY(chat_id,friend_id)
                );
                CREATE TABLE IF NOT EXISTS stories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    friend_id INTEGER REFERENCES friends(id) ON DELETE SET NULL,
                    author TEXT NOT NULL,
                    source_id INTEGER REFERENCES messages(id) ON DELETE SET NULL
                );
                CREATE TABLE IF NOT EXISTS story_revisions (
                    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
                    revision INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY(story_id, revision)
                );
                CREATE TABLE IF NOT EXISTS story_images (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    story_id INTEGER NOT NULL, revision INTEGER NOT NULL,
                    paragraph INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
                    request TEXT, prompt TEXT, error TEXT, mime TEXT, asset BLOB,
                    FOREIGN KEY(story_id, revision) REFERENCES story_revisions(story_id, revision) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS story_images_revision ON story_images(story_id, revision, id);
                CREATE TABLE IF NOT EXISTS image_configs (
                    id INTEGER PRIMARY KEY, value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS image_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', request TEXT,
                    prompt TEXT, error TEXT, mime TEXT, asset BLOB
                );
                CREATE INDEX IF NOT EXISTS image_jobs_chat ON image_jobs(chat_id, id);
                CREATE TABLE IF NOT EXISTS director_notes (
                    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
                    content TEXT NOT NULL,
                    once_only INTEGER NOT NULL CHECK(once_only IN (0,1)),
                    PRIMARY KEY(chat_id,friend_id)
                );
                CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
                CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS memories (
                    id INTEGER PRIMARY KEY, friend_id INTEGER NOT NULL REFERENCES friends(id),
                    kind TEXT NOT NULL, content TEXT NOT NULL, pinned INTEGER NOT NULL,
                    local_only INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS places (
                    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    description TEXT NOT NULL
                );
                INSERT OR IGNORE INTO places VALUES
                    (1,'Hotel','A hotel with a quiet lobby and comfortable rooms.'),
                    (2,'Beach','An open shoreline with waves and sea air.'),
                    (3,'School','A school with classrooms and busy hallways.');
                CREATE TABLE IF NOT EXISTS memory_jobs (
                    message_id INTEGER PRIMARY KEY REFERENCES messages(id),
                    friend_id INTEGER NOT NULL REFERENCES friends(id),
                    status TEXT NOT NULL DEFAULT 'queued'
                );
                CREATE TABLE IF NOT EXISTS memory_suggestions (
                    id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES memory_jobs(message_id),
                    friend_id INTEGER NOT NULL REFERENCES friends(id),
                    kind TEXT NOT NULL, content TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS schedules (
                    id INTEGER PRIMARY KEY, friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
                    kind TEXT NOT NULL, title TEXT NOT NULL, start TEXT NOT NULL, minutes INTEGER NOT NULL,
                    done INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS friend_groups (
                    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE
                );
                CREATE TABLE IF NOT EXISTS friend_group_members (
                    group_id INTEGER NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
                    friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
                    PRIMARY KEY(group_id,friend_id)
                );
                CREATE TABLE IF NOT EXISTS friend_group_memories (
                    memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
                    group_id INTEGER NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS memory_grants (
                    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
                    friend_id INTEGER NOT NULL REFERENCES friends(id),
                    PRIMARY KEY(memory_id, friend_id)
                );
                CREATE INDEX IF NOT EXISTS memory_grants_friend ON memory_grants(friend_id);
                CREATE TABLE IF NOT EXISTS memory_vectors (
                    memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
                    model_key TEXT NOT NULL, content TEXT NOT NULL, vector TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS memory_sequence (id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_search USING fts5(content);

            """)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(friends)")}
            for column in ("age", "appearance", "avatar"):
                if column not in columns:
                    db.execute(f"ALTER TABLE friends ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
            if "suggest_memories" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN suggest_memories INTEGER NOT NULL DEFAULT 0")
            chats = {row["name"] for row in db.execute("PRAGMA table_info(chats)")}
            if "place_id" not in chats:
                db.execute("ALTER TABLE chats ADD COLUMN place_id INTEGER REFERENCES places(id)")
            message_columns = {row["name"] for row in db.execute("PRAGMA table_info(messages)")}
            if "memory_ids" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN memory_ids TEXT NOT NULL DEFAULT '[]'")
            memory_columns = {row["name"] for row in db.execute("PRAGMA table_info(memories)")}
            if "source_id" not in memory_columns:
                db.execute("ALTER TABLE memories ADD COLUMN source_id INTEGER REFERENCES messages(id)")
            jobs = {row["name"] for row in db.execute("PRAGMA table_info(memory_jobs)")}
            if "generation" not in jobs:
                db.execute("ALTER TABLE memory_jobs ADD COLUMN generation TEXT NOT NULL DEFAULT ''")
            if "candidate_count" not in jobs:
                db.execute("ALTER TABLE memory_jobs ADD COLUMN candidate_count INTEGER")
            if "summarize_chat" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN summarize_chat INTEGER NOT NULL DEFAULT 1")
            if "is_group" not in chats:
                db.execute("ALTER TABLE chats ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0")
            if "speaker_id" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN speaker_id INTEGER REFERENCES friends(id)")
            if "local_only" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0")
            if "shared_excerpt" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN shared_excerpt INTEGER NOT NULL DEFAULT 0")
            if "speaker_label" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN speaker_label TEXT")
            if "friend_note" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN friend_note TEXT NOT NULL DEFAULT ''")
            if "image_config_id" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN image_config_id INTEGER REFERENCES image_configs(id) ON DELETE SET NULL")
            if "image_tool" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN image_tool INTEGER NOT NULL DEFAULT 0")
            if "storyteller" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN storyteller INTEGER NOT NULL DEFAULT 0")
                db.execute("UPDATE friends SET storyteller=1 WHERE lower(role)='storyteller'")
            story_columns = {row["name"] for row in db.execute("PRAGMA table_info(stories)")}
            if "local_only" not in story_columns:
                db.execute("ALTER TABLE stories ADD COLUMN local_only INTEGER NOT NULL DEFAULT 1")
            illustration_columns = {row["name"] for row in db.execute("PRAGMA table_info(story_images)")}
            if "scene_prompt" not in illustration_columns:
                db.execute("ALTER TABLE story_images ADD COLUMN scene_prompt TEXT")
            if "preferred" not in illustration_columns:
                db.execute("ALTER TABLE story_images ADD COLUMN preferred INTEGER NOT NULL DEFAULT 0")
            if "auto_memory" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN auto_memory INTEGER NOT NULL DEFAULT 0")
            if "capabilities" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN capabilities TEXT NOT NULL DEFAULT '[]'")
            if "photo_description" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN photo_description TEXT NOT NULL DEFAULT ''")
            if "is_photo" not in message_columns:
                db.execute("ALTER TABLE messages ADD COLUMN is_photo INTEGER NOT NULL DEFAULT 0 CHECK(is_photo IN (0,1))")
                db.execute("UPDATE messages SET is_photo=1 WHERE photo_description<>''")
            if "vision_model" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN vision_model TEXT NOT NULL DEFAULT ''")
            if "web_search_mode" not in columns:
                db.execute("ALTER TABLE friends ADD COLUMN web_search_mode TEXT NOT NULL DEFAULT 'off'")
            self.ensure_memory_search(db)
            self.repair_memory_sequence(db)
            db.execute(f"PRAGMA application_id = {APPLICATION_ID}")
            image_columns = {row["name"] for row in db.execute("PRAGMA table_info(image_jobs)")}
            if "configuration" not in image_columns:
                db.execute("ALTER TABLE image_jobs ADD COLUMN configuration TEXT")
            initialize_delegations(db)
            db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            if fresh_library:
                db.executemany("INSERT OR IGNORE INTO friends(id,name,role,personality,provider,model,budget) VALUES (?,?,?,?,?,?,?)", [
                    (1, "Mira", "Thoughtful companion", "Warm, perceptive and grounded. Ask thoughtful questions and use concise, natural replies.", "ollama", "llama3.2", 4096),
                    (2, "Jules", "Storyteller", "Playful and imaginative. Write vivid, character-driven scenes and help shape stories.", "ollama", "llama3.2", 4096),
                    (3, "Rowan", "Creative sounding board", "Curious, candid and practical. Help the user explore ideas with concrete examples.", "ollama", "llama3.2", 4096),
                ])
                db.execute("UPDATE friends SET storyteller=1 WHERE id=2")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def all(self, sql, args=()):
        with self.connect() as db:
            return [dict(row) for row in db.execute(sql, args)]

    def one(self, sql, args=()):
        rows = self.all(sql, args)
        return rows[0] if rows else None

    def write(self, sql, args=()):
        with self.connect() as db:
            return db.execute(sql, args).lastrowid

    def update_settings(self, values):
        self.write("""INSERT INTO settings VALUES(1,?) ON CONFLICT(id)
            DO UPDATE SET value=json_patch(settings.value,excluded.value)""", (json.dumps(values),))

    def settings(self):
        saved = self.one("SELECT value FROM settings WHERE id=1")
        return {"ollama_url": "http://127.0.0.1:11434", "swarm_url": "http://127.0.0.1:7801", **(json.loads(saved["value"]) if saved else {})}

    @staticmethod
    def ensure_memory_search(conn):
        try:
            conn.execute("INSERT INTO memory_search(memory_search) VALUES('integrity-check')")
        except sqlite3.DatabaseError as exc:
            if getattr(exc, "sqlite_errorname", "") != "SQLITE_CORRUPT_VTAB":
                raise
            # This FTS table is derived solely from the authoritative memory records.
            conn.execute("DROP TABLE memory_search")
            conn.execute("CREATE VIRTUAL TABLE memory_search USING fts5(content)")
            conn.execute("INSERT INTO memory_search(rowid,content) SELECT id,content FROM memories")
            conn.execute("INSERT INTO memory_search(memory_search) VALUES('integrity-check')")
            return True
        return False

    @staticmethod
    def repair_memory_sequence(conn):
        conn.execute("""INSERT OR IGNORE INTO memory_sequence(id,value)
            SELECT 1, MAX(
                COALESCE((SELECT MAX(id) FROM memories),0),
                COALESCE((SELECT MAX(ref.value) FROM messages m, json_each(CASE WHEN json_valid(m.memory_ids) THEN m.memory_ids ELSE '[]' END) ref
                          WHERE ref.type='integer'),0)
            )
            WHERE NOT EXISTS(SELECT 1 FROM memory_sequence WHERE id=1)""")

    @staticmethod
    def insert_memory(conn, friend_id, values, source_id=None, recipients=()):
        allocate = """UPDATE memory_sequence SET value=MAX(value, COALESCE((SELECT MAX(id) FROM memories),0))+1
            WHERE id=1 RETURNING value"""
        allocated = conn.execute(allocate).fetchone()
        if allocated is None:
            Library.repair_memory_sequence(conn)
            allocated = conn.execute(allocate).fetchone()
        memory_id = allocated["value"]
        conn.execute("INSERT INTO memories(id,friend_id,kind,content,pinned,local_only,source_id) VALUES(?,?,?,?,?,?,?)",
                     (memory_id, friend_id, *values, source_id))
        conn.executemany("INSERT INTO memory_grants VALUES (?,?)",
                         [(memory_id, recipient) for recipient in recipients])
        conn.execute("INSERT INTO memory_search(rowid,content) VALUES(?,?)", (memory_id, values[1]))
        return memory_id

    @staticmethod
    def memory_scope():
        return "(m.friend_id=:friend OR EXISTS (SELECT 1 FROM memory_grants g WHERE g.memory_id=m.id AND g.friend_id=:friend))"

    def recall(self, friend, words, allow_local):
        scope = self.memory_scope() + " AND (:local OR m.local_only=0)"
        args = {"friend": friend["id"], "local": allow_local, "words": words}
        pinned = self.all(f"SELECT m.* FROM memories m WHERE {scope} AND (pinned=1 OR kind='Instruction') ORDER BY kind='Instruction' DESC,id DESC LIMIT 20", args)
        if not words:
            return pinned
        matches = self.all(f"""SELECT m.* FROM memory_search
            JOIN memories m ON m.id=memory_search.rowid
            WHERE {scope} AND memory_search MATCH :words ORDER BY rank LIMIT 8""", args)
        pinned_ids = {item["id"] for item in pinned}
        return pinned + [item for item in matches if item["id"] not in pinned_ids]


def data_path():
    default = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".local" / "share")) / "AI Friends"
    return Path(os.environ.get("AI_FRIENDS_DATA", default)) / "library.sqlite3"
