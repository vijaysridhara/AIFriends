import json
from pathlib import Path

VERSION_PATH = Path(__file__).resolve().with_name("version.json")
PARTS = ("major", "minor", "revision", "build")


def read_version():
    data = json.loads(VERSION_PATH.read_text(encoding="utf-8-sig"))
    if set(data) != set(PARTS) or any(type(data[key]) is not int or data[key] < 0 for key in PARTS):
        raise ValueError("version.json must have four nonnegative integer version components.")
    return data


def version_text(data):
    return ".".join(str(data[key]) for key in PARTS)


def next_version(data, bump=None):
    result = dict(data)
    if bump:
        index = PARTS.index(bump)
        result[bump] += 1
        for key in PARTS[index + 1:3]:
            result[key] = 0
    result["build"] += 1
    return result


def version_json(data):
    return json.dumps({key: data[key] for key in PARTS}, indent=2) + "\n"
