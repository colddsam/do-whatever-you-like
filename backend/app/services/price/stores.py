"""
Which shop a link belongs to, where that shop sells, and how to search it.

`country` is the ISO code a shop delivers in ("GLOBAL" for shops that sell nearly everywhere).
`intl` marks shops that also ship abroad (often with import duties). `search` is the shop's own search
page; `parser` names a results reader in search.py (shops without one still get a search link).
Unknown shops are placed by their country domain (.de → Germany), or treated as unknown for .com.
"""

from typing import Dict, List, Optional
from urllib.parse import quote_plus

# code: (name, currency)
COUNTRIES: Dict[str, tuple] = {
    "IN": ("India", "INR"), "US": ("United States", "USD"), "GB": ("United Kingdom", "GBP"), "CA": ("Canada", "CAD"),
    "AU": ("Australia", "AUD"), "NZ": ("New Zealand", "NZD"), "DE": ("Germany", "EUR"), "FR": ("France", "EUR"),
    "IT": ("Italy", "EUR"), "ES": ("Spain", "EUR"), "NL": ("Netherlands", "EUR"), "BE": ("Belgium", "EUR"),
    "AT": ("Austria", "EUR"), "IE": ("Ireland", "EUR"), "PT": ("Portugal", "EUR"), "FI": ("Finland", "EUR"),
    "GR": ("Greece", "EUR"), "SE": ("Sweden", "SEK"), "NO": ("Norway", "NOK"), "DK": ("Denmark", "DKK"),
    "PL": ("Poland", "PLN"), "CZ": ("Czechia", "CZK"), "HU": ("Hungary", "HUF"), "RO": ("Romania", "RON"),
    "CH": ("Switzerland", "CHF"), "TR": ("Türkiye", "TRY"), "AE": ("United Arab Emirates", "AED"),
    "SA": ("Saudi Arabia", "SAR"), "EG": ("Egypt", "EGP"), "IL": ("Israel", "ILS"), "ZA": ("South Africa", "ZAR"),
    "NG": ("Nigeria", "NGN"), "KE": ("Kenya", "KES"), "JP": ("Japan", "JPY"), "KR": ("South Korea", "KRW"),
    "CN": ("China", "CNY"), "HK": ("Hong Kong", "HKD"), "TW": ("Taiwan", "TWD"), "SG": ("Singapore", "SGD"),
    "MY": ("Malaysia", "MYR"), "ID": ("Indonesia", "IDR"), "TH": ("Thailand", "THB"), "PH": ("Philippines", "PHP"),
    "VN": ("Vietnam", "VND"), "PK": ("Pakistan", "PKR"), "BD": ("Bangladesh", "BDT"), "LK": ("Sri Lanka", "LKR"),
    "NP": ("Nepal", "NPR"), "BR": ("Brazil", "BRL"), "MX": ("Mexico", "MXN"), "AR": ("Argentina", "ARS"),
    "CL": ("Chile", "CLP"), "CO": ("Colombia", "COP"), "PE": ("Peru", "PEN"), "RU": ("Russia", "RUB"),
    "UA": ("Ukraine", "UAH"),
}

AMAZON = {
    "com": ("US", "USD", True), "in": ("IN", "INR", False), "co.uk": ("GB", "GBP", True), "de": ("DE", "EUR", True),
    "fr": ("FR", "EUR", True), "it": ("IT", "EUR", True), "es": ("ES", "EUR", True), "nl": ("NL", "EUR", False),
    "com.be": ("BE", "EUR", False), "se": ("SE", "SEK", False), "pl": ("PL", "PLN", False), "ca": ("CA", "CAD", True),
    "com.au": ("AU", "AUD", True), "co.jp": ("JP", "JPY", True), "com.mx": ("MX", "MXN", False), "com.br": ("BR", "BRL", False),
    "ae": ("AE", "AED", False), "sa": ("SA", "SAR", False), "eg": ("EG", "EGP", False), "sg": ("SG", "SGD", False),
    "com.tr": ("TR", "TRY", False), "ie": ("IE", "EUR", False),
}


def _amazon() -> List[dict]:
    out = []
    for tld, (cc, cur, intl) in AMAZON.items():
        out.append({
            "id": f"amazon-{cc.lower()}", "name": f"Amazon.{tld}", "hosts": [f"amazon.{tld}"], "country": cc, "currency": cur,
            "intl": intl, "search": f"https://www.amazon.{tld}/s?k={{q}}", "parser": "amazon", "rank": 100,
        })
    return out


def S(id, name, hosts, country, currency=None, search=None, intl=False, parser=None, rank=50) -> dict:
    return {"id": id, "name": name, "hosts": hosts if isinstance(hosts, list) else [hosts], "country": country, "currency": currency,
            "intl": intl, "search": search, "parser": parser, "rank": rank}


STORES: List[dict] = _amazon() + [
    # India
    S("flipkart", "Flipkart", ["flipkart.com", "dl.flipkart.com"], "IN", "INR", "https://www.flipkart.com/search?q={q}", parser="flipkart", rank=98),
    S("myntra", "Myntra", "myntra.com", "IN", "INR", "https://www.myntra.com/{q}", rank=80),
    S("ajio", "AJIO", "ajio.com", "IN", "INR", "https://www.ajio.com/search/?text={q}", rank=70),
    S("croma", "Croma", "croma.com", "IN", "INR", "https://www.croma.com/searchB?q={q}", rank=75),
    S("reliancedigital", "Reliance Digital", "reliancedigital.in", "IN", "INR", "https://www.reliancedigital.in/products?q={q}", rank=72),
    S("tatacliq", "Tata CLiQ", "tatacliq.com", "IN", "INR", "https://www.tatacliq.com/search/?searchCategory=all&text={q}", rank=65),
    S("vijaysales", "Vijay Sales", "vijaysales.com", "IN", "INR", "https://www.vijaysales.com/search-listing?q={q}", rank=60),
    S("nykaa", "Nykaa", ["nykaa.com", "nykaafashion.com"], "IN", "INR", "https://www.nykaa.com/search/result/?q={q}", rank=68),
    S("meesho", "Meesho", "meesho.com", "IN", "INR", "https://www.meesho.com/search?q={q}", rank=66),
    S("jiomart", "JioMart", "jiomart.com", "IN", "INR", "https://www.jiomart.com/search/{q}", rank=64),
    S("snapdeal", "Snapdeal", "snapdeal.com", "IN", "INR", "https://www.snapdeal.com/search?keyword={q}", rank=50),
    S("bigbasket", "BigBasket", "bigbasket.com", "IN", "INR", "https://www.bigbasket.com/ps/?q={q}", rank=50),
    S("firstcry", "FirstCry", "firstcry.com", "IN", "INR", "https://www.firstcry.com/search?q={q}", rank=45),
    S("pepperfry", "Pepperfry", "pepperfry.com", "IN", "INR", "https://www.pepperfry.com/site_product/search?q={q}", rank=40),
    S("apple-in", "Apple India", "apple.com/in", "IN", "INR", rank=40),
    # United States
    S("walmart", "Walmart", "walmart.com", "US", "USD", "https://www.walmart.com/search?q={q}", parser="walmart", rank=95),
    S("bestbuy", "Best Buy", "bestbuy.com", "US", "USD", "https://www.bestbuy.com/site/searchpage.jsp?st={q}", rank=90),
    S("target", "Target", "target.com", "US", "USD", "https://www.target.com/s?searchTerm={q}", rank=88),
    S("ebay-us", "eBay", "ebay.com", "US", "USD", "https://www.ebay.com/sch/i.html?_nkw={q}", intl=True, rank=86),
    S("newegg", "Newegg", "newegg.com", "US", "USD", "https://www.newegg.com/p/pl?d={q}", intl=True, rank=70),
    S("costco", "Costco", "costco.com", "US", "USD", "https://www.costco.com/CatalogSearch?keyword={q}", rank=70),
    S("bhphoto", "B&H Photo", "bhphotovideo.com", "US", "USD", "https://www.bhphotovideo.com/c/search?q={q}", intl=True, rank=60),
    S("homedepot", "The Home Depot", "homedepot.com", "US", "USD", "https://www.homedepot.com/s/{q}", rank=60),
    S("lowes", "Lowe's", "lowes.com", "US", "USD", "https://www.lowes.com/search?searchTerm={q}", rank=55),
    S("macys", "Macy's", "macys.com", "US", "USD", "https://www.macys.com/shop/featured/{q}", intl=True, rank=50),
    S("kohls", "Kohl's", "kohls.com", "US", "USD", "https://www.kohls.com/search.jsp?search={q}", rank=45),
    S("wayfair", "Wayfair", "wayfair.com", "US", "USD", "https://www.wayfair.com/keyword.php?keyword={q}", rank=50),
    S("apple-us", "Apple", "apple.com", "US", "USD", rank=40),
    # United Kingdom
    S("argos", "Argos", "argos.co.uk", "GB", "GBP", "https://www.argos.co.uk/search/{q}/", rank=85),
    S("currys", "Currys", "currys.co.uk", "GB", "GBP", "https://www.currys.co.uk/search?q={q}", rank=82),
    S("johnlewis", "John Lewis", "johnlewis.com", "GB", "GBP", "https://www.johnlewis.com/search?search-term={q}", intl=True, rank=78),
    S("ebay-uk", "eBay UK", "ebay.co.uk", "GB", "GBP", "https://www.ebay.co.uk/sch/i.html?_nkw={q}", intl=True, rank=80),
    S("ao", "AO.com", "ao.com", "GB", "GBP", "https://ao.com/l/search/101/99/?search={q}", rank=60),
    S("very", "Very", "very.co.uk", "GB", "GBP", "https://www.very.co.uk/search/{q}", rank=55),
    S("tesco", "Tesco", "tesco.com", "GB", "GBP", "https://www.tesco.com/groceries/en-GB/search?query={q}", rank=55),
    # Germany / Europe
    S("otto", "OTTO", "otto.de", "DE", "EUR", "https://www.otto.de/suche/{q}/", rank=80),
    S("mediamarkt-de", "MediaMarkt", "mediamarkt.de", "DE", "EUR", "https://www.mediamarkt.de/de/search.html?query={q}", rank=78),
    S("saturn", "Saturn", "saturn.de", "DE", "EUR", "https://www.saturn.de/de/search.html?query={q}", rank=60),
    S("ebay-de", "eBay.de", "ebay.de", "DE", "EUR", "https://www.ebay.de/sch/i.html?_nkw={q}", intl=True, rank=76),
    S("idealo", "idealo (price comparison)", "idealo.de", "DE", "EUR", "https://www.idealo.de/preisvergleich/MainSearchProductCategory.html?q={q}", rank=74),
    S("zalando", "Zalando", ["zalando.de", "zalando.co.uk", "zalando.fr", "zalando.it", "zalando.es", "zalando.nl"], "DE", "EUR", "https://www.zalando.de/katalog/?q={q}", rank=60),
    S("cdiscount", "Cdiscount", "cdiscount.com", "FR", "EUR", "https://www.cdiscount.com/search/10/{q}.html", rank=75),
    S("fnac", "Fnac", "fnac.com", "FR", "EUR", "https://www.fnac.com/SearchResult/ResultList.aspx?Search={q}", rank=72),
    S("darty", "Darty", "darty.com", "FR", "EUR", "https://www.darty.com/nav/recherche?text={q}", rank=60),
    S("bol", "bol.com", ["bol.com"], "NL", "EUR", "https://www.bol.com/nl/nl/s/?searchtext={q}", rank=85),
    S("coolblue", "Coolblue", ["coolblue.nl", "coolblue.be"], "NL", "EUR", "https://www.coolblue.nl/zoeken?query={q}", rank=75),
    S("mediamarkt-es", "MediaMarkt España", "mediamarkt.es", "ES", "EUR", "https://www.mediamarkt.es/es/search.html?query={q}", rank=60),
    S("elcorteingles", "El Corte Inglés", "elcorteingles.es", "ES", "EUR", "https://www.elcorteingles.es/search/?s={q}", rank=60),
    S("unieuro", "Unieuro", "unieuro.it", "IT", "EUR", "https://www.unieuro.it/online/?q={q}", rank=60),
    S("allegro", "Allegro", "allegro.pl", "PL", "PLN", "https://allegro.pl/listing?string={q}", rank=90),
    S("elgiganten", "Elgiganten", ["elgiganten.se", "elgiganten.dk"], "SE", "SEK", "https://www.elgiganten.se/search?q={q}", rank=70),
    S("prisjakt", "Prisjakt (price comparison)", "prisjakt.nu", "SE", "SEK", "https://www.prisjakt.nu/search?search={q}", rank=60),
    S("digitec", "Digitec Galaxus", ["digitec.ch", "galaxus.ch"], "CH", "CHF", "https://www.digitec.ch/en/search?q={q}", rank=80),
    S("trendyol", "Trendyol", "trendyol.com", "TR", "TRY", "https://www.trendyol.com/sr?q={q}", rank=85),
    S("hepsiburada", "Hepsiburada", "hepsiburada.com", "TR", "TRY", "https://www.hepsiburada.com/ara?q={q}", rank=80),
    S("ozon", "Ozon", "ozon.ru", "RU", "RUB", "https://www.ozon.ru/search/?text={q}", rank=85),
    S("wildberries", "Wildberries", "wildberries.ru", "RU", "RUB", "https://www.wildberries.ru/catalog/0/search.aspx?search={q}", rank=80),
    S("rozetka", "Rozetka", "rozetka.com.ua", "UA", "UAH", "https://rozetka.com.ua/search/?text={q}", rank=80),
    # Americas
    S("bestbuy-ca", "Best Buy Canada", "bestbuy.ca", "CA", "CAD", "https://www.bestbuy.ca/en-ca/search?search={q}", rank=80),
    S("walmart-ca", "Walmart Canada", "walmart.ca", "CA", "CAD", "https://www.walmart.ca/search?q={q}", rank=78),
    S("canadiantire", "Canadian Tire", "canadiantire.ca", "CA", "CAD", "https://www.canadiantire.ca/en/search-results.html?q={q}", rank=60),
    S("mercadolibre-mx", "Mercado Libre", "mercadolibre.com.mx", "MX", "MXN", "https://listado.mercadolibre.com.mx/{q}", rank=90),
    S("mercadolivre", "Mercado Livre", "mercadolivre.com.br", "BR", "BRL", "https://lista.mercadolivre.com.br/{q}", rank=90),
    S("mercadolibre-ar", "Mercado Libre Argentina", "mercadolibre.com.ar", "AR", "ARS", "https://listado.mercadolibre.com.ar/{q}", rank=90),
    S("mercadolibre-cl", "Mercado Libre Chile", "mercadolibre.cl", "CL", "CLP", "https://listado.mercadolibre.cl/{q}", rank=85),
    S("mercadolibre-co", "Mercado Libre Colombia", "mercadolibre.com.co", "CO", "COP", "https://listado.mercadolibre.com.co/{q}", rank=85),
    S("magalu", "Magazine Luiza", "magazineluiza.com.br", "BR", "BRL", "https://www.magazineluiza.com.br/busca/{q}/", rank=70),
    S("falabella", "Falabella", ["falabella.com", "falabella.com.pe"], "CL", "CLP", "https://www.falabella.com/falabella-cl/search?Ntt={q}", rank=70),
    # Asia-Pacific
    S("jbhifi", "JB Hi-Fi", "jbhifi.com.au", "AU", "AUD", "https://www.jbhifi.com.au/search?query={q}", rank=80),
    S("ebay-au", "eBay Australia", "ebay.com.au", "AU", "AUD", "https://www.ebay.com.au/sch/i.html?_nkw={q}", intl=True, rank=75),
    S("kogan", "Kogan", "kogan.com", "AU", "AUD", "https://www.kogan.com/au/shop/?q={q}", rank=65),
    S("harveynorman", "Harvey Norman", "harveynorman.com.au", "AU", "AUD", "https://www.harveynorman.com.au/catalogsearch/result/?q={q}", rank=60),
    S("bigw", "BIG W", "bigw.com.au", "AU", "AUD", "https://www.bigw.com.au/search?text={q}", rank=55),
    S("trademe", "Trade Me", "trademe.co.nz", "NZ", "NZD", "https://www.trademe.co.nz/a/search?search_string={q}", rank=70),
    S("noelleeming", "Noel Leeming", "noelleeming.co.nz", "NZ", "NZD", "https://www.noelleeming.co.nz/search?q={q}", rank=60),
    S("rakuten-jp", "Rakuten", "rakuten.co.jp", "JP", "JPY", "https://search.rakuten.co.jp/search/mall/{q}/", rank=85),
    S("yodobashi", "Yodobashi", "yodobashi.com", "JP", "JPY", "https://www.yodobashi.com/?word={q}", rank=70),
    S("coupang", "Coupang", "coupang.com", "KR", "KRW", "https://www.coupang.com/np/search?q={q}", rank=90),
    S("gmarket", "Gmarket", "gmarket.co.kr", "KR", "KRW", "https://browse.gmarket.co.kr/search?keyword={q}", rank=70),
    S("jd", "JD.com", "jd.com", "CN", "CNY", "https://search.jd.com/Search?keyword={q}", rank=85),
    S("tmall", "Tmall / Taobao", ["tmall.com", "taobao.com"], "CN", "CNY", "https://s.taobao.com/search?q={q}", rank=85),
    S("shopee-sg", "Shopee Singapore", "shopee.sg", "SG", "SGD", "https://shopee.sg/search?keyword={q}", rank=85),
    S("shopee-my", "Shopee Malaysia", "shopee.com.my", "MY", "MYR", "https://shopee.com.my/search?keyword={q}", rank=85),
    S("shopee-id", "Shopee Indonesia", "shopee.co.id", "ID", "IDR", "https://shopee.co.id/search?keyword={q}", rank=85),
    S("shopee-th", "Shopee Thailand", "shopee.co.th", "TH", "THB", "https://shopee.co.th/search?keyword={q}", rank=85),
    S("shopee-ph", "Shopee Philippines", "shopee.ph", "PH", "PHP", "https://shopee.ph/search?keyword={q}", rank=85),
    S("shopee-vn", "Shopee Vietnam", "shopee.vn", "VN", "VND", "https://shopee.vn/search?keyword={q}", rank=85),
    S("shopee-tw", "Shopee Taiwan", "shopee.tw", "TW", "TWD", "https://shopee.tw/search?keyword={q}", rank=80),
    S("lazada-sg", "Lazada Singapore", "lazada.sg", "SG", "SGD", "https://www.lazada.sg/catalog/?q={q}", rank=80),
    S("lazada-my", "Lazada Malaysia", "lazada.com.my", "MY", "MYR", "https://www.lazada.com.my/catalog/?q={q}", rank=80),
    S("lazada-id", "Lazada Indonesia", "lazada.co.id", "ID", "IDR", "https://www.lazada.co.id/catalog/?q={q}", rank=78),
    S("lazada-th", "Lazada Thailand", "lazada.co.th", "TH", "THB", "https://www.lazada.co.th/catalog/?q={q}", rank=80),
    S("lazada-ph", "Lazada Philippines", "lazada.com.ph", "PH", "PHP", "https://www.lazada.com.ph/catalog/?q={q}", rank=80),
    S("lazada-vn", "Lazada Vietnam", "lazada.vn", "VN", "VND", "https://www.lazada.vn/catalog/?q={q}", rank=78),
    S("tokopedia", "Tokopedia", "tokopedia.com", "ID", "IDR", "https://www.tokopedia.com/search?q={q}", rank=82),
    S("daraz-pk", "Daraz Pakistan", "daraz.pk", "PK", "PKR", "https://www.daraz.pk/catalog/?q={q}", rank=90),
    S("daraz-bd", "Daraz Bangladesh", "daraz.com.bd", "BD", "BDT", "https://www.daraz.com.bd/catalog/?q={q}", rank=90),
    S("daraz-lk", "Daraz Sri Lanka", "daraz.lk", "LK", "LKR", "https://www.daraz.lk/catalog/?q={q}", rank=90),
    S("daraz-np", "Daraz Nepal", "daraz.com.np", "NP", "NPR", "https://www.daraz.com.np/catalog/?q={q}", rank=90),
    # Middle East & Africa
    S("noon-ae", "noon", "noon.com", "AE", "AED", "https://www.noon.com/uae-en/search/?q={q}", rank=90),
    S("sharafdg", "Sharaf DG", "uae.sharafdg.com", "AE", "AED", "https://uae.sharafdg.com/?q={q}", rank=60),
    S("jarir", "Jarir", "jarir.com", "SA", "SAR", "https://www.jarir.com/sa-en/catalogsearch/result?search={q}", rank=70),
    S("jumia-ng", "Jumia Nigeria", "jumia.com.ng", "NG", "NGN", "https://www.jumia.com.ng/catalog/?q={q}", rank=90),
    S("jumia-ke", "Jumia Kenya", "jumia.co.ke", "KE", "KES", "https://www.jumia.co.ke/catalog/?q={q}", rank=90),
    S("jumia-eg", "Jumia Egypt", "jumia.com.eg", "EG", "EGP", "https://www.jumia.com.eg/catalog/?q={q}", rank=85),
    S("takealot", "Takealot", "takealot.com", "ZA", "ZAR", "https://www.takealot.com/all?qsearch={q}", rank=90),
    S("ksp", "KSP", "ksp.co.il", "IL", "ILS", "https://ksp.co.il/web/search?q={q}", rank=60),
    # Sell almost everywhere
    S("aliexpress", "AliExpress", ["aliexpress.com", "aliexpress.us", "aliexpress.ru"], "GLOBAL", None, "https://www.aliexpress.com/w/wholesale-{q}.html", intl=True, rank=70),
    S("temu", "Temu", "temu.com", "GLOBAL", None, "https://www.temu.com/search_result.html?search_key={q}", intl=True, rank=60),
    S("shein", "SHEIN", "shein.com", "GLOBAL", None, "https://www.shein.com/pdsearch/{q}/", intl=True, rank=55),
    S("etsy", "Etsy", "etsy.com", "GLOBAL", None, "https://www.etsy.com/search?q={q}", intl=True, rank=55),
    S("ebay", "eBay (international)", ["ebay.ca", "ebay.fr", "ebay.it", "ebay.es", "ebay.at", "ebay.ch", "ebay.ie", "ebay.nl", "ebay.pl"], "GLOBAL", None, intl=True, rank=40),
]

# Country domains we can read a country from when the shop isn't in the list.
CC_TLDS = {
    "co.in": "IN", "in": "IN", "co.uk": "GB", "uk": "GB", "ca": "CA", "com.au": "AU", "au": "AU", "co.nz": "NZ", "nz": "NZ",
    "de": "DE", "fr": "FR", "it": "IT", "es": "ES", "nl": "NL", "be": "BE", "at": "AT", "ie": "IE", "pt": "PT", "fi": "FI",
    "gr": "GR", "se": "SE", "no": "NO", "dk": "DK", "pl": "PL", "cz": "CZ", "hu": "HU", "ro": "RO", "ch": "CH",
    "com.tr": "TR", "tr": "TR", "ae": "AE", "sa": "SA", "com.sa": "SA", "eg": "EG", "com.eg": "EG", "co.il": "IL", "il": "IL",
    "co.za": "ZA", "za": "ZA", "com.ng": "NG", "ng": "NG", "co.ke": "KE", "ke": "KE", "co.jp": "JP", "jp": "JP",
    "co.kr": "KR", "kr": "KR", "cn": "CN", "com.cn": "CN", "hk": "HK", "com.hk": "HK", "tw": "TW", "com.tw": "TW",
    "sg": "SG", "com.sg": "SG", "my": "MY", "com.my": "MY", "co.id": "ID", "id": "ID", "co.th": "TH", "th": "TH",
    "ph": "PH", "com.ph": "PH", "vn": "VN", "com.vn": "VN", "pk": "PK", "com.pk": "PK", "com.bd": "BD", "bd": "BD",
    "lk": "LK", "np": "NP", "com.np": "NP", "com.br": "BR", "br": "BR", "com.mx": "MX", "mx": "MX", "com.ar": "AR",
    "ar": "AR", "cl": "CL", "com.co": "CO", "co": "CO", "pe": "PE", "com.pe": "PE", "ru": "RU", "ua": "UA", "com.ua": "UA",
}


def _host(host: str) -> str:
    host = (host or "").lower().strip(".")
    return host[4:] if host.startswith("www.") else host


def find_store(host: str, path: str = "") -> Optional[dict]:
    """The registry entry for a link's host (longest match wins, so amazon.com.au beats amazon.com)."""
    h = _host(host)
    best, best_len = None, 0
    for s in STORES:
        for sh in s["hosts"]:
            base, _, prefix = sh.partition("/")
            if h == base or h.endswith("." + base):
                if prefix and not path.lower().lstrip("/").startswith(prefix):
                    continue
                score = len(sh)
                if score > best_len:
                    best, best_len = s, score
    return best


def country_from_host(host: str) -> Optional[str]:
    h = _host(host)
    parts = h.split(".")
    for n in (2, 1):
        if len(parts) > n:
            tld = ".".join(parts[-n:])
            if tld in CC_TLDS:
                return CC_TLDS[tld]
    return None


# Currencies used by exactly one country in our list: a shop on a .com that prices in INR sells in India.
UNIQUE_CURRENCY = {cur: cc for cc, (_, cur) in COUNTRIES.items() if cur not in ("EUR", "USD") and sum(1 for _, c in COUNTRIES.values() if c == cur) == 1}


def store_for(host: str, path: str = "") -> dict:
    """A store record for any host: from the registry, or built from its domain."""
    s = find_store(host, path)
    if s:
        return s
    h = _host(host)
    cc = country_from_host(h)
    name = h.split(".")[0].replace("-", " ").title() if h else "Shop"
    return {"id": h or "unknown", "name": name, "hosts": [h], "country": cc or "UNKNOWN", "currency": COUNTRIES.get(cc, (None, None))[1] if cc else None,
            "intl": False, "search": None, "parser": None, "rank": 0}


def stores_in(country: str, include_global: bool = True) -> List[dict]:
    cc = (country or "").upper()
    out = [s for s in STORES if s["country"] == cc or (include_global and s["country"] == "GLOBAL")]
    return sorted(out, key=lambda s: (-(s["country"] == cc), -s["rank"]))


def search_link(store: dict, query: str) -> Optional[str]:
    if not store.get("search"):
        return None
    tpl = store["search"]
    in_path = tpl.find("{q}") < (tpl.find("?") if "?" in tpl else len(tpl))
    # Path-style searches (Mercado Libre, Myntra, Argos…) take words joined by hyphens.
    q = "-".join(quote_plus(w) for w in query.split()) if in_path else quote_plus(query)
    return tpl.replace("{q}", q)


def public_store(s: dict) -> dict:
    return {"id": s["id"], "name": s["name"], "country": s["country"], "currency": s.get("currency"), "ships_intl": bool(s.get("intl"))}
