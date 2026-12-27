import argparse
import os
import platform
import sqlite3
import sys
import zipfile
from pathlib import Path
from tempfile import NamedTemporaryFile

from app_version import VERSION_PATH, next_version, read_version, version_json, version_text

ROOT = Path(__file__).resolve().parent
APP_MODULES = (
    "app.py", "app_version.py", "conversation_summary.py", "delegation.py", "friend_tools.py", "image_jobs.py", "library_backup.py",
    "memory_worker.py", "photo_reader.py", "providers.py", "semantic.py", "storage.py", "story_images.py",
)
UNUSED_LIBRARIES = {"idlelib", "site-packages", "test", "tkinter", "turtledemo", "ensurepip", "venv"}


def build(output, release):
    if sys.platform != "win32" or sys.implementation.name != "cpython":
        raise SystemExit("Build the Windows ZIP with a standard Windows CPython installation.")
    if sqlite3.sqlite_version_info < (3, 35):
        raise SystemExit("The bundled Python must support SQLite RETURNING.")
    with sqlite3.connect(":memory:") as probe:
        probe.execute("CREATE VIRTUAL TABLE search_probe USING fts5(content)")
    home = Path(sys.base_prefix)
    version = f"{sys.version_info.major}{sys.version_info.minor}"
    core_files = [home / "python.exe", home / f"python{version}.dll", home / "python3.dll", home / "LICENSE.txt"]
    if any(not file.is_file() for file in core_files) or not (home / "Lib").is_dir() or not (home / "DLLs").is_dir():
        raise SystemExit("This build requires a standard Windows Python installation with its Lib and DLLs directories.")

    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix=".zip", delete=False) as temporary:
        pending = Path(temporary.name)
    try:
        with zipfile.ZipFile(pending, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as package:
            for file in (*core_files, *sorted(home.glob("vcruntime*.dll"))):
                package.write(file, f"runtime/{file.name}")
            for file in sorted((home / "DLLs").iterdir()):
                if file.is_file() and file.suffix in {".pyd", ".dll"} and not file.name.startswith(("_test", "_tkinter")):
                    if file.name not in {"tcl86t.dll", "tk86t.dll"}:
                        package.write(file, f"runtime/DLLs/{file.name}")
            for file in sorted((home / "Lib").rglob("*")):
                relative = file.relative_to(home / "Lib")
                if (relative.parts[0] in UNUSED_LIBRARIES or "__pycache__" in relative.parts
                        or not file.is_file() or file.suffix in {".pyc", ".pyo"}):
                    continue
                package.write(file, f"runtime/Lib/{relative.as_posix()}")
            package.writestr(f"runtime/python{version}._pth", "Lib\nDLLs\n../app\n")
            for name in APP_MODULES:
                package.write(ROOT / name, "app/" + name)
            for name in ("index.html", "app.js", "style.css"):
                package.write(ROOT / "web" / name, "app/web/" + name)
            logo = ROOT / "web" / "vs-life-academy.png"
            if logo.is_file():
                package.write(logo, "app/web/vs-life-academy.png")
            package.write(ROOT / "README.md", "README.md")
            number = version_text(release)
            metadata = version_json(release)
            package.writestr("version.json", metadata)
            package.writestr("app/version.json", metadata)
            package.writestr("ABOUT.txt", (
                f"AI Friends {number}\r\n"
                "Developed by Vijay Sridhara for VS Life Academy.\r\n"
                f"Major: {release['major']}  Minor: {release['minor']}  "
                f"Revision: {release['revision']}  Build: {release['build']}\r\n"
                "Portable Windows package. Open About in the app to confirm the running version.\r\n"
            ))
            package.writestr("Start AI Friends.cmd", (
                '@echo off\r\n"%~dp0runtime\\python.exe" -m app --desktop-window %*\r\n'
                'if errorlevel 1 pause\r\n'
            ))
            package.writestr("START HERE.txt", (
                f"AI Friends {number}\r\n\r\n"
                "Extract this ZIP and open Start AI Friends.cmd. It opens a dedicated Microsoft Edge window.\r\n"
                "Close the AI Friends window to stop the server and close the launcher console.\r\n"
                "Use Connection settings to connect your own Ollama or SwarmUI.\r\n"
                "Set OPENAI_API_KEY in your environment before launch if you use OpenAI.\r\n"
                "The data library is stored in %LOCALAPPDATA%\\AI Friends.\r\n"
                "Use Connection settings > Backup and restore to move an existing library.\r\n"
            ))
        os.replace(pending, output)
    finally:
        pending.unlink(missing_ok=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Create a portable Windows ZIP for AI Friends.")
    arch = platform.machine().lower()
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / f"AI-Friends-Windows-{arch}.zip")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--bump", choices=("major", "minor", "revision"))
    mode.add_argument("--current-version", action="store_true",
                      help="Reproduce the current release without incrementing its build number.")
    args = parser.parse_args()
    current = read_version()
    release = current if args.current_version else next_version(current, args.bump)
    output = build(args.output, release)
    if release != current:
        with NamedTemporaryFile("w", encoding="utf-8", dir=ROOT, delete=False) as file:
            staged_version = Path(file.name)
            file.write(version_json(release))
        try:
            os.replace(staged_version, VERSION_PATH)
        finally:
            staged_version.unlink(missing_ok=True)
    print(f"AI Friends {version_text(release)}: {output}")
