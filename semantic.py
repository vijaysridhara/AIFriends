import json
import logging
import math
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from providers import NoRedirect


def model_key(settings):
    url = settings.get("ollama_url", "")
    model = settings.get("embedding_model", "")
    if model and urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"}:
        return json.dumps([url, model])
    return None


def embeddings(key, texts, timeout):
    url, model = json.loads(key)
    payload = json.dumps({"model": model, "input": texts}).encode()
    request = Request(url + "/api/embed", payload, {"Content-Type": "application/json"})
    with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=timeout) as response:
        vectors = json.load(response)["embeddings"]
    if len(vectors) != len(texts):
        raise ValueError("Unexpected embedding count.")
    return [normalize(vector) for vector in vectors]


def normalize(vector):
    length = math.hypot(*vector)
    if not length or not math.isfinite(length):
        raise ValueError("Invalid embedding.")
    return [value / length for value in vector]


def semantic_matches(library, settings, friend_id, query, allow_local):
    key = model_key(settings)
    if not key:
        return []
    sql = f"""SELECT m.*, v.vector FROM memories m JOIN memory_vectors v ON v.memory_id=m.id
             WHERE {library.memory_scope()} AND (:local OR m.local_only=0) AND v.model_key=:key AND v.content=m.content"""
    args = {"friend": friend_id, "local": allow_local, "key": key}
    if not library.one(sql + " LIMIT 1", args):
        return []
    try:
        query_vector, = embeddings(key, [query], timeout=2)
    except (OSError, ValueError, TypeError, KeyError):
        return []
    scores = []
    for memory in library.all(sql, args):
        vector = json.loads(memory.pop("vector"))
        if len(vector) == len(query_vector):
            score = math.fsum(a * b for a, b in zip(vector, query_vector))
            if score > 0.35:
                scores.append((score, memory))
    return [memory for _, memory in sorted(scores, key=lambda pair: pair[0], reverse=True)[:8]]


def index_batch(library, key):
    records = library.all("""
        SELECT m.id,m.content FROM memories m LEFT JOIN memory_vectors v
        ON v.memory_id=m.id AND v.model_key=? AND v.content=m.content
        WHERE v.memory_id IS NULL ORDER BY m.id LIMIT 8
    """, (key,))
    if not records:
        return
    vectors = embeddings(key, [record["content"] for record in records], timeout=30)
    with library.connect() as db:
        for record, vector in zip(records, vectors):
            db.execute("""
                INSERT OR REPLACE INTO memory_vectors(memory_id,model_key,content,vector)
                SELECT id,?,content,? FROM memories WHERE id=? AND content=?
            """, (key, json.dumps(vector), record["id"], record["content"]))


def run_indexer(library, stop):
    while not stop.wait(3):
        key = model_key(library.settings())
        if key:
            try:
                index_batch(library, key)
            except (OSError, ValueError, TypeError, KeyError):
                logging.warning("Local embedding generation unavailable; keyword recall remains available.")
                stop.wait(30)
