"""
Price history & buy-time checker (/tools/price-history).

stores.py knows the shops and where they sell, extract.py reads a product from HTML, net.py fetches
public pages safely, archive.py reads past prices from the Wayback Machine, search.py searches shops,
history_store.py keeps the shared dated prices. The buy / wait advice is worked out in the browser
(frontend/src/lib/price-tracker.ts) so it updates live as archived prices arrive.
"""

import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from app.config.price import settings
from app.exceptions.price import InvalidPriceInputError, PriceProcessingError, PriceUpstreamError
from app.services.price import archive
from app.services.price.extract import extract_product, is_bot_wall, page_links
from app.services.price.history_store import history_store
from app.services.price.net import get_json, fetch_page, validate_public_url
from app.services.price.search import search as search_shops
from app.services.price.stores import COUNTRIES, STORES, UNIQUE_CURRENCY, public_store, search_link, store_for, stores_in

logger = logging.getLogger(__name__)

# Query parameters that only track the visit; dropping them makes one product one key.
TRACKING = re.compile(r"^(utm_.*|ref|ref_|tag|psc|th|smid|spLa|sprefix|crid|keywords|qid|sr|dib|dib_tag|content-id|pf_rd_.*|pd_rd_.*|_encoding|"
                      r"gclid|fbclid|msclkid|mc_.*|igshid|si|srsltid|otracker|otracker1|lid|marketplace|store|ssid|iid|ppt|ppn|fm|affid|affExtParam\d|cmpid|"
                      r"athcpid|athpgid|athznid|athena|clickid|irclickid|wmlspartner|sourceid|veh|adid|campaign|source|spm|scm|aff_.*|_ga|_gl)$", re.I)
ASIN_RE = re.compile(r"/(?:dp|gp/product|gp/aw/d|product|exec/obidos/asin)/([A-Z0-9]{10})(?:[/?]|$)", re.I)
FLIPKART_RE = re.compile(r"/p/(itm[a-z0-9]+)", re.I)
WALMART_RE = re.compile(r"/ip/(?:[^/]+/)?(\d+)")


BRAND_CASE = {w.lower(): w for w in ("iPhone", "iPad", "AirPods", "MacBook", "iMac", "PlayStation", "OnePlus", "iQOO", "boAt", "LG", "HP", "TV", "OLED", "QLED", "5G", "SSD", "USB")}


class PriceService:
    def __init__(self) -> None:
        self._fx: Dict[str, Tuple[float, dict]] = {}
        self._fx_lock = threading.Lock()

    # ---------- Input ----------

    @staticmethod
    def validate_country(country: str) -> Optional[str]:
        cc = (country or "").strip().upper()
        return cc if cc in COUNTRIES else None

    @staticmethod
    def validate_query(query: str) -> str:
        q = re.sub(r"\s+", " ", (query or "").strip())
        if len(q) < 2:
            raise InvalidPriceInputError("Type what you're looking for, e.g. “iPhone 16 128GB”.")
        if q.lower().startswith(("http://", "https://", "www.")):
            raise InvalidPriceInputError("That's a link: paste it in the link box to check its price history.")
        return q[:200]

    @staticmethod
    def canonical(url: str) -> Tuple[str, str, dict]:
        """(canonical URL, product key, store) — one product, one key, whatever link it was shared with."""
        p = urlparse(url)
        host = (p.hostname or "").lower()
        store = store_for(host, p.path)
        bare = host[4:] if host.startswith("www.") else host
        if store["id"].startswith("amazon-"):
            m = ASIN_RE.search(p.path)
            if m:
                asin = m.group(1).upper()
                return f"https://www.{bare}/dp/{asin}", f"{store['id']}:{asin}", store
        if store["id"] == "flipkart":
            m = FLIPKART_RE.search(p.path)
            if m:
                pid = dict(parse_qsl(p.query)).get("pid", "")
                q = f"?pid={pid}" if pid else ""
                return f"https://www.flipkart.com{p.path.split('?')[0]}{q}", f"flipkart:{m.group(1)}{(':' + pid) if pid else ''}", store
        if store["id"] == "walmart":
            m = WALMART_RE.search(p.path)
            if m:
                return f"https://www.walmart.com/ip/{m.group(1)}", f"walmart:{m.group(1)}", store
        query = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=False) if not TRACKING.match(k)]
        path = re.sub(r"/+$", "", p.path) or "/"
        clean = urlunparse(("https", host, path, "", urlencode(query), ""))
        key = f"{bare}{path.lower()}" + (f"?{urlencode(sorted(query))}" if query else "")
        return clean, key[:300], store

    # ---------- Where it can be bought ----------

    @staticmethod
    def reach(store: dict, ships_to: List[str], availability: str, user_cc: Optional[str], title: Optional[str]) -> dict:
        sc = store["country"]
        name = store["name"]
        local: List[Dict[str, str]] = []
        if user_cc and title:
            q = " ".join(re.sub(r"[()\[\],|]", " ", title).split()[:8])
            for s in stores_in(user_cc, include_global=False)[:6]:
                if s["id"] != store["id"] and (link := search_link(s, q)):
                    local.append({"store": s["id"], "name": s["name"], "url": link})
        cname = COUNTRIES.get(user_cc or "", (user_cc, None))[0] if user_cc else None
        sname = COUNTRIES.get(sc, (sc, None))[0]
        if not user_cc:
            status, msg = "unknown", "Pick your country to see whether this shop delivers to you."
        elif sc == user_cc:
            status, msg = "available", f"{name} sells in {cname}."
        elif user_cc in ships_to:
            status, msg = "ships_to_you", f"{name} lists delivery to {cname}. Import duties and taxes may be added at checkout."
        elif sc == "GLOBAL" or store.get("intl"):
            status, msg = "may_ship", f"{name} ships to many countries, often including {cname}. Check delivery at checkout: shipping and import duties can add 10–40%."
        elif sc == "UNKNOWN":
            status, msg = "unknown", f"We don't know where {name} delivers. Check the shop's delivery page before you buy."
        else:
            status, msg = "not_available", f"{name} only delivers in {sname}, so it won't reach {cname}." + (" Try a shop near you:" if local else "")
        if availability == "out_of_stock":
            msg = "Out of stock right now. " + msg
        return {"status": status, "user_country": user_cc, "message": msg, "local_stores": local if status != "available" else local[:4]}

    # ---------- Look up a product ----------

    def lookup(self, url: str, country: str) -> dict:
        url = validate_public_url(url)
        user_cc = self.validate_country(country)
        canonical, key, store = self.canonical(url)
        blocked_reason = None
        data: dict = {}
        alt_urls: List[str] = []
        try:
            # Shops we know the product id of are fetched at their clean address: tracking variants can serve another page.
            known = canonical != url and (store["id"].startswith("amazon-") or store["id"] in ("flipkart", "walmart"))
            status, final, page = fetch_page(canonical if known else url)
        except PriceUpstreamError as exc:
            blocked_reason = exc.detail
            status, final, page = 0, url, ""
        if page:
            if final not in (url, canonical) and not known:
                canonical, key, store = self.canonical(final)
            blocked_reason = is_bot_wall(page, status)
            if not blocked_reason:
                if status >= 400:
                    raise InvalidPriceInputError("That page doesn't exist any more (the shop answered “not found”). Check the link.")
                data = extract_product(page, store["id"], store.get("currency"))
                alt_urls = [u for u in page_links(page) if u.split("?")[0].rstrip("/") != canonical.split("?")[0].rstrip("/")]
                if not data.get("price") and self._is_shopify(page):
                    data = self._shopify(final) | {k: v for k, v in data.items() if v}
        if not data.get("title") and not data.get("price") and not blocked_reason:
            raise PriceProcessingError("We opened the page but couldn't find a product on it. Paste the link of a single product page.")

        if store["country"] == "UNKNOWN" and (cc := UNIQUE_CURRENCY.get((data.get("currency") or "").upper())):
            store = store | {"country": cc, "currency": data.get("currency")}
        if not data.get("title"):
            data["title"] = self.title_from_url(canonical)
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        price = data.get("price")
        currency = data.get("currency") or store.get("currency")
        meta = {"url": canonical, "title": data.get("title"), "currency": currency, "store": store["id"]}
        if price:
            history_store.record(key, [(today, float(price), "live")], meta)
        history = [{"date": d, "price": p, "source": s if s in ("live", "archive") else "shared"} for d, p, s in history_store.get(key)]
        if price and not any(h["date"] == today for h in history):
            history.append({"date": today, "price": float(price), "source": "live"})

        note = None
        if blocked_reason:
            note = f"{blocked_reason}, so today's price couldn't be read. Past prices still load below, and you can type today's price yourself."
        elif not price:
            note = "We found the product but not its price (it may be out of stock, or shown only after picking a size or colour)."
        return {
            "key": key, "url": url, "canonical_url": canonical, "store": public_store(store),
            "title": data.get("title"), "image": data.get("image"), "brand": data.get("brand"),
            "price": price, "list_price": data.get("list_price"), "currency": currency,
            "availability": data.get("availability", "unknown"), "rating": data.get("rating"), "reviews": data.get("reviews"),
            "method": data.get("method"), "blocked": bool(blocked_reason), "note": note,
            "reach": self.reach(store, data.get("ships_to") or [], data.get("availability", "unknown"), user_cc, data.get("title")),
            "history": history, "archive_url": canonical, "archive_alt_urls": alt_urls,
            "asin": key.split(":", 1)[1] if store["id"].startswith("amazon-") and ":" in key else None,
        }

    @staticmethod
    def title_from_url(url: str) -> Optional[str]:
        """A readable name from the link itself ("/apple-iphone-16-128gb-black-/p/…" → "Apple iPhone 16 128gb Black") when the page can't be read."""
        parts = [seg for seg in urlparse(url).path.split("/") if seg.count("-") >= 2 and not re.fullmatch(r"[A-Za-z0-9]{10}", seg)]
        if not parts:
            return None
        words = re.sub(r"[-_]+", " ", max(parts, key=len)).split()
        nice = " ".join(BRAND_CASE.get(w.lower(), w if any(c.isdigit() for c in w) else w.capitalize()) for w in words)
        return nice[:160] or None

    @staticmethod
    def _is_shopify(page: str) -> bool:
        return "cdn.shopify.com" in page or "Shopify.theme" in page

    @staticmethod
    def _shopify(url: str) -> dict:
        """Shopify shops (a large share of independent stores) publish every product as /products/<handle>.js."""
        p = urlparse(url)
        m = re.search(r"(/(?:[a-z]{2}(?:-[a-z]{2})?/)?products/[^/?#]+)", p.path, re.I)
        if not m:
            return {}
        try:
            _, _, raw = fetch_page(f"{p.scheme}://{p.netloc}{m.group(1)}.js", headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0"})
            js = json.loads(raw)
        except Exception:  # noqa: BLE001
            return {}
        variant_id = dict(parse_qsl(p.query)).get("variant")
        variants = js.get("variants") or []
        v = next((x for x in variants if str(x.get("id")) == variant_id), None) or next((x for x in variants if x.get("available")), None) or (variants[0] if variants else {})
        cents = v.get("price", js.get("price"))
        was = v.get("compare_at_price") or js.get("compare_at_price")
        img = js.get("featured_image")
        return {
            "title": js.get("title"), "price": cents / 100 if isinstance(cents, (int, float)) and cents else None,
            "list_price": was / 100 if isinstance(was, (int, float)) and was else None,
            "availability": "in_stock" if v.get("available", js.get("available")) else "out_of_stock",
            "image": ("https:" + img) if isinstance(img, str) and img.startswith("//") else img, "brand": js.get("vendor"), "method": "shop data (Shopify)",
        }

    # ---------- History from the archive ----------

    def archive_index(self, url: str, alt_urls: Optional[List[str]] = None) -> dict:
        url = validate_public_url(url)
        canonical, _, _ = self.canonical(url)
        extra = []
        for u in alt_urls or []:
            try:
                extra.append(validate_public_url(u))
            except InvalidPriceInputError:
                continue
        snaps, total = archive.index(canonical, extra)
        msg = None if snaps else "The Internet Archive has no saved copies of this page yet, so older prices aren't available. Prices from now on will build up here."
        return {"snapshots": snaps, "total": total, "message": msg}

    def archive_prices(self, url: str, snapshots: List[dict], reference: Optional[float], currency: Optional[str]) -> dict:
        url = validate_public_url(url)
        canonical, key, store = self.canonical(url)
        bare = lambda h: (h or "").lower().removeprefix("www.")  # noqa: E731
        own = bare(urlparse(canonical).hostname)
        for snap in snapshots:
            orig = snap["original"] if "://" in snap["original"] else "https://" + snap["original"]
            # Only copies of this product's own shop are fetched, so the endpoint can't be used to read other sites.
            if bare(urlparse(orig).hostname) != own:
                raise InvalidPriceInputError("Those archived copies belong to a different page.")
        result = archive.prices(snapshots, store["id"], (currency or store.get("currency") or "").upper() or None, reference)
        if result["points"]:
            history_store.record(key, [(p["date"], p["price"], "archive") for p in result["points"]])
        return result

    # ---------- Search ----------

    def search(self, query: str, country: str) -> dict:
        q = self.validate_query(query)
        cc = self.validate_country(country) or "US"
        stores = stores_in(cc)
        results = search_shops(q, stores)
        links = [{"store": s["id"], "name": s["name"], "url": u} for s in stores if (u := search_link(s, q))][:14]
        msg = None if results else "The shops didn't return results to us just now. Open a shop below, find the product, then paste its link here."
        return {"query": q, "country": cc, "results": results, "links": links, "message": msg}

    # ---------- Exchange rates ----------

    def fx(self, base: str) -> dict:
        base = (base or "USD").upper()
        if not re.fullmatch(r"[A-Z]{3}", base):
            raise InvalidPriceInputError("Give a 3-letter currency code, like USD.")
        with self._fx_lock:
            hit = self._fx.get(base)
            if hit and time.time() - hit[0] < settings.FX_TTL_SECONDS:
                return hit[1]
        result = None
        try:
            data = get_json(f"https://open.er-api.com/v6/latest/{base}", timeout=8)
            if isinstance(data, dict) and data.get("result") == "success":
                result = {"base": base, "date": str(data.get("time_last_update_utc", ""))[:16] or None, "rates": data["rates"], "source": "ExchangeRate-API"}
        except Exception as exc:  # noqa: BLE001
            logger.info("fx er-api failed: %s", exc)
        if not result:
            try:
                data = get_json("https://api.frankfurter.dev/v1/latest", params={"base": base}, timeout=8)
                if isinstance(data, dict) and data.get("rates"):
                    result = {"base": base, "date": data.get("date"), "rates": {base: 1.0, **data["rates"]}, "source": "Frankfurter (European Central Bank)"}
            except Exception as exc:  # noqa: BLE001
                logger.info("fx frankfurter failed: %s", exc)
        if not result:
            with self._fx_lock:
                if base in self._fx:
                    return self._fx[base][1]
            raise PriceUpstreamError("Exchange rates aren't available right now.")
        with self._fx_lock:
            self._fx[base] = (time.time(), result)
        return result

    # ---------- Everything else ----------

    def capabilities(self) -> dict:
        return {
            "shared_history": history_store.shared,
            "countries": [{"code": c, "name": n, "currency": cur} for c, (n, cur) in sorted(COUNTRIES.items(), key=lambda x: x[1][0])],
            "stores": [public_store(s) for s in sorted(STORES, key=lambda s: (s["country"], -s["rank"]))],
        }

    def refresh(self) -> dict:
        """Re-reads the least recently seen products so their history keeps growing between visits."""
        checked = updated = 0
        for meta in history_store.stalest(settings.REFRESH_MAX_PRODUCTS):
            if not meta.get("url"):
                continue
            checked += 1
            try:
                if self.lookup(meta["url"], "").get("price"):
                    updated += 1
            except Exception as exc:  # noqa: BLE001
                logger.info("price refresh failed for %s: %s", meta.get("key"), exc)
        return {"checked": checked, "updated": updated}


price_service = PriceService()
