"""
Past prices from the Internet Archive's Wayback Machine (free, no key, years deep).

The CDX index lists every capture of a product page; we keep at most one a month (denser for the
last year), then read the price out of each archived copy with the same extractor used for live
pages. The index takes 10-30 s and each copy 3-30 s, so the browser asks for a few copies at a
time and the chart fills in as they arrive. Archived pages never change, so their prices are cached.
"""

import logging
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

import requests

from app.config.price import settings
from app.exceptions.price import PriceUpstreamError
from app.services.price.extract import extract_product, is_bot_wall
from app.services.price.net import API_HEADERS, fetch_page, get_json

logger = logging.getLogger(__name__)

CDX = "https://web.archive.org/cdx/search/cdx"
ASIN_RE = re.compile(r"/(?:dp|gp/product|gp/aw/d|product)/([A-Z0-9]{10})(?:[/?]|$)", re.I)


class _Lru:
    def __init__(self, size: int, ttl: Optional[int] = None) -> None:
        self.size, self.ttl = size, ttl
        self.data: "OrderedDict[object, Tuple[float, object]]" = OrderedDict()
        self.lock = threading.Lock()

    def get(self, k):
        with self.lock:
            hit = self.data.get(k)
            if not hit or (self.ttl and time.time() - hit[0] > self.ttl):
                return None
            self.data.move_to_end(k)
            return hit[1]

    def put(self, k, v) -> None:
        with self.lock:
            self.data[k] = (time.time(), v)
            self.data.move_to_end(k)
            while len(self.data) > self.size:
                self.data.popitem(last=False)


_index_cache = _Lru(500, ttl=6 * 3600)
_snapshot_cache = _Lru(8000)


def variants(canonical: str) -> List[str]:
    """The URL prefixes a product's captures may sit under."""
    p = urlparse(canonical)
    host = (p.hostname or "").lower()
    bare = host[4:] if host.startswith("www.") else host
    m = ASIN_RE.search(p.path)
    if bare.startswith("amazon.") and m:
        asin = m.group(1).upper()
        return [f"{h}/{path}/{asin}" for h in (f"www.{bare}", bare) for path in ("dp", "gp/product")]
    path = p.path.rstrip("/") or "/"
    return [f"{host}{path}"] + ([f"{bare}{path}"] if bare != host else [f"www.{host}{path}"])


def _query(prefix: str, since: str) -> List[List[str]]:
    params = {
        "url": prefix, "matchType": "prefix", "output": "json", "fl": "timestamp,original", "filter": "statuscode:200",
        "collapse": "timestamp:8", "from": since, "limit": "2000",
    }
    started = time.time()
    try:
        rows = get_json(CDX, params=params, timeout=settings.ARCHIVE_INDEX_TIMEOUT)
    except requests.HTTPError:
        # The index often answers "Temporarily Offline" (503) in a few seconds and then works: one quick retry,
        # but only when there's still time for it inside the 60 s a request may take.
        if time.time() - started > 10:
            raise
        time.sleep(1.5)
        rows = get_json(CDX, params=params, timeout=settings.ARCHIVE_INDEX_TIMEOUT)
    return [r for r in (rows or [])[1:] if isinstance(r, list) and len(r) >= 2]


def _sample(rows: List[List[str]]) -> List[Dict[str, str]]:
    """
    One capture a week for the last four months (new products only have recent history, and recent
    prices matter most), then one a month for the rest of the year; older months are thinned to fit.
    The latest capture in each period is kept.
    """
    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=2)).strftime("%Y%m%d")
    weekly_from = (now - timedelta(days=120)).strftime("%Y%m%d")
    buckets: Dict[str, List[str]] = {}
    for ts, orig in rows:
        if not re.fullmatch(r"\d{14}", ts) or ts[:8] >= cutoff:
            continue
        if ts[:8] >= weekly_from:
            y, w, _ = datetime.strptime(ts[:8], "%Y%m%d").isocalendar()
            key = f"{y}W{w:02d}"
        else:
            key = ts[:6]
        cur = buckets.get(key)
        if not cur or ts > cur[0]:
            buckets[key] = [ts, orig]
    ordered = sorted(buckets.values(), key=lambda v: v[0], reverse=True)
    year_ago = (now - timedelta(days=365)).strftime("%Y%m%d")
    recent = [v for v in ordered if v[0][:8] >= year_ago]
    older = [v for v in ordered if v[0][:8] < year_ago]
    room = max(0, settings.ARCHIVE_MAX_SNAPSHOTS - len(recent))
    if len(older) > room:
        step = len(older) / room if room else 0
        older = [older[int(i * step)] for i in range(room)] if room else []
    return [{"timestamp": ts, "original": orig} for ts, orig in (recent + older)[: settings.ARCHIVE_MAX_SNAPSHOTS]]


def _target_dates() -> List[str]:
    """Monthly for the last year, quarterly for three more, then yearly: about 28 dates."""
    now = datetime.now(timezone.utc)
    out = []
    for back in list(range(1, 13)) + list(range(15, 49, 3)) + list(range(60, 12 * settings.ARCHIVE_YEARS + 1, 12)):
        y, m = divmod(now.year * 12 + now.month - 1 - back, 12)
        out.append(f"{y}{m + 1:02d}15")
    return out


def _closest(prefix: str, date: str) -> Optional[List[str]]:
    data = get_json("https://archive.org/wayback/available", params={"url": prefix, "timestamp": date}, timeout=12)
    snap = ((data or {}).get("archived_snapshots") or {}).get("closest") if isinstance(data, dict) else None
    if not snap or str(snap.get("status")) != "200" or not snap.get("available"):
        return None
    m = re.search(r"/web/(\d{14})/(.+)$", snap.get("url", ""))
    return [m.group(1), m.group(2)] if m else None


def _closest_captures(prefixes: List[str]) -> List[List[str]]:
    """The archive's availability API, one date at a time (each answer is the capture nearest that date)."""
    jobs = [(p, d) for d in _target_dates() for p in prefixes[:1]]
    rows: List[List[str]] = []
    deadline = time.time() + 22
    with ThreadPoolExecutor(6) as ex:
        futures = [ex.submit(_closest, p, d) for p, d in jobs]
        for f in futures:
            try:
                r = f.result(timeout=max(0.1, deadline - time.time()))
            except Exception:  # noqa: BLE001 - a slow date is skipped, not fatal.
                continue
            if r:
                rows.append(r)
    return rows


def index(canonical: str, extra: Optional[List[str]] = None) -> Tuple[List[Dict[str, str]], int]:
    """(sampled snapshots newest first, total captures found)."""
    own = (urlparse(canonical).hostname or "").removeprefix("www.")
    prefixes = variants(canonical)
    for u in extra or []:
        p = urlparse(u)
        # Only other spellings of this product on the same shop (Amazon's "/Product-Name/dp/ASIN").
        if (p.hostname or "").removeprefix("www.") == own and p.path.rstrip("/") and "/clp/" not in p.path:
            pre = f"{p.hostname}{p.path.rstrip('/')}"
            if pre not in prefixes:
                prefixes.append(pre)
    prefixes = prefixes[:6]
    cache_key = tuple(prefixes)
    cached = _index_cache.get(cache_key)
    if cached is not None:
        return cached
    since = str(datetime.now(timezone.utc).year - settings.ARCHIVE_YEARS)
    rows: List[List[str]] = []
    errors = 0
    with ThreadPoolExecutor(len(prefixes)) as ex:
        futures = [ex.submit(_query, v, since) for v in prefixes]
        for f in futures:
            try:
                rows += f.result()
            except Exception as exc:  # noqa: BLE001 - one slow variant shouldn't sink the others.
                errors += 1
                logger.info("archive index failed: %s", exc)
    if errors == len(prefixes):
        # The index is often overloaded ("Temporarily Offline") while single lookups still work.
        rows = _closest_captures(prefixes[:2])
        if not rows:
            raise PriceUpstreamError("The Internet Archive is slow right now. Try loading the history again in a minute.")
    seen, unique = set(), []
    for ts, orig in rows:
        if ts not in seen:
            seen.add(ts)
            unique.append([ts, orig])
    result = (_sample(unique), len(unique))
    _index_cache.put(cache_key, result)
    return result


def _price_at(ts: str, original: str, store_id: str, currency: Optional[str]) -> Optional[Tuple[float, Optional[str]]]:
    key = (ts, original)
    hit = _snapshot_cache.get(key)
    if hit is not None:
        return hit or None
    status, _, page = fetch_page(f"https://web.archive.org/web/{ts}id_/{original}", timeout=settings.ARCHIVE_SNAPSHOT_TIMEOUT, headers=API_HEADERS)
    if status == 429:
        raise PriceUpstreamError("busy")
    result: object = False
    if status == 200 and not is_bot_wall(page, status):
        data = extract_product(page, store_id, currency)
        if data.get("price"):
            result = (float(data["price"]), data.get("currency"))
    _snapshot_cache.put(key, result)
    return result or None


def prices(snapshots: List[Dict[str, str]], store_id: str, currency: Optional[str], reference: Optional[float]) -> Dict[str, object]:
    points, dropped, busy = [], 0, False
    with ThreadPoolExecutor(min(settings.ARCHIVE_BATCH, len(snapshots)) or 1) as ex:
        futures = {ex.submit(_price_at, s["timestamp"], s["original"], store_id, currency): s for s in snapshots}
        for f, s in futures.items():
            try:
                res = f.result()
            except PriceUpstreamError as exc:
                busy = busy or exc.detail == "busy"
                continue
            except Exception as exc:  # noqa: BLE001
                logger.info("archive snapshot %s failed: %s", s["timestamp"], exc)
                continue
            if not res:
                continue
            price, cur = res
            # Another currency, or a price far from today's, is a different variant or a misread.
            if (currency and cur and cur != currency) or (reference and not (reference * 0.2 <= price <= reference * 5)):
                dropped += 1
                continue
            ts = s["timestamp"]
            points.append({"date": f"{ts[:4]}-{ts[4:6]}-{ts[6:8]}", "price": price, "source": "archive"})
    points.sort(key=lambda p: p["date"])
    return {"points": points, "checked": len(snapshots), "dropped": dropped, "busy": busy}
