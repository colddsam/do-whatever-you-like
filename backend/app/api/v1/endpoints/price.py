"""
Price history & buy-time checker (/tools/price-history).

GET  /price/capabilities     countries, shops, and whether shared history is on
POST /price/lookup           {"url", "country"} → the product, today's price, where it can be bought, known history
POST /price/search           {"query", "country"} → products found on shops in that country + search links
POST /price/archive/index    {"url"} → archived copies of the page (one a month), for past prices
POST /price/archive/prices   {"url", "snapshots": [...≤6]} → the price in each copy
GET  /price/fx?base=USD      exchange rates (cached 6 h)
POST /price/refresh          re-read the least recently seen products (for an optional free cron)

No files, no models: small HTML reads and JSON, all in worker threads.
"""

import logging

from fastapi import APIRouter, Query
from starlette.concurrency import run_in_threadpool

from app.exceptions.base import AppBaseException
from app.exceptions.price import PriceProcessingError
from app.schemas.price import (
    ArchiveIndexRequest, ArchiveIndexResponse, ArchivePricesRequest, ArchivePricesResponse, FxResponse, LookupRequest,
    PriceCapabilities, Product, RefreshResponse, SearchRequest, SearchResponse,
)
from app.services.price import price_service

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/price", tags=["Price history"])


async def _run(fn, *args, failed: str):
    try:
        return await run_in_threadpool(fn, *args)
    except AppBaseException:
        raise
    except Exception as exc:
        logger.error("price %s failed: %s", fn.__name__, exc)
        raise PriceProcessingError(failed)


@router.get("/capabilities", response_model=PriceCapabilities, summary="Countries and shops the price checker knows")
async def capabilities():
    return price_service.capabilities()


@router.post("/lookup", response_model=Product, summary="Read a product's price, stock and history from its link")
async def lookup(req: LookupRequest):
    return await _run(price_service.lookup, req.url, req.country, failed="We couldn't read that product. Try again.")


@router.post("/search", response_model=SearchResponse, summary="Search shops in your country for a product")
async def search(req: SearchRequest):
    return await _run(price_service.search, req.query, req.country, failed="We couldn't search the shops just now. Try again.")


@router.post("/archive/index", response_model=ArchiveIndexResponse, summary="Archived copies of a product page")
async def archive_index(req: ArchiveIndexRequest):
    return await _run(price_service.archive_index, req.url, req.alt_urls, failed="We couldn't reach the Internet Archive. Try again.")


@router.post("/archive/prices", response_model=ArchivePricesResponse, summary="The price in each archived copy")
async def archive_prices(req: ArchivePricesRequest):
    snaps = [s.model_dump() for s in req.snapshots]
    return await _run(price_service.archive_prices, req.url, snaps, req.reference_price, req.currency, failed="We couldn't read the archived prices. Try again.")


@router.get("/fx", response_model=FxResponse, summary="Exchange rates for converting prices")
async def fx(base: str = Query("USD", min_length=3, max_length=3)):
    return await _run(price_service.fx, base, failed="Exchange rates aren't available right now.")


@router.post("/refresh", response_model=RefreshResponse, summary="Re-check the least recently seen products")
async def refresh():
    return await _run(price_service.refresh, failed="Refresh failed.")
