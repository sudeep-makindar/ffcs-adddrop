#!/usr/bin/env python3
"""Pull VIT Chennai faculty ratings into the extension.

VITRATE (vitrate-z8pd.onrender.com) → data/ratings.js
    Each card: name, designation, number of ratings, 1-5 stars for Marks, Attendance,
    Teaching, Research. Pages are fetched one at a time with a pause.
vitfac (vitfac.pages.dev, also what amazecc.com shows) → data/ratings-vitfac.js
    One request to the cached /faculty list the site itself loads: W/L % from student
    reviews, lecture / DA / vibe scores (1-5), courses taught, the top tags, every tag's
    count, and the employee (ERP) number.

    python3 tools/fetch_ratings.py              # both
    python3 tools/fetch_ratings.py vitfac       # just vitfac (one request)
    python3 tools/fetch_ratings.py vitrate      # just VITRATE
"""
import base64
import html
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://vitrate-z8pd.onrender.com"
OUT = Path(__file__).resolve().parent.parent / "data" / "ratings.js"
OUT_VITFAC = Path(__file__).resolve().parent.parent / "data" / "ratings-vitfac.js"
VITFAC_API = "https://vitfac-cache.vit-fac.workers.dev/faculty"
UA = {"User-Agent": "Mozilla/5.0 (FFCS Sniper rating import; personal use)"}


def get(url, tries=6, headers=None):
    """GET with retries. 429 / 503 wait as long as the server asks (Retry-After) or back off 5, 10, 20… s;
    other errors (onrender's free tier sleeps, first hits time out) back off too. Gives up with a clear message."""
    wait = 5
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={**UA, **(headers or {})}), timeout=60) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or i == tries - 1:
                raise SystemExit(f"could not fetch {url}: HTTP {e.code} (the old data file is kept)")
            ra = e.headers.get("Retry-After") if e.headers else None
            delay = int(ra) if ra and ra.isdigit() else wait
            print(f"  {url}: HTTP {e.code}, waiting {delay}s ({i + 1}/{tries})", file=sys.stderr)
            time.sleep(min(delay, 120))
            wait = min(wait * 2, 120)
        except Exception as e:
            if i == tries - 1:
                raise SystemExit(f"could not fetch {url}: {e} (the old data file is kept)")
            print(f"  retry {url}: {e}", file=sys.stderr)
            time.sleep(wait)
            wait = min(wait * 2, 120)
    raise SystemExit(f"could not fetch {url} (the old data file is kept)")


def text(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def parse(page):
    """One card per faculty: <div class="title">NAME <span class="release_date">DESIGNATION</span>, then the rating block."""
    num = lambda v: None if v.strip().lower() == "unrated" else float(v)
    out = []
    for m in re.finditer(r'<div class="title">(.*?)<span class="release_date">(.*?)</span>(.*?)(?=<div class="title">|$)', page, flags=re.S):
        name = re.sub(r"^(Dr|Prof|Mr|Mrs|Ms|Miss)\.?\s*", "", text(m.group(1)), flags=re.I).strip()
        block = text(m.group(3))
        n = re.search(r"Total Ratings\s*:\s*(\d+)", block)
        stars = re.findall(r"(Unrated|\d+(?:\.\d+)?)\s*⭐\s*For\s+(Marks|Attendance|Teaching|Research)", block)
        if not name or not n:
            continue
        got = {k: num(v) for v, k in stars}
        out.append([name, text(m.group(2)), int(n.group(1)), got.get("Marks"), got.get("Attendance"), got.get("Teaching"), got.get("Research")])
    last = max([int(x) for x in re.findall(r'href="/all-prof/(\d+)"', page)] or [0])
    return out, last


def vitfac():
    raw = json.loads(get(VITFAC_API, headers={"Origin": "https://vitfac.pages.dev", "Referer": "https://vitfac.pages.dev/"}))
    tags = lambda lst: [t["text"] for t in (lst or [])[:3]]
    profs = []
    for f in raw["data"]["faculty"]:
        m = f.get("metrics") or {}
        lore = f.get("lore") or {}
        name = re.sub(r"^(Dr|Prof|Mr|Mrs|Ms|Miss)\.?\s*", "", f.get("name", ""), flags=re.I).strip()
        # The site's id is the employee (ERP) number in base64: an exact match for the offered list's ERP column.
        try:
            erp = base64.b64decode(f.get("id") or "").decode()
        except Exception:
            erp = ""
        counts = {t["text"]: t.get("count") or 0 for t in (lore.get("green") or []) + (lore.get("red") or []) if t.get("text")}
        profs.append([name, f.get("dept", ""), f.get("courses") or [], f.get("wPct"), f.get("reviews") or 0, f.get("wCount") or 0, f.get("lCount") or 0,
                      m.get("lecture"), m.get("da"), m.get("vibe"), tags(lore.get("green")), tags(lore.get("red")),
                      erp if erp.isdigit() else "", counts])
    data = {"source": "vitfac (vitfac.pages.dev), VIT Chennai student W/L reviews", "fetched": time.strftime("%Y-%m-%d"),
            "fields": ["name", "dept", "courses", "wPct", "reviews", "wins", "losses", "lecture", "da", "vibe", "green", "red", "erp", "tags"], "profs": profs}
    OUT_VITFAC.write_text("/* Generated by tools/fetch_ratings.py. Do not edit. */\nglobalThis.FFCS_RATINGS_VITFAC = " + json.dumps(data, ensure_ascii=False) + ";\n")
    print(f"wrote {OUT_VITFAC} · {len(profs)} faculty, {sum(1 for p in profs if p[4])} with reviews")


def main():
    which = sys.argv[1:] or ["vitfac", "vitrate"]
    if "vitfac" in which:
        vitfac()
    if "vitrate" in which:
        vitrate()


def vitrate():
    profs, last = parse(get(f"{BASE}/all-prof/0"))
    print(f"page 0: {len(profs)} faculty, last page {last}")
    for n in range(1, last + 1):
        time.sleep(0.6)
        got, _ = parse(get(f"{BASE}/all-prof/{n}"))
        profs += got
        print(f"page {n}: {len(got)}")
    seen, uniq = set(), []
    for p in profs:
        if p[0] not in seen:
            seen.add(p[0])
            uniq.append(p)
    data = {"source": "VITRATE (vitrate-z8pd.onrender.com), VIT Chennai student ratings",
            "fetched": time.strftime("%Y-%m-%d"),
            "fields": ["name", "designation", "ratings", "marks", "attendance", "teaching", "research"],
            "profs": uniq}
    OUT.write_text("/* Generated by tools/fetch_ratings.py. Do not edit. */\nglobalThis.FFCS_RATINGS = " + json.dumps(data, ensure_ascii=False) + ";\n")
    rated = sum(1 for p in uniq if p[2] > 0)
    print(f"wrote {OUT} · {len(uniq)} faculty, {rated} with ratings")


if __name__ == "__main__":
    main()
