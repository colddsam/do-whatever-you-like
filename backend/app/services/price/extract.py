"""
Reads a product's name, price, "was" price, currency and stock from a shop's HTML.

Most shops publish schema.org Product data (JSON-LD or microdata) for search engines, so that is read
first and covers most of the web. Shops that hide it (Amazon) or keep it in app JSON (Walmart) have a
reader of their own. Meta tags and inline JSON are the last resort, and say so in `method`.
The same code reads archived copies of a page, including Amazon's older layouts.
"""

import html as htmllib
import json
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

# Currencies written 1.234,56 (dot thousands, comma decimals).
COMMA_DECIMAL = {"EUR", "BRL", "TRY", "IDR", "VND", "ARS", "CLP", "COP", "DKK", "NOK", "SEK", "PLN", "CZK", "HUF", "RON", "RUB", "UAH", "CHF_"}
NO_DECIMALS = {"JPY", "KRW", "VND", "CLP", "IDR", "HUF", "COP"}

SYMBOLS = [
    ("US$", "USD"), ("CA$", "CAD"), ("C$", "CAD"), ("A$", "AUD"), ("AU$", "AUD"), ("NZ$", "NZD"), ("S$", "SGD"), ("HK$", "HKD"),
    ("R$", "BRL"), ("MX$", "MXN"), ("Rs.", "INR"), ("Rs", "INR"), ("₹", "INR"), ("€", "EUR"), ("£", "GBP"), ("¥", "JPY"),
    ("₩", "KRW"), ("₺", "TRY"), ("₱", "PHP"), ("₫", "VND"), ("฿", "THB"), ("₦", "NGN"), ("zł", "PLN"), ("Kč", "CZK"),
    ("RM", "MYR"), ("Rp", "IDR"), ("AED", "AED"), ("SAR", "SAR"), ("₽", "RUB"), ("₴", "UAH"), ("৳", "BDT"), ("$", "USD"),
]

AVAIL = {
    "instock": "in_stock", "in_stock": "in_stock", "onlineonly": "in_stock", "instoreonly": "in_stock", "limitedavailability": "limited",
    "outofstock": "out_of_stock", "out_of_stock": "out_of_stock", "soldout": "out_of_stock", "discontinued": "out_of_stock",
    "preorder": "preorder", "presale": "preorder", "backorder": "preorder",
}

LD_RE = re.compile(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.S | re.I)
TAG_RE = re.compile(r"<[^>]+>")


def clean_text(s: Optional[str], limit: int = 300) -> Optional[str]:
    if not s:
        return None
    s = htmllib.unescape(TAG_RE.sub(" ", str(s)))
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit] or None


def parse_amount(raw: Any, currency: Optional[str] = None) -> Optional[float]:
    """'₹1,14,100.00' → 114100.0, '1.299,99 €' → 1299.99, 24989 → 24989.0. None if it isn't a price."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        v = float(raw)
        return v if 0 < v < 1e10 else None
    s = htmllib.unescape(str(raw)).replace("\xa0", " ").replace(" ", " ").strip()
    m = re.search(r"\d[\d.,' ]*", s)
    if not m:
        return None
    num = m.group(0).strip().replace("'", "").replace(" ", "")
    num = num.rstrip(".,")
    cur = (currency or "").upper()
    if "," in num and "." in num:
        dec = "," if num.rfind(",") > num.rfind(".") else "."
    elif "," in num:
        tail = num.rsplit(",", 1)[1]
        # One comma with 1-2 digits after it is a decimal comma (12,99); Indian/Western grouping otherwise.
        dec = "," if (len(tail) in (1, 2) and num.count(",") == 1) or (cur in COMMA_DECIMAL and len(tail) != 3) else None
    elif "." in num:
        tail = num.rsplit(".", 1)[1]
        dec = None if (num.count(".") > 1 or (len(tail) == 3 and cur in COMMA_DECIMAL | NO_DECIMALS)) else "."
    else:
        dec = None
    if dec:
        whole, frac = num.rsplit(dec, 1)
        whole = re.sub(r"[.,]", "", whole)
        num = f"{whole}.{frac}"
    else:
        num = re.sub(r"[.,]", "", num)
    try:
        v = float(num)
    except ValueError:
        return None
    return v if 0 < v < 1e10 else None


def currency_from_text(s: Optional[str]) -> Optional[str]:
    if not s:
        return None
    m = re.search(r"\b([A-Z]{3})\b", s)
    if m and m.group(1) in {c for _, c in SYMBOLS} | {"USD", "EUR", "GBP", "INR", "JPY", "CHF", "SEK", "NOK", "DKK", "ZAR", "EGP", "KES", "PKR", "LKR", "NPR", "ARS", "CLP", "COP", "PEN", "TWD", "CNY", "ILS"}:
        return m.group(1)
    for sym, code in SYMBOLS:
        if sym in s:
            return code
    return None


def _types(node: dict) -> List[str]:
    t = node.get("@type")
    if isinstance(t, list):
        return [str(x).lower() for x in t]
    return [str(t).lower()] if t else []


def _walk(node: Any) -> Iterable[dict]:
    if isinstance(node, dict):
        yield node
        for v in node.values():
            if isinstance(v, (dict, list)):
                yield from _walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v)


def _loads(raw: str) -> Any:
    raw = raw.strip().strip(";")
    if raw.startswith("<!--"):
        raw = raw[4:].rstrip("->").strip()
    try:
        return json.loads(raw, strict=False)
    except ValueError:
        # Trailing commas are the most common mistake shops make in JSON-LD.
        try:
            return json.loads(re.sub(r",\s*([}\]])", r"\1", raw), strict=False)
        except ValueError:
            return None


def _first(v: Any) -> Any:
    return v[0] if isinstance(v, list) and v else v


def _image(v: Any) -> Optional[str]:
    v = _first(v)
    if isinstance(v, dict):
        v = v.get("url") or v.get("contentUrl")
    return str(v) if isinstance(v, str) and v.startswith(("http", "//")) else None


def _avail(v: Any) -> str:
    if not v:
        return "unknown"
    key = str(_first(v)).rsplit("/", 1)[-1].lower().replace(" ", "")
    return AVAIL.get(key, "unknown")


def _countries(v: Any) -> List[str]:
    out = []
    for node in _walk(v) if isinstance(v, (dict, list)) else []:
        for k in ("addressCountry", "name"):
            c = node.get(k)
            if isinstance(c, str) and len(c) == 2:
                out.append(c.upper())
    if isinstance(v, str) and len(v) == 2:
        out.append(v.upper())
    return out


def _offers(offers: Any, currency_hint: Optional[str]) -> Tuple[Optional[float], Optional[float], Optional[str], str, List[str]]:
    """(price, list price, currency, availability, ships-to countries) from schema.org offers."""
    cands: List[Tuple[float, Optional[float], Optional[str], str]] = []
    ships: List[str] = []
    for o in _walk(offers):
        if not any(t in ("offer", "aggregateoffer") for t in _types(o)) and "price" not in o and "lowPrice" not in o:
            continue
        cur = o.get("priceCurrency") or currency_hint
        spec = o.get("priceSpecification")
        p = o.get("price")
        if p in (None, "") and isinstance(spec, (dict, list)):
            for sp in _walk(spec):
                if sp.get("price") not in (None, "") and "strikethrough" not in str(sp.get("priceType", "")).lower() and "listprice" not in str(sp.get("priceType", "")).lower():
                    p = sp.get("price")
                    cur = sp.get("priceCurrency") or cur
                    break
        if p in (None, ""):
            p = o.get("lowPrice")
        price = parse_amount(p, cur)
        if not price:
            continue
        lp = None
        for sp in _walk(spec) if isinstance(spec, (dict, list)) else []:
            pt = str(sp.get("priceType", "")).lower()
            if "strikethrough" in pt or "listprice" in pt or "msrp" in pt:
                lp = parse_amount(sp.get("price"), cur)
        cands.append((price, lp, cur, _avail(o.get("availability"))))
        ships += _countries(o.get("shippingDetails")) + _countries(o.get("eligibleRegion")) + _countries(o.get("areaServed"))
    if not cands:
        return None, None, None, "unknown", []
    in_stock = [c for c in cands if c[3] in ("in_stock", "limited")] or cands
    best = min(in_stock, key=lambda c: c[0])
    return best[0], best[1], best[2], best[3], sorted(set(ships))


def from_jsonld(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    """The first schema.org Product with a price; failing that, the first one with a name."""
    fallback: Dict[str, Any] = {}
    for raw in LD_RE.findall(html):
        data = _loads(raw)
        if data is None:
            continue
        products = [n for n in _walk(data) if any(t in ("product", "productgroup", "individualproduct", "productmodel", "vehicle", "car", "book") for t in _types(n))]
        for prod in products:
            offers = prod.get("offers")
            if offers is None and isinstance(prod.get("hasVariant"), list):
                offers = [v.get("offers") for v in prod["hasVariant"] if isinstance(v, dict)]
            price, lp, cur, avail, ships = _offers(offers, currency_hint) if offers is not None else (None, None, None, "unknown", [])
            rating = prod.get("aggregateRating") if isinstance(prod.get("aggregateRating"), dict) else {}
            brand = prod.get("brand")
            brand = brand.get("name") if isinstance(brand, dict) else (_first(brand) if isinstance(brand, (str, list)) else None)
            out = {
                "title": clean_text(prod.get("name")),
                "image": _image(prod.get("image")),
                "brand": clean_text(brand if isinstance(brand, str) else None, 80),
                "price": price, "list_price": lp, "currency": cur, "availability": avail, "ships_to": ships,
                "sku": clean_text(prod.get("sku") or prod.get("mpn"), 80),
                "gtin": clean_text(prod.get("gtin13") or prod.get("gtin") or prod.get("gtin12") or prod.get("gtin14"), 20),
                "rating": parse_amount(rating.get("ratingValue")), "reviews": _int(rating.get("reviewCount") or rating.get("ratingCount")),
                "method": "structured data",
            }
            if price:
                return out
            if out["title"] and not fallback:
                fallback = out | {"method": None}
    return fallback


def _int(v: Any) -> Optional[int]:
    try:
        return int(float(str(v).replace(",", ""))) if v not in (None, "") else None
    except ValueError:
        return None


def _meta(html: str, *names: str) -> Optional[str]:
    for n in names:
        m = re.search(r'<meta[^>]+(?:property|name|itemprop)=["\']' + re.escape(n) + r'["\'][^>]*content=["\']([^"\']*)["\']', html, re.I) or re.search(
            r'<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name|itemprop)=["\']' + re.escape(n) + r'["\']', html, re.I)
        if m and m.group(1).strip():
            return htmllib.unescape(m.group(1).strip())
    return None


def from_meta(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    cur = _meta(html, "product:price:currency", "og:price:currency", "priceCurrency") or currency_hint
    raw = _meta(html, "product:price:amount", "og:price:amount", "price", "twitter:data1")
    if not raw:
        m = re.search(r'itemprop=["\']price["\'][^>]*content=["\']([^"\']+)', html, re.I) or re.search(r'content=["\']([\d.,]+)["\'][^>]*itemprop=["\']price["\']', html, re.I)
        raw = m.group(1) if m else None
        cm = re.search(r'itemprop=["\']priceCurrency["\'][^>]*content=["\']([A-Z]{3})', html)
        cur = (cm.group(1) if cm else None) or cur
    price = parse_amount(raw, cur) if raw else None
    avail = "unknown"
    m = re.search(r'itemprop=["\']availability["\'][^>]*(?:href|content)=["\']([^"\']+)', html, re.I)
    if m:
        avail = _avail(m.group(1))
    return {"price": price, "currency": cur if price else None, "availability": avail, "method": "page tags" if price else None}


def basics(html: str) -> Dict[str, Optional[str]]:
    title = _meta(html, "og:title", "twitter:title")
    if not title:
        m = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
        title = m.group(1) if m else None
    return {"title": clean_text(title), "image": _meta(html, "og:image", "og:image:secure_url", "twitter:image")}


def from_inline_json(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    """Last resort: a "price" next to a currency in the page's scripts."""
    for pat in (
        r'"(?:salePrice|sellingPrice|finalPrice|currentPrice|offerPrice|price)"\s*:\s*\{[^{}]*?"(?:value|amount|price)"\s*:\s*"?([\d.,]+)',
        r'"(?:salePrice|sellingPrice|finalPrice|currentPrice|offerPrice)"\s*:\s*"?([\d.,]+)',
        r'"price"\s*:\s*"?([\d][\d.,]*)"?\s*,\s*"(?:priceCurrency|currency)"\s*:\s*"([A-Z]{3})"',
        r'"(?:priceCurrency|currency)"\s*:\s*"([A-Z]{3})"\s*,\s*"price"\s*:\s*"?([\d][\d.,]*)',
    ):
        m = re.search(pat, html)
        if m:
            groups = m.groups()
            cur = next((g for g in groups if re.fullmatch(r"[A-Z]{3}", g or "")), None) or currency_hint
            num = next(g for g in groups if g and not re.fullmatch(r"[A-Z]{3}", g))
            price = parse_amount(num, cur)
            if price:
                return {"price": price, "currency": cur, "method": "page scripts"}
    return {}


# ---------- Shops with a reader of their own ----------

def _amazon_block(html: str) -> str:
    for anchor in ("corePriceDisplay_desktop_feature_div", "corePrice_desktop", "corePrice_feature_div", "apex_desktop", "price_inside_buybox", "priceblock_ourprice", "buybox"):
        i = html.find(anchor)
        if i >= 0:
            return html[i:i + 12000]
    return ""


def page_links(html: str) -> List[str]:
    """The page's own canonical / og:url addresses (other spellings of the same product page)."""
    out: List[str] = []
    for pat in (
        r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)',
        r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']canonical',
        r'<meta[^>]+property=["\']og:url["\'][^>]*content=["\']([^"\']+)',
    ):
        for m in re.finditer(pat, html[:400000], re.I):
            u = htmllib.unescape(m.group(1)).strip()
            if u.startswith("http") and u not in out:
                out.append(u)
    return out[:3]


def from_amazon(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    m = re.search(r'id="productTitle"[^>]*>(.*?)</span>', html, re.S) or re.search(r'id="btAsinTitle"[^>]*>(.*?)</', html, re.S)
    if m:
        out["title"] = clean_text(m.group(1))
    block = _amazon_block(html)
    price = None
    for pat in (r'class="a-price[^"]*priceToPay[^"]*"[^>]*>\s*<span class="a-offscreen">([^<]+)',
                r'class="a-price[^"]*apexPriceToPay[^"]*"[^>]*>\s*<span class="a-offscreen">([^<]+)',
                r'<span class="a-price-whole">([\d.,\s]+)(?:<span class="a-price-decimal">[.,]</span>)?</span>\s*<span class="a-price-fraction">(\d+)',
                r'<span class="a-price-whole">([\d.,\s]+)'):
        mm = re.search(pat, block) if block else None
        if mm:
            if mm.lastindex == 2:
                whole = re.sub(r"[^\d]", "", mm.group(1))
                price = parse_amount(f"{whole}.{mm.group(2)}")
            else:
                price = parse_amount(mm.group(1), currency_hint)
                shown = currency_from_text(mm.group(1))
                if shown and shown != currency_hint:
                    out["currency"] = shown
            if price:
                break
    if not price:
        mm = re.search(r'"priceAmount"\s*:\s*([\d.]+)', html)
        price = parse_amount(mm.group(1)) if mm else None
    if not price:
        # Older layouts, still common in archived copies.
        for pat in (r'id="priceblock_(?:deal|our|sale)price"[^>]*>([^<]+)', r'id="newBuyBoxPrice"[^>]*>([^<]+)', r'id="price_inside_buybox"[^>]*>([^<]+)',
                    r'class="[^"]*offer-price[^"]*"[^>]*>([^<]+)', r'id="kindle-price"[^>]*>([^<]+)'):
            mm = re.search(pat, html)
            if mm and (price := parse_amount(mm.group(1), currency_hint)):
                break
    if price:
        out["price"], out["method"] = price, "shop layout"
        # Amazon.com shows visitors abroad their own currency ("INR 4,649.93"): trust the symbol on the page.
        sym = re.search(r'a-price-symbol">([^<]+)<', block or "") or re.search(r'class="a-offscreen">\s*([^<\d]{1,4})\d', block or "")
        shown = currency_from_text(htmllib.unescape(sym.group(1)).strip()) if sym else None
        if shown:
            out["currency"] = shown
    lp = None
    if block:
        mm = re.search(r'a-text-price[^"]*"[^>]*data-a-strike="true"[^>]*>\s*<span class="a-offscreen">([^<]+)', block) or re.search(
            r'(?:M\.R\.P\.|List Price|Was|Typical price|UVP|Prix conseillé)[^<]*</span>.*?<span class="a-offscreen">([^<]+)', block, re.S)
        if mm:
            lp = parse_amount(mm.group(1), currency_hint)
    if not lp:
        mm = re.search(r'class="priceBlockStrikePriceString[^"]*"[^>]*>([^<]+)', html) or re.search(r'id="listPrice"[^>]*>([^<]+)', html)
        lp = parse_amount(mm.group(1), currency_hint) if mm else None
    if lp and price and lp > price:
        out["list_price"] = lp
    i = html.find('id="availability"')
    if i >= 0:
        t = (clean_text(html[i:i + 1500].split(">", 1)[-1], 400) or "").lower()
        if "unavailable" in t or "out of stock" in t or "nicht verfügbar" in t or "indisponible" in t:
            out["availability"] = "out_of_stock"
        elif "pre-order" in t or "preorder" in t:
            out["availability"] = "preorder"
        elif "only" in t and "left" in t:
            out["availability"] = "limited"
        elif "in stock" in t or "auf lager" in t or "en stock" in t or "disponibile" in t:
            out["availability"] = "in_stock"
    mm = re.search(r'data-old-hires="(https://[^"]+)"', html) or re.search(r'"hiRes":"(https://[^"]+)"', html) or re.search(r'id="landingImage"[^>]+src="(https://[^"]+)"', html)
    if mm:
        out["image"] = mm.group(1)
    mm = re.search(r'id="acrPopover"[^>]*title="([\d.,]+)', html)
    if mm:
        out["rating"] = parse_amount(mm.group(1).replace(",", "."))
    mm = re.search(r'id="acrCustomerReviewText"[^>]*>([\d.,\s]+)', html)
    if mm:
        out["reviews"] = _int(re.sub(r"[^\d]", "", mm.group(1)))
    mm = re.search(r'<a[^>]*id="bylineInfo"[^>]*>(.*?)</a>', html, re.S)
    if mm:
        b = clean_text(mm.group(1), 80) or ""
        out["brand"] = re.sub(r"^(Visit the |Brand: |Marke: |Marque : )|( Store)$", "", b).strip() or None
    return out


def from_flipkart(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    # The listing's own price is the plain-number pair; object-shaped finalPrice/mrp belong to add-on bundles.
    mm = re.search(r'"finalPrice"\s*:\s*(\d+)\s*,\s*"mrp"\s*:\s*(\d+)', html)
    if mm:
        out["price"], out["method"] = parse_amount(mm.group(1)), "shop layout"
        out["list_price"] = parse_amount(mm.group(2))
    if re.search(r">\s*(Sold Out|Currently Unavailable)\s*<", html):
        out["availability"] = "out_of_stock"
    elif re.search(r">\s*Coming Soon\s*<", html):
        out["availability"] = "preorder"
    return out


def from_walmart(html: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    m = re.search(r'<script[^>]+id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    data = _loads(m.group(1)) if m else None
    if not isinstance(data, dict):
        return {}
    try:
        prod = data["props"]["pageProps"]["initialData"]["data"]["product"]
    except (KeyError, TypeError):
        return {}
    info = prod.get("priceInfo") or {}
    cur = (info.get("currentPrice") or {}).get("price")
    was = (info.get("wasPrice") or {}).get("price") or (info.get("listPrice") or {}).get("price")
    img = (prod.get("imageInfo") or {}).get("thumbnailUrl")
    status = str(prod.get("availabilityStatus") or "").upper()
    return {
        "title": clean_text(prod.get("name")), "price": parse_amount(cur), "list_price": parse_amount(was), "currency": "USD",
        "image": img, "brand": clean_text(prod.get("brand"), 80),
        "availability": "in_stock" if status == "IN_STOCK" else "out_of_stock" if status == "OUT_OF_STOCK" else "unknown",
        "rating": parse_amount(prod.get("averageRating")), "reviews": _int(prod.get("numberOfReviews")),
        "method": "shop layout" if cur else None,
    }


SITE_READERS = {"amazon": from_amazon, "flipkart": from_flipkart, "walmart": from_walmart}


def extract_product(html: str, store_id: str, currency_hint: Optional[str]) -> Dict[str, Any]:
    """Everything we can read about the product, best source first. Keys are only set when found."""
    family = "amazon" if store_id.startswith("amazon") else store_id
    layers: List[Dict[str, Any]] = []
    reader = SITE_READERS.get(family)
    if reader:
        layers.append(reader(html, currency_hint))
    layers.append(from_jsonld(html, currency_hint))
    layers.append(from_meta(html, currency_hint))
    layers.append(from_inline_json(html, currency_hint))
    layers.append(basics(html))
    out: Dict[str, Any] = {}
    for layer in layers:
        # A price and the place it was read from travel together: the first layer with a price wins both.
        if layer.get("price") and "price" not in out:
            out["price"], out["method"] = layer["price"], layer.get("method")
            if layer.get("currency"):
                out["currency"] = layer["currency"]
        for k, v in layer.items():
            if v in (None, "", [], "unknown") or k in out or k in ("price", "method"):
                continue
            out[k] = v
    if not out.get("currency") and out.get("price"):
        out["currency"] = currency_hint
    if out.get("list_price") and out.get("price") and out["list_price"] <= out["price"]:
        out.pop("list_price")
    out.setdefault("availability", "unknown")
    return out


def is_bot_wall(html: str, status: int) -> Optional[str]:
    """A robot check / block page instead of the product, or None."""
    low = html[:60000].lower()
    if "/errors/validatecaptcha" in low or "type the characters you see in this image" in low or "api-services-support@amazon.com" in low:
        return "Amazon showed a robot check"
    if "cf-chl-" in low or "just a moment..." in low or "challenge-platform" in low and "cf_chl" in low:
        return "The shop's firewall (Cloudflare) asked for a browser check"
    if "awswafcookiedomainlist" in low or "gokuprops" in low:
        return "The shop's firewall asked for a browser check"
    # PerimeterX's script ships on normal pages too; it's only a wall when the page has no product data.
    if ("px-captcha" in low or "perimeterx" in low) and len(html) < 150000 and "__next_data__" not in low and "ld+json" not in low:
        return "The shop asked for a robot check"
    if status in (403, 429) or ("access denied" in low and "reference #" in low):
        return "The shop refused automated access"
    return None
