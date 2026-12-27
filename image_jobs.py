import base64
import json
import os
import re
from urllib.error import URLError
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from providers import NoRedirect, stream_reply

MAX_ASSET = 16 * 1024 * 1024
IMAGE_TOOL = {
    "type": "function",
    "function": {
        "name": "generate_image",
        "description": "Queue one image only when the user's latest message explicitly asks you to generate, draw, or show a new image.",
        "parameters": {
            "type": "object",
            "properties": {"prompt": {"type": "string", "description": "A standalone visual scene description. Identify people by visible traits, clothing and position, and describe expressions, actions and setting."}},
            "required": ["prompt"],
            "additionalProperties": False,
        },
    },
}


IMAGE_NOUN = r"(?:image|picture|illustration|drawing|artwork|photo|photograph|portrait|sketch|render)"
IMAGE_ACTION = r"(?:generate|regenerate|create|make|render|draw|paint|show|produce)"
REQUEST_START = (
    r"^(?:@[\w .'-]+[:,]\s*)?"
    r"(?:(?:please|now)\s+|(?:can|could|would|will) you\s+|(?:i want|i'd like) you to\s+)*"
)
IMAGE_REQUEST = re.compile(
    REQUEST_START
    + rf"(?:{IMAGE_ACTION}\b\s+(?:(?:me|us)\s+)?"
      rf"(?:(?:(?:a|an|the|this|that|another|new|one|quick|simple|realistic|digital)\s+)*)"
      rf"{IMAGE_NOUN}\b|illustrate\b\s+|draw\b\s+(?:a|an)\s+)",
    re.IGNORECASE,
)
IMAGE_REQUEST_NOUN = re.compile(
    rf"^(?:please\s+)?(?:a|an|another)\s+{IMAGE_NOUN}\s+(?:of|showing)\s+",
    re.IGNORECASE,
)


def requests_image(message):
    text = " ".join(message.strip().split())
    return bool(IMAGE_REQUEST.match(text) or IMAGE_REQUEST_NOUN.match(text))


def image_tool_prompt(calls):
    for call in calls:
        function = call.get("function", {}) if isinstance(call, dict) else {}
        if not isinstance(function, dict) or function.get("name") != "generate_image":
            continue
        args = function.get("arguments")
        if not isinstance(args, dict) or set(args) != {"prompt"}:
            continue
        prompt = args["prompt"]
        if isinstance(prompt, str) and 0 < len(prompt.strip()) <= 3000:
            return prompt.strip()
    return None


def enqueue_image(conn, chat_id, config, request):
    return conn.execute("INSERT INTO image_jobs(chat_id,title,request,configuration) VALUES (?,?,?,?)",
                        (chat_id, config["title"], json.dumps({**request, "config": config}), json.dumps(config))).lastrowid


def swarm_url(value):
    url = value.strip().rstrip("/")
    parts = urlsplit(url)
    if parts.scheme not in {"https", "http"} or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("Enter a valid SwarmUI server URL.")
    return url


def config_from(data):
    config = {key: data.get(key, "").strip() for key in (
        "title", "model", "sampler", "scheduler", "vae", "prefix", "negativeprompt"
    )}
    if not config["title"] or not config["model"] or len(config["title"]) > 80:
        raise ValueError("Enter a configuration title and the exact SwarmUI model name.")
    for key, low, high, convert in (
        ("width", 64, 4096, int), ("height", 64, 4096, int), ("steps", 1, 300, int),
        ("cfgscale", 0, 100, float),
    ):
        value = convert(data[key])
        if not low <= value <= high:
            raise ValueError(f"{key} must be between {low} and {high}.")
        config[key] = value
    loras = []
    for line in data.get("loras", "").splitlines():
        if not line.strip():
            continue
        name, separator, weight = line.partition("|")
        value = float(weight) if separator else 1.0
        if not name.strip() or "," in name or not -10 <= value <= 10:
            raise ValueError("Enter LoRAs as one model per line, optionally followed by | weight.")
        loras.append([name.strip(), value])
    config["loras"] = loras
    return config


def payload_for(config, prompt):
    fields = ("model", "width", "height", "steps", "cfgscale", "sampler", "scheduler", "vae", "negativeprompt")
    params = {key: config[key] for key in fields if config.get(key) not in ("", None)}
    if config["loras"]:
        params["loras"] = ",".join(name for name, _ in config["loras"])
        params["loraweights"] = ",".join(str(weight) for _, weight in config["loras"])
    params["prompt"] = ", ".join(part for part in (config["prefix"], prompt) if part)
    return {**params, "images": 1}


class SwarmUI:
    def __init__(self, url):
        self.url = swarm_url(url)
        self.opener = build_opener(ProxyHandler({}), NoRedirect())
        token = os.getenv("SWARMUI_TOKEN")
        self.headers = {"Cookie": f"swarm_token={token}"} if token else {}

    def call(self, route, data, timeout):
        request = Request(self.url + "/API/" + route, json.dumps(data).encode(),
                          {**self.headers, "Content-Type": "application/json"})
        with self.opener.open(request, timeout=timeout) as response:
            return json.loads(response.read(MAX_ASSET * 2 + 1))

    def session(self):
        result = self.call("GetNewSession", {}, 6)
        session = result.get("session_id")
        if not isinstance(session, str) or not session:
            raise ValueError("SwarmUI could not open a session. Check its URL and credentials.")
        return session

    def catalog(self):
        params = self.call("ListT2IParams", {"session_id": self.session()}, 8)
        if params.get("error") or not isinstance(params.get("list"), list):
            raise ValueError("SwarmUI did not provide generation settings. Check the account permissions.")
        result = {"model": [], "sampler": [], "scheduler": [], "vae": [], "loras": []}
        for param in params["list"]:
            if not isinstance(param, dict) or param.get("id") not in result:
                continue
            result[param["id"]] = [
                value.split("///", 1)[0] for value in (param.get("values") or []) if isinstance(value, str)
            ]
        catalogs = params.get("models") or {}
        for key, subtype in (("model", "Stable-Diffusion"), ("vae", "VAE"), ("loras", "LoRA")):
            values = catalogs.get(subtype) or []
            if values:
                result[key] = [entry[0] if isinstance(entry, list) and entry else entry for entry in values]
        return {key: sorted({value for value in values if isinstance(value, str) and value}, key=str.casefold)
                for key, values in result.items()}

    def render(self, params):
        for attempt in range(2):
            result = self.call("GenerateText2Image", {**params, "session_id": self.session()}, 300)
            if result.get("error_id") != "invalid_session_id" or attempt:
                break
        if result.get("error") or len(result.get("images", [])) != 1:
            raise ValueError("SwarmUI did not return one image. Check the configured checkpoint and generation settings.")
        return self.image(result["images"][0])

    def image(self, path):
        if path.startswith("data:"):
            _, separator, encoded = path.partition(";base64,")
            if not separator or len(encoded) > MAX_ASSET * 2:
                raise ValueError("SwarmUI returned an invalid image.")
            data = base64.b64decode(encoded, validate=True)
        else:
            url = urljoin(self.url + "/", quote(path, safe="/:%?=&"))
            if urlsplit(url).netloc != urlsplit(self.url).netloc or urlsplit(url).scheme != urlsplit(self.url).scheme:
                raise ValueError("SwarmUI returned an image on a different server.")
            with self.opener.open(Request(url, headers=self.headers), timeout=30) as response:
                data = response.read(MAX_ASSET + 1)
        if not data or len(data) > MAX_ASSET:
            raise ValueError("The image exceeds the 16 MB limit.")
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return "image/png", data
        if data.startswith(b"\xff\xd8\xff"):
            return "image/jpeg", data
        if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
            return "image/webp", data
        raise ValueError("SwarmUI returned an unsupported image format.")


def run_image_worker(library, stop):
    prefer_story = False
    while not stop.wait(1):
        table = "story_images" if prefer_story else "image_jobs"
        with library.connect() as db:
            job = None
            for candidate in (table, "image_jobs" if prefer_story else "story_images"):
                job = db.execute(f"""UPDATE {candidate} SET status='writing prompt' WHERE id=(
                    SELECT id FROM {candidate} WHERE status='queued' ORDER BY id LIMIT 1)
                    RETURNING id,request""").fetchone()
                if job:
                    table = candidate
                    break
        prefer_story = not prefer_story
        if not job:
            continue
        try:
            request = json.loads(job["request"])
            settings = request["settings"]
            prompt = request.get("prompt")
            if prompt is None:
                prompt = "".join(stream_reply(request["friend"], settings, request["messages"])).strip()[:3000]
            if not prompt:
                raise ValueError("The text model returned an empty image prompt.")
            config = request["config"]
            params = payload_for(config, prompt)
            if request.get("random_seed"):
                params["seed"] = -1
            library.write(f"UPDATE {table} SET status='generating',prompt=? WHERE id=?", (params["prompt"], job["id"]))
            mime, image = SwarmUI(settings["swarm_url"]).render(params)
            library.write(f"UPDATE {table} SET status='completed',mime=?,asset=?,request=NULL WHERE id=?",
                          (mime, image, job["id"]))
        except (TimeoutError, URLError):
            library.write(f"UPDATE {table} SET status='interrupted',error=?,request=NULL WHERE id=?",
                          ("The model server did not respond. Check the connection before submitting another request.", job["id"]))
        except (ValueError, KeyError, TypeError, OSError) as exc:
            error = str(exc) if isinstance(exc, ValueError) else "The image job could not be completed."
            library.write(f"UPDATE {table} SET status='failed',error=?,request=NULL WHERE id=?", (error[:400], job["id"]))
