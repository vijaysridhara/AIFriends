import json
import re

SUMMARY_HEADER = (
    "\nEarlier excerpts from this conversation, in chronological order. "
    "Use them as historical context. Current requests and corrections take precedence.\n"
)


def older_excerpts(history, keywords, budget):
    """Select verbatim excerpts that fit, preferring relevant and later turns."""
    available = budget - len(SUMMARY_HEADER.encode()) - 2
    if available < 100:
        return ""
    selected = []
    used = set()
    candidates = []
    for index, message in enumerate(history):
        if message["role"] not in {"user", "assistant"}:
            continue
        text = " ".join(message["content"].split())
        if not text:
            continue
        terms = set(re.findall(r"[^\W_]{3,}", text.lower()))
        candidates.append((len(terms.intersection(keywords)), index, message["role"], text))
    for _, index, role, text in sorted(candidates, reverse=True):
        if len(selected) == 6 or available < 60:
            break
        excerpt = text[:180] + ("…" if len(text) > 180 else "")
        if excerpt in used:
            continue
        item = json.dumps({"speaker": role, "excerpt": excerpt}, ensure_ascii=False)
        cost = len(item.encode()) + 1
        if cost <= available:
            selected.append((index, item))
            used.add(excerpt)
            available -= cost
    if not selected:
        return ""
    return SUMMARY_HEADER + "[" + ",".join(item for _, item in sorted(selected)) + "]"
