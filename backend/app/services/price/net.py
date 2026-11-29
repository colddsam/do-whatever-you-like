"""
Fetching pages people paste: any public shop, but never a private address.

Every hop of a redirect is resolved and checked before we connect (no private, loopback, link-local
or metadata IPs), bodies are size-capped while streaming, and nothing but text is read.
"""

import ipaddress
import logging
import socket
from typing import Optional, Tuple
from urllib.parse import urljoin, urlparse

import requests

from app.config.price import settings
from app.exceptions.price import InvalidPriceInputError, PriceUpstreamError

logger = logging.getLogger(__name__)

# Kept deliberately plain: a fuller "real browser" header set makes Amazon answer with a robot check.
BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
}
# The archive and the rate services are asked politely, as a named client.
API_HEADERS = {"User-Agent": "DoWhateverYouLike-PriceHistory/1.0 (+https://do-whatever-you-like.colddsam.com)", "Accept": "application/json,text/html;q=0.9"}

session = requests.Session()
session.mount("https://", requests.adapters.HTTPAdapter(pool_connections=20, pool_maxsize=40, max_retries=0))


def validate_public_url(url: str) -> str:
    u = (url or "").strip()
    if not u:
        raise InvalidPriceInputError("Paste a link to a product page.")
    if not u.lower().startswith(("http://", "https://")):
        u = "https://" + u
    if len(u) > 2048:
        raise InvalidPriceInputError("That link is too long.")
    p = urlparse(u)
    if p.scheme not in ("http", "https") or not p.hostname or "." not in p.hostname:
        raise InvalidPriceInputError("That doesn't look like a web address. Paste the product page's link.")
    if p.username or p.password:
        raise InvalidPriceInputError("Links with a username or password aren't accepted.")
    if p.port not in (None, 80, 443):
        raise InvalidPriceInputError("Only normal web addresses (no custom ports) can be checked.")
    host = p.hostname.lower()
    if host in ("localhost",) or host.endswith((".local", ".internal", ".localhost")):
        raise InvalidPriceInputError("That address isn't a public shop.")
    try:
        ipaddress.ip_address(host)
        raise InvalidPriceInputError("Paste the shop's web address, not an IP address.")
    except ValueError:
        pass
    return u


def _check_public(host: str, port: int) -> None:
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise InvalidPriceInputError(f"{host} couldn't be found. Check the link.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if not ip.is_global or ip.is_multicast:
            raise InvalidPriceInputError("That address doesn't point to a public shop.")


def fetch_page(url: str, *, timeout: Optional[int] = None, headers: Optional[dict] = None) -> Tuple[int, str, str]:
    """(status, final URL, text) of a public page, following redirects hop by hop."""
    current = validate_public_url(url)
    limit = settings.FETCH_MAX_MB * 1024 * 1024
    for _ in range(settings.MAX_REDIRECTS + 1):
        p = urlparse(current)
        _check_public(p.hostname or "", p.port or (443 if p.scheme == "https" else 80))
        try:
            resp = session.get(current, headers=headers or BROWSER_HEADERS, timeout=(6, timeout or settings.FETCH_TIMEOUT), allow_redirects=False, stream=True)
        except requests.Timeout:
            raise PriceUpstreamError(f"{p.hostname} took too long to answer. Try again.")
        except requests.RequestException as exc:
            logger.info("price fetch failed for %s: %s", p.hostname, exc)
            raise PriceUpstreamError(f"We couldn't reach {p.hostname}. Check the link, or try again.")
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("Location"):
            nxt = urljoin(current, resp.headers["Location"])
            resp.close()
            current = validate_public_url(nxt)
            continue
        ctype = resp.headers.get("Content-Type", "")
        if ctype and not any(t in ctype for t in ("html", "xml", "json", "text")):
            resp.close()
            raise InvalidPriceInputError("That link isn't a web page.")
        chunks, size = [], 0
        try:
            for chunk in resp.iter_content(64 * 1024):
                size += len(chunk)
                if size > limit:
                    break  # Product data sits near the top; a truncated page still parses.
                chunks.append(chunk)
        except requests.RequestException:
            if not chunks:
                raise PriceUpstreamError(f"{p.hostname} stopped answering. Try again.")
        finally:
            resp.close()
        enc = resp.encoding if resp.encoding and resp.encoding.lower() not in ("iso-8859-1",) else "utf-8"
        return resp.status_code, current, b"".join(chunks).decode(enc, errors="replace")
    raise InvalidPriceInputError("That link redirects too many times.")


def get_json(url: str, *, params: Optional[dict] = None, timeout: int = 10) -> object:
    """JSON from a fixed, trusted API (archive index, exchange rates)."""
    resp = session.get(url, params=params, headers=API_HEADERS, timeout=(6, timeout))
    if resp.status_code == 429:
        raise PriceUpstreamError("busy")
    resp.raise_for_status()
    return resp.json() if resp.text.strip() else None
