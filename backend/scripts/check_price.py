"""
Checks for the price history tool (app/services/price). Offline by default; --live also reads real shops.

    cd backend
    .\\venv\\Scripts\\python.exe scripts/check_price.py          # extractor, URLs, reach, SSRF guard, endpoints
    .\\venv\\Scripts\\python.exe scripts/check_price.py --live   # + Amazon/Flipkart/Myntra pages, search, archive, rates
"""

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import app_settings  # noqa: E402
from app.exceptions.price import InvalidPriceInputError  # noqa: E402
from app.main import app  # noqa: E402
from app.services.price import price_service  # noqa: E402
from app.services.price.archive import _sample, variants  # noqa: E402
from app.services.price.extract import currency_from_text, extract_product, is_bot_wall, parse_amount  # noqa: E402
from app.services.price.history_store import HistoryStore  # noqa: E402
from app.services.price.net import validate_public_url  # noqa: E402
from app.services.price.stores import search_link, store_for  # noqa: E402

fails = passes = 0


def check(name, ok, detail=""):
    global fails, passes
    if ok:
        passes += 1
    else:
        fails += 1
        print("FAIL", name, detail)


# --- Amounts in every common format ---
for raw, cur, want in [
    ("₹1,14,100.00", "INR", 114100.0), ("1.299,99 €", "EUR", 1299.99), ("$1,299.99", "USD", 1299.99), ("24989", None, 24989.0),
    ("¥12,800", "JPY", 12800.0), ("1.299", "EUR", 1299.0), ("12,99", "EUR", 12.99), ("R$ 2.499,00", "BRL", 2499.0), (59900, None, 59900.0),
    ("Rp 1.250.000", "IDR", 1250000.0), ("free", None, None), (None, None, None), ("CHF 1'299.50", "CHF", 1299.5),
]:
    check(f"parse {raw!r}", parse_amount(raw, cur) == want, parse_amount(raw, cur))
check("currency from 'INR 10,657.91'", currency_from_text("INR 10,657.91") == "INR")
check("currency from '£19.99'", currency_from_text("£19.99") == "GBP")

# --- Structured data, as most shops publish it ---
ld = """<html><head><title>x</title><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"BreadcrumbList"},
{"@type":"Product","name":"Test Kettle 1.7L","image":["https://cdn.example.com/k.jpg"],"brand":{"@type":"Brand","name":"Acme"},"sku":"K17",
"aggregateRating":{"ratingValue":"4.4","reviewCount":"1,203"},
"offers":[{"@type":"Offer","price":"49.99","priceCurrency":"GBP","availability":"https://schema.org/OutOfStock"},
{"@type":"Offer","price":"44.50","priceCurrency":"GBP","availability":"https://schema.org/InStock",
"priceSpecification":[{"@type":"UnitPriceSpecification","priceType":"https://schema.org/StrikethroughPrice","price":"59.99"}],
"shippingDetails":{"shippingDestination":{"addressCountry":"GB"}}}]}]}</script></head></html>"""
d = extract_product(ld, "argos", "GBP")
check("JSON-LD price (cheapest in stock)", d.get("price") == 44.5, d)
check("JSON-LD list price", d.get("list_price") == 59.99, d)
check("JSON-LD fields", d.get("title") == "Test Kettle 1.7L" and d.get("brand") == "Acme" and d.get("availability") == "in_stock" and d.get("reviews") == 1203, d)
check("JSON-LD ships to", d.get("ships_to") == ["GB"], d)
check("JSON-LD method", d.get("method") == "structured data", d)
check("JSON-LD with trailing comma", extract_product('<script type="application/ld+json">{"@type":"Product","name":"A","offers":{"price":10,"priceCurrency":"USD",},}</script>', "x", None).get("price") == 10.0)
meta = '<meta property="og:title" content="Lamp"><meta property="product:price:amount" content="1.299,00"><meta property="product:price:currency" content="EUR">'
check("Meta tags (EU format)", extract_product(meta, "x", None).get("price") == 1299.0 and extract_product(meta, "x", None).get("currency") == "EUR")
amz = """<span id="productTitle"> Sony Headphones </span><div id="corePriceDisplay_desktop_feature_div"><span class="a-price aok-align-center priceToPay" data-a-size="xl"><span class="a-offscreen">₹24,989.00</span></span>
<span class="a-price a-text-price" data-a-size="s" data-a-strike="true" data-a-color="secondary"><span class="a-offscreen">₹34,990.00</span></span></div>
<div id="availability" class="a-section"> <span class="a-size-medium a-color-success"> In stock </span> </div><a id="bylineInfo" href="/x">Visit the Sony Store</a>"""
d = extract_product(amz, "amazon-in", "INR")
check("Amazon layout", d.get("price") == 24989.0 and d.get("list_price") == 34990.0 and d.get("availability") == "in_stock" and d.get("brand") == "Sony", d)
old_amz = '<span id="priceblock_ourprice" class="a-size-medium a-color-price">$209.99</span>'
check("Amazon archived layout", extract_product(old_amz, "amazon-us", "USD").get("price") == 209.99)
abroad = """<div id="corePriceDisplay_desktop_feature_div"><span class="a-price aok-align-center priceToPay"><span class="a-offscreen"> </span>
<span aria-hidden="true"><span class="a-price-symbol">INR</span><span class="a-price-whole">4,649<span class="a-price-decimal">.</span></span><span class="a-price-fraction">93</span></span></span></div>"""
d = extract_product(abroad, "amazon-us", "USD")
check("Amazon.com seen from abroad keeps the shown currency", d.get("price") == 4649.93 and d.get("currency") == "INR", d)
from app.services.price.extract import page_links  # noqa: E402
check("Canonical link read", page_links('<link rel="canonical" href="https://www.amazon.in/Apple-2026-MacBook/dp/B0GR177QCS"/>') == ["https://www.amazon.in/Apple-2026-MacBook/dp/B0GR177QCS"])
from app.services.price.search import _match, _terms  # noqa: E402
check("Search: '16' doesn't match iPhone 17 256GB", _match("Apple iPhone 17 (Black, 256 GB)", _terms("iphone 16")) == 0.5)
check("Search: model code with or without dashes", _match("Sony WH1000XM5", _terms("sony wh-1000xm5")) == 1.0)
fk = '{"pricing":{"finalPrice":{"value":749},"mrp":{"value":900}}} "finalPrice":59900,"mrp":64900'
d = extract_product(fk, "flipkart", "INR")
check("Flipkart listing price, not the add-on bundle", d.get("price") == 59900.0 and d.get("list_price") == 64900.0, d)
check("Robot check detected", is_bot_wall("<form action='/errors/validateCaptcha'>", 200) is not None)
check("AWS WAF challenge detected", is_bot_wall("<script>window.awsWafCookieDomainList = [];</script>", 202) is not None)
check("Normal page isn't a wall", is_bot_wall("<html>" + "x" * 200000 + "perimeterx</html>", 200) is None)

# --- One product, one key ---
c, k, s = price_service.canonical("https://www.amazon.in/Sony-WH-1000XM5/dp/B09XS7JWHH/ref=sr_1_3?crid=1&th=1")
check("Amazon canonical", c == "https://www.amazon.in/dp/B09XS7JWHH" and k == "amazon-in:B09XS7JWHH" and s["country"] == "IN", (c, k))
c, k, _ = price_service.canonical("https://www.flipkart.com/apple-iphone-15/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W&lid=X&marketplace=FLIPKART")
check("Flipkart canonical keeps pid only", c.endswith("/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W") and k == "flipkart:itm6ac6485515ae4:MOBGTAGPTB3VS24W", (c, k))
c, k, _ = price_service.canonical("https://shop.example.com/products/mug?variant=123&utm_source=x&fbclid=y")
check("Generic canonical drops trackers, keeps variant", c == "https://shop.example.com/products/mug?variant=123", c)
check("amazon.com.au beats amazon.com", store_for("www.amazon.com.au")["id"] == "amazon-au")
check("Apple India by path", store_for("www.apple.com", "/in/shop/buy-iphone")["id"] == "apple-in")
check("Unknown .de shop is German", store_for("www.example-shop.de")["country"] == "DE")
check("Path-style search link", search_link(store_for("listado.mercadolibre.com.mx"), "iphone 15 pro") == "https://listado.mercadolibre.com.mx/iphone-15-pro")
check("Archive variants for Amazon", "www.amazon.in/dp/B09XS7JWHH" in variants("https://www.amazon.in/dp/B09XS7JWHH"))
rows = [[f"2023{m:02d}15120000", "u"] for m in range(1, 13)] + [[f"2024{m:02d}0{d}120000", "u"] for m in range(1, 13) for d in (1, 2)]
check("Archive sampling: one per month for older years", len(_sample(rows)) == 24 and len({s["timestamp"][:6] for s in _sample(rows)}) == 24)
from datetime import datetime as _dt, timedelta as _td, timezone as _tz  # noqa: E402
_now = _dt.now(_tz.utc)
dense = [[(_now - _td(days=d)).strftime("%Y%m%d120000"), "u"] for d in range(3, 100)]
sampled = _sample(dense)
check("Archive sampling: weekly for recent months", 12 <= len(sampled) <= 16, len(sampled))
check("Archive sampling: newest first", sampled[0]["timestamp"] > sampled[-1]["timestamp"])

# --- Where it can be bought ---
fk_store = store_for("www.flipkart.com")
check("Flipkart not available in US", price_service.reach(fk_store, [], "in_stock", "US", "iPhone 15")["status"] == "not_available")
check("Local shops suggested", len(price_service.reach(fk_store, [], "in_stock", "US", "iPhone 15")["local_stores"]) >= 3)
check("Amazon US may ship to India", price_service.reach(store_for("amazon.com"), [], "in_stock", "IN", "x")["status"] == "may_ship")
check("Listed delivery country wins", price_service.reach(store_for("www.example.co.uk"), ["IN"], "in_stock", "IN", "x")["status"] == "ships_to_you")
check("Same country", price_service.reach(fk_store, [], "in_stock", "IN", "x")["status"] == "available")

# --- SSRF guard ---
for bad in ["http://localhost/x", "http://127.0.0.1/", "http://169.254.169.254/latest", "ftp://x.com/a", "https://user:pw@shop.com/", "http://shop.com:8080/", "javascript:alert(1)", "http://intranet.local/x"]:
    try:
        validate_public_url(bad)
        check(f"refuses {bad}", False)
    except InvalidPriceInputError:
        check(f"refuses {bad}", True)
check("adds https://", validate_public_url("www.amazon.in/dp/B09XS7JWHH").startswith("https://"))

# --- History store (memory) ---
hs = HistoryStore()
hs.record("k", [("2026-01-01", 100.0, "archive")], {"url": "u"})
hs.record("k", [("2026-01-01", 90.0, "shared"), ("2026-01-02", 95.0, "live")])
pts = hs.get("k")
check("Store keeps the better source per day", pts == [("2026-01-01", 100.0, "archive"), ("2026-01-02", 95.0, "live")], pts)
check("Stalest lists metadata", hs.stalest(5)[0]["url"] == "u")


# --- Endpoints (in-process ASGI) ---
async def asgi(method, path, body=b"", token=None, query=b""):
    headers = [(b"content-type", b"application/json")]
    if token:
        headers.append((b"authorization", f"Bearer {token}".encode()))
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "path": path, "raw_path": path.encode(), "query_string": query,
             "headers": headers, "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 8000), "scheme": "http"}
    out = {"status": 0, "body": b""}
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(msg):
        if msg["type"] == "http.response.start":
            out["status"] = msg["status"]
        elif msg["type"] == "http.response.body":
            out["body"] += msg.get("body", b"")

    await app(scope, receive, send)
    return out["status"], out["body"]


T = app_settings.HEADER_TOKEN
check("auth required", asyncio.run(asgi("GET", "/api/v1/price/capabilities"))[0] in (401, 403))
code, raw = asyncio.run(asgi("GET", "/api/v1/price/capabilities", token=T))
caps = json.loads(raw)
check("capabilities", code == 200 and len(caps["countries"]) > 40 and len(caps["stores"]) > 100, (code, raw[:200]))
code, raw = asyncio.run(asgi("POST", "/api/v1/price/lookup", json.dumps({"url": "http://127.0.0.1/admin", "country": "IN"}).encode(), T))
check("lookup refuses private address", code == 400, (code, raw))
code, raw = asyncio.run(asgi("POST", "/api/v1/price/lookup", json.dumps({"url": "hi"}).encode(), T))
check("lookup validates length", code == 422, (code, raw))
code, raw = asyncio.run(asgi("POST", "/api/v1/price/search", json.dumps({"query": "https://amazon.in/x"}).encode(), T))
check("search refuses links", code == 400 and b"link box" in raw, (code, raw))
body = {"url": "https://www.amazon.in/dp/B09XS7JWHH", "snapshots": [{"timestamp": "20240101000000", "original": "https://evil.example.com/x"}]}
code, raw = asyncio.run(asgi("POST", "/api/v1/price/archive/prices", json.dumps(body).encode(), T))
check("archive refuses copies of other sites", code == 400, (code, raw))
code, raw = asyncio.run(asgi("GET", "/api/v1/price/fx", token=T, query=b"base=US"))
check("fx validates code", code == 422, (code, raw))

if "--live" in sys.argv:
    p = price_service.lookup("https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W", "US")
    check("live Flipkart", p["price"] and p["currency"] == "INR" and p["reach"]["status"] == "not_available", p)
    p = price_service.lookup("https://www.amazon.in/dp/B09XS7JWHH", "IN")
    check("live Amazon India", p["price"] or p["blocked"], p)
    r = price_service.search("sony wh-1000xm5", "IN")
    check("live search India", len(r["results"]) >= 4 and any(x["price"] for x in r["results"]), r["message"])
    fx = price_service.fx("USD")
    check("live rates", fx["rates"].get("INR", 0) > 50, fx["source"])
    idx = price_service.archive_index("https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W")
    check("live archive index", len(idx["snapshots"]) > 5, idx["message"])
    pr = price_service.archive_prices("https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W", idx["snapshots"][:4], 59900, "INR")
    check("live archive prices", len(pr["points"]) >= 1, pr)

print(f"{passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
