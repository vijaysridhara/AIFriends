import json
import os
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener, urlopen


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def list_ollama_models(settings):
    url = settings["ollama_url"].rstrip("/") + "/api/tags"
    with build_opener(ProxyHandler({}), NoRedirect()).open(url, timeout=4) as response:
        models = json.load(response)["models"]
    if not isinstance(models, list):
        raise ValueError("Unexpected Ollama model list.")
    names = {item.get("model") or item.get("name") for item in models if isinstance(item, dict)}
    return sorted((name for name in names if isinstance(name, str) and name), key=str.casefold)


def stream_reply(friend, settings, messages, schema=None, tools=None, on_tool_call=None, keep_alive=None, think=None, num_predict=768):
    if friend["provider"] == "ollama":
        url = settings["ollama_url"].rstrip("/") + "/api/chat"
        headers = {}
        payload = {"model": friend["model"], "messages": messages, "stream": True,
                   "options": {"num_ctx": friend["budget"], "num_predict": num_predict}}
        if schema is not None:
            payload["format"] = schema
            payload["options"]["temperature"] = 0
        if think is not None:
            payload["think"] = think
        if keep_alive is not None:
            payload["keep_alive"] = keep_alive
        if tools:
            payload["tools"] = tools
        parser = lambda response: ollama_tokens(response, on_tool_call)
    else:
        key = os.getenv("OPENAI_API_KEY")
        if not key:
            raise ValueError("Set OPENAI_API_KEY before starting AI Friends.")
        url = "https://api.openai.com/v1/responses"
        headers = {"Authorization": f"Bearer {key}"}
        payload = {"model": friend["model"], "input": messages, "stream": True,
                   "max_output_tokens": 768, "store": False}
        parser = openai_tokens

    request = Request(url, json.dumps(payload).encode(), {"Content-Type": "application/json", **headers})
    open_request = build_opener(ProxyHandler({}), NoRedirect()).open if urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"} else urlopen
    with open_request(request, timeout=120) as response:
        yield from parser(response)


def ollama_tokens(response, on_tool_call=None):
    for line in response:
        item = json.loads(line)
        if item.get("error"):
            raise ValueError(item["error"])
        message = item.get("message", {})
        if on_tool_call:
            for call in message.get("tool_calls") or []:
                on_tool_call(call)
        if content := message.get("content"):
            yield content
        if item.get("done"):
            return
    raise ValueError("Ollama stopped before finishing its reply.")


def openai_tokens(response):
    for line in response:
        if not line.startswith(b"data: "):
            continue
        item = json.loads(line[6:])
        if item["type"] in {"response.output_text.delta", "response.refusal.delta"}:
            yield item["delta"]
        elif item["type"] == "response.completed":
            return
        elif item["type"] in {"error", "response.failed", "response.incomplete"}:
            raise ValueError("OpenAI could not complete the reply. Check the model and account settings.")
    raise ValueError("OpenAI stopped before finishing its reply.")
