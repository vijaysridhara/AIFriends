import datetime
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile

APPLICATION_ID = 0x41494652  # AIFR
SCHEMA_VERSION = 26
MAX_BACKUP_BYTES = 1024 ** 3


def pending_restore(path):
    return path.with_name("restore-pending.sqlite3")


def readonly(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)


def snapshot(source, destination):
    with closing(readonly(source)) as source_db, closing(sqlite3.connect(destination)) as backup:
        source_db.backup(backup, pages=256)


def validate_backup(path):
    try:
        with closing(readonly(path)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            app_id = db.execute("PRAGMA application_id").fetchone()[0]
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if app_id != APPLICATION_ID or not 1 <= version <= SCHEMA_VERSION:
                raise ValueError("Choose a backup from a compatible version of AI Friends.")
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"friends", "chats", "messages", "memories", "settings"} <= tables:
                raise ValueError("The backup is missing required library data.")
            if db.execute("PRAGMA quick_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("The backup did not pass the database integrity check.")
    except sqlite3.DatabaseError as exc:
        raise ValueError("The selected file is not a readable AI Friends backup.") from exc


def stage_restore(path, stream, size):
    if not 0 < size <= MAX_BACKUP_BYTES:
        raise ValueError("Choose an AI Friends backup file up to 1 GB.")
    temp_path = None
    try:
        with NamedTemporaryFile(dir=path.parent, suffix=".sqlite3", delete=False) as output:
            temp_path = Path(output.name)
            remaining = size
            while remaining:
                chunk = stream.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError("The backup upload was incomplete.")
                output.write(chunk)
                remaining -= len(chunk)
        validate_backup(temp_path)
        os.replace(temp_path, pending_restore(path))
    finally:
        if temp_path:
            temp_path.unlink(missing_ok=True)


def apply_restore(path):
    pending = pending_restore(path)
    if not pending.is_file():
        return None
    validate_backup(pending)
    safety = None
    if path.is_file():
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        with NamedTemporaryFile(dir=path.parent, prefix=f"pre-restore-{stamp}-", suffix=".sqlite3", delete=False) as output:
            safety = Path(output.name)
        try:
            snapshot(path, safety)
        except (sqlite3.Error, OSError):
            safety.unlink(missing_ok=True)
            raise
    os.replace(pending, path)
    return safety
