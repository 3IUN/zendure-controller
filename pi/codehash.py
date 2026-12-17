#!/usr/bin/env python3
"""sha256-noconfig-v1 — exakt wie Surfer's .github/scripts/build_manifest.py.
Nutzung: python3 codehash.py <jsfile>   → druckt hex-Hash (oder nichts bei Fehler).
Konsistent mit esp32-setup.py _code_hash (verifiziert beim Upstream-Fetch).
"""
import sys, hashlib, re

CONFIG_PLACEHOLDER = "let CONFIG = __CONFIG__;"
RE_CONFIG_START = re.compile(r"\blet\s+CONFIG\s*=\s*\{")


def config_block_offsets(text):
    m = RE_CONFIG_START.search(text)
    if not m:
        return None
    i = m.end() - 1  # oeffnende {
    depth = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "\"'":
            i += 1
            while i < n and text[i] != c:
                if text[i] == "\\":
                    i += 1
                i += 1
            i += 1
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                if end < n and text[end] == ";":
                    end += 1
                return m.start(), end
        i += 1
    return None


def code_hash(text):
    if text.startswith("\ufeff"):
        text = text[1:]
    t = text.replace("\r\n", "\n").replace("\r", "\n").rstrip()
    rng = config_block_offsets(t)
    if rng is None:
        return None
    t = t[:rng[0]] + CONFIG_PLACEHOLDER + t[rng[1]:]
    return hashlib.sha256(t.encode("utf-8")).hexdigest()


if __name__ == "__main__":
    data = open(sys.argv[1], encoding="utf-8").read()
    h = code_hash(data)
    if h:
        print(h)
    else:
        sys.exit(1)