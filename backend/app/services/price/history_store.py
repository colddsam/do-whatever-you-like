"""
The shared price history: one dated price per product per day, kept for everyone.

With PRICE_REDIS_REST_URL/TOKEN (a free Upstash database) it survives restarts and is shared across
workers; otherwise it lives in this process's memory (bounded, lost on restart). Either way it only
holds public facts: a product's page address, name and price on a day. Nothing about who asked.

Layout in Redis: hash `ph:<key>` (date → "price|source"), string `pm:<key>` (JSON meta),
sorted set `ph:index` (key → last seen, epoch seconds) for trimming and the refresh job.
"""

import json
import logging
import threading
import time
from collections import OrderedDict
from typing import Dict, List, Optional, Tuple

import requests

from app.config.price import settings

logger = logging.getLogger(__name__)

Point = Tuple[str, float, str]  # (YYYY-MM-DD, price, source)
RANK = {"live": 3, "archive": 2, "shared": 1}


class HistoryStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._mem: "OrderedDict[str, Dict[str, str]]" = OrderedDict()
        self._meta: Dict[str, dict] = {}
        self._seen: Dict[str, float] = {}

    @property
    def shared(self) -> bool:
        return bool(settings.REDIS_REST_URL and settings.REDIS_REST_TOKEN)

    def _redis(self, *commands: list) -> Optional[list]:
        """Runs commands in one pipeline call. None when Redis is off or unreachable (we carry on without it)."""
        if not self.shared:
            return None
        try:
            r = requests.post(
                settings.REDIS_REST_URL.rstrip("/") + "/pipeline",
                headers={"Authorization": f"Bearer {settings.REDIS_REST_TOKEN}"},
                json=[list(c) for c in commands], timeout=5,
            )
            r.raise_for_status()
            return [x.get("result") for x in r.json()]
        except Exception as exc:  # noqa: BLE001 - history is a bonus; a lookup must never fail on it.
            logger.warning("price history store unavailable: %s", exc)
            return None

    @staticmethod
    def _encode(price: float, source: str) -> str:
        return f"{round(price, 2)}|{source}"

    @staticmethod
    def _decode(v: str) -> Optional[Tuple[float, str]]:
        try:
            p, _, s = str(v).partition("|")
            return float(p), (s or "shared")
        except ValueError:
            return None

    def record(self, key: str, points: List[Point], meta: Optional[dict] = None) -> None:
        """Adds points; a day already known from a better source (live > archive) is kept."""
        if not points and not meta:
            return
        now = time.time()
        existing = self.get(key, raw=True)
        fresh: Dict[str, str] = {}
        for date, price, src in points:
            if not price or price <= 0:
                continue
            old = existing.get(date)
            if old and RANK.get(old[1], 0) > RANK.get(src, 0):
                continue
            fresh[date] = self._encode(price, src)
        if self.shared:
            cmds: List[list] = []
            if fresh:
                cmds.append(["HSET", f"ph:{key}"] + [x for kv in fresh.items() for x in kv])
            if meta:
                cmds.append(["SET", f"pm:{key}", json.dumps(meta)[:4000]])
            cmds.append(["ZADD", "ph:index", str(int(now)), key])
            cmds.append(["ZREMRANGEBYRANK", "ph:index", "0", str(-settings.MAX_TRACKED_PRODUCTS - 1)])
            self._redis(*cmds)
            if len(existing) + len(fresh) > settings.MAX_POINTS_PER_PRODUCT:
                drop = sorted(set(existing) | set(fresh))[: len(existing) + len(fresh) - settings.MAX_POINTS_PER_PRODUCT]
                self._redis(["HDEL", f"ph:{key}"] + drop)
            return
        with self._lock:
            hist = self._mem.pop(key, {})
            hist.update(fresh)
            if len(hist) > settings.MAX_POINTS_PER_PRODUCT:
                for d in sorted(hist)[: len(hist) - settings.MAX_POINTS_PER_PRODUCT]:
                    hist.pop(d, None)
            self._mem[key] = hist
            if meta:
                self._meta[key] = meta
            self._seen[key] = now
            while len(self._mem) > settings.MEMORY_MAX_PRODUCTS:
                old_key, _ = self._mem.popitem(last=False)
                self._meta.pop(old_key, None)
                self._seen.pop(old_key, None)

    def get(self, key: str, raw: bool = False):
        """{date: (price, source)} when raw, else a sorted list of points."""
        if self.shared:
            res = self._redis(["HGETALL", f"ph:{key}"])
            flat = (res or [[]])[0] or []
            data = {flat[i]: flat[i + 1] for i in range(0, len(flat) - 1, 2)}
        else:
            with self._lock:
                data = dict(self._mem.get(key, {}))
        parsed = {d: dv for d, v in data.items() if (dv := self._decode(v))}
        if raw:
            return parsed
        return sorted(((d, p, s) for d, (p, s) in parsed.items()), key=lambda x: x[0])

    def stalest(self, limit: int) -> List[dict]:
        """Metadata of the products seen least recently, for the refresh job."""
        if self.shared:
            res = self._redis(["ZRANGE", "ph:index", "0", str(max(0, limit - 1))])
            keys = (res or [[]])[0] or []
            if not keys:
                return []
            metas = self._redis(*[["GET", f"pm:{k}"] for k in keys]) or []
            out = []
            for k, m in zip(keys, metas):
                try:
                    out.append(json.loads(m) | {"key": k}) if m else None
                except ValueError:
                    continue
            return out
        with self._lock:
            keys = sorted(self._seen, key=self._seen.get)[:limit]
            return [self._meta[k] | {"key": k} for k in keys if k in self._meta]


history_store = HistoryStore()
