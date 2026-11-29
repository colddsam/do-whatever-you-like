"""
Product search on the shops themselves (no paid search API): each shop with a results reader is
searched in parallel; every other shop in the country gets a ready-made search link.
"""

import html as htmllib
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from typing import List
from urllib.parse import urljoin, urlparse

from app.config.price import settings
from app.services.price.extract import _loads, clean_text, currency_from_text, is_bot_wall, parse_amount
from app.services.price.net import fetch_page
from app.services.price.stores import search_link

logger = logging.getLogger(__name__)


def _amazon(page: str, base: str, store: dict) -> List[dict]:
    out = []
    blocks = re.split(r'(?=<div[^>]+data-component-type="s-search-result")', page)[1:]
    for b in blocks:
        b = b[:20000]
        m = re.search(r'data-asin="([A-Z0-9]{10})"', b)
        if not m:
            continue
        title = re.search(r'<h2[^>]*aria-label="([^"]+)"', b) or re.search(r"<h2[^>]*>.*?<span[^>]*>(.*?)</span>", b, re.S)
        price = re.search(r'<span class="a-price"[^>]*>\s*<span class="a-offscreen">([^<]+)', b)
        img = re.search(r'class="s-image"[^>]*src="([^"]+)"', b) or re.search(r'src="([^"]+)"[^>]*class="s-image"', b)
        t = clean_text(title.group(1)) if title else None
        if not t:
            continue
        raw = price.group(1) if price else None
        out.append({"title": re.sub(r"^Sponsored Ad - ", "", t), "url": f"{base}/dp/{m.group(1)}", "price": parse_amount(raw, store["currency"]) if raw else None,
                    "currency": currency_from_text(raw) or store["currency"], "image": img.group(1) if img else None})
    return out


def _flipkart(page: str, base: str, store: dict) -> List[dict]:
    # Inline SVG icons make up most of each card; without them a card's name, image and price sit close together.
    page = re.sub(r"<svg.*?</svg>", "", page, flags=re.S)
    links = list(re.finditer(r'href="(/[^"]+/p/(itm[a-z0-9]+)[^"]*)"', page))
    out, seen = [], set()
    for i, m in enumerate(links):
        itm = m.group(2)
        if itm in seen:
            continue
        seen.add(itm)
        nxt = next((n.start() for n in links[i + 1:] if n.group(2) != itm), m.start() + 8000)
        card = page[max(0, m.start() - 600): nxt]
        title = re.search(r'title="([^"]{6,})"', card) or re.search(r'alt="([^"]{6,})"', card)
        price = re.search(r"₹\s?([\d,]+)", card)
        img = re.search(r'src="(https://rukminim[^"]+)"', card)
        href = htmllib.unescape(m.group(1))
        pid = re.search(r"[?&]pid=([A-Z0-9]+)", href)
        url = urljoin(base, href.split("?")[0]) + (f"?pid={pid.group(1)}" if pid else "")
        slug = href.split("/p/")[0].strip("/").replace("-", " ")
        out.append({"title": clean_text(title.group(1)) if title else slug.title(), "url": url,
                    "price": parse_amount(price.group(1), "INR") if price else None, "currency": "INR", "image": img.group(1) if img else None})
    return out


def _walmart(page: str, base: str, store: dict) -> List[dict]:
    m = re.search(r'<script[^>]+id="__NEXT_DATA__"[^>]*>(.*?)</script>', page, re.S)
    data = _loads(m.group(1)) if m else None
    try:
        stacks = data["props"]["pageProps"]["initialData"]["searchResult"]["itemStacks"]  # type: ignore[index]
    except (KeyError, TypeError):
        return []
    out = []
    for stack in stacks or []:
        for it in stack.get("items") or []:
            if not isinstance(it, dict) or not it.get("name") or not it.get("canonicalUrl"):
                continue
            info = it.get("priceInfo") or {}
            price = info.get("linePrice") or info.get("itemPrice") or it.get("price")
            img = (it.get("imageInfo") or {}).get("thumbnailUrl") or it.get("image")
            out.append({"title": clean_text(it["name"]), "url": urljoin(base, it["canonicalUrl"].split("?")[0]), "price": parse_amount(price, "USD"), "image": img})
    return out


PARSERS = {"amazon": _amazon, "flipkart": _flipkart, "walmart": _walmart}


def _search_one(store: dict, query: str) -> List[dict]:
    url = search_link(store, query)
    if not url:
        return []
    try:
        status, final, page = fetch_page(url, timeout=settings.SEARCH_TIMEOUT)
    except Exception as exc:  # noqa: BLE001 - one shop failing never fails the search.
        logger.info("price search %s failed: %s", store["id"], exc)
        return []
    if is_bot_wall(page, status):
        return []
    p = urlparse(final)
    try:
        items = PARSERS[store["parser"]](page, f"{p.scheme}://{p.netloc}", store)
    except Exception as exc:  # noqa: BLE001
        logger.info("price search parse %s failed: %s", store["id"], exc)
        return []
    out = []
    for it in items[: settings.SEARCH_MAX_RESULTS]:
        out.append({"currency": store["currency"]} | it | {"store": store["id"], "store_name": store["name"]})
    return out


def search(query: str, stores: List[dict]) -> List[dict]:
    readable = [s for s in stores if s.get("parser") in PARSERS][:3]
    if not readable:
        return []
    with ThreadPoolExecutor(len(readable)) as ex:
        groups = list(ex.map(lambda s: _search_one(s, query), readable))
    # Shops pad results with sponsored, unrelated items: keep the ones whose names match the search,
    # best first, interleaving shops at each level so the first screen isn't all one store.
    terms = _terms(query)
    scored = [[(_match(it["title"], terms), i, it) for i, it in enumerate(g)] for g in groups]
    best = max((sc for g in scored for sc, _, _ in g), default=0)
    floor = 0.6 if best >= 0.6 else 0
    merged = [x for g in scored for x in g if x[0] >= floor]
    merged.sort(key=lambda x: (-round(x[0], 1), x[1]))
    return [it for _, _, it in merged][: settings.SEARCH_MAX_RESULTS * 2]


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower())


def _terms(query: str) -> List[str]:
    # A dashed model code is one term ("wh-1000xm5" → "wh1000xm5"), not three loose pieces.
    out = []
    for w in query.lower().split():
        squashed = re.sub(r"[^a-z0-9]", "", w)
        if "-" in w and any(c.isdigit() for c in squashed) and any(c.isalpha() for c in squashed):
            out.append(squashed)
        else:
            out += [t for t in _norm(w).split() if len(t) >= 2 or t.isdigit()]
    return out


def _match(title: str, terms: List[str]) -> float:
    """Share of the search words found in a result's name ("wh-1000xm5" matches "WH1000XM5" too)."""
    if not terms:
        return 1.0
    t = _norm(title)
    squashed = t.replace(" ", "")
    def hit(w: str) -> bool:
        if f" {w} " in f" {t} ":
            return True
        # Model codes match with or without their dashes (wh-1000xm5 = WH1000XM5); plain words and numbers must match whole.
        return any(c.isdigit() for c in w) and any(c.isalpha() for c in w) and w in squashed

    return sum(1 for w in terms if hit(w)) / len(terms)
