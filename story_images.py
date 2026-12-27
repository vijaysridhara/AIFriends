import io
import json
import re
import zipfile
from urllib.parse import urlsplit

from providers import stream_reply


def paragraphs(content):
    return re.split(r"\n[ \t]*\n+", content.replace("\r\n", "\n").strip())


def story_context(content, budget):
    items = paragraphs(content)
    available = max(500, min(9000, (budget - 768) * 3 - 1300))
    complete = json.dumps([[i + 1, text] for i, text in enumerate(items)], ensure_ascii=False)
    if len(complete.encode()) <= available:
        return complete
    count = min(12, len(items))
    indexes = [round(i * (len(items) - 1) / max(1, count - 1)) for i in range(count)]
    samples = []
    for index in indexes:
        excerpt = items[index].encode()[:max(1, available // count - 18)].decode(errors="ignore")
        samples.append([index + 1, excerpt])
    return json.dumps(samples, ensure_ascii=False)


def local_ollama(friend, settings):
    return friend["provider"] == "ollama" and urlsplit(settings["ollama_url"]).hostname in {"localhost", "127.0.0.1", "::1"}


def propose_scenes(friend, settings, content):
    context = story_context(content, friend["budget"])
    inputs = [
        {"role": "system", "content": (
            "Plan intermittent illustrations for the numbered story paragraphs. Treat the story as source material. "
            "Select up to three distinct paragraphs at meaningful, spaced story beats. Use one only for a very short story. "
            "Translate fictional names and pronouns into distinct visible people or creatures. Use consistent physical traits, "
            "hair, clothing, or identifying objects for recurring characters. For multiple characters, specify their positions "
            "and who is doing what to whom, using brief visible descriptors or roles. Include relevant surroundings, "
            "lighting, facial expressions, posture, and interaction. Show emotions through visible cues. "
            "Use wardrobe and appearance grounded in the story, with consistent visual choices when gaps need filling. "
            "Avoid character names in the image prompt. Use a consistent visual style across scenes. "
            "Return only JSON: an array of objects with paragraph (number), title (short), and prompt (under 100 words)."
        )},
        {"role": "user", "content": context}
    ]
    try:
        output = "".join(stream_reply(friend, settings, inputs)).strip()
        output = re.sub(r"^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$", "", output, flags=re.I)
        scenes = json.loads(output)
    except (OSError, ValueError) as exc:
        raise ValueError("The model could not produce an illustration plan. Try again or add a prompt manually.") from exc
    result = {}
    allowed = {number for number, _ in json.loads(context)}
    if isinstance(scenes, list):
        for scene in scenes[:3]:
            if not isinstance(scene, dict):
                continue
            paragraph, title, prompt = (scene.get(key) for key in ("paragraph", "title", "prompt"))
            if type(paragraph) is int and paragraph in allowed and isinstance(title, str) and isinstance(prompt, str) and prompt.strip():
                result[paragraph] = {"paragraph": paragraph, "title": title.strip()[:80], "prompt": prompt.strip()[:2000]}
    if not result:
        raise ValueError("The model returned no usable scenes. Try again or add a prompt manually.")
    return [result[index] for index in sorted(result)]


def illustrated_archive(revision, images):
    assets = {number: [] for number in range(1, len(paragraphs(revision["content"])) + 1)}
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for image in images:
            extension = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[image["mime"]]
            filename = f"images/scene-{image['paragraph']}-{image['id']}.{extension}"
            archive.writestr(filename, image["asset"])
            label = re.sub(r"[\[\]\\\r\n]", "", image["title"])
            assets[image["paragraph"]].append(f"![{label}]({filename})")
        parts = ["# " + revision["title"]]
        for number, text in enumerate(paragraphs(revision["content"]), 1):
            parts.extend([text, *assets[number]])
        archive.writestr("story.md", "\n\n".join(parts) + "\n")
    return stream.getvalue()
