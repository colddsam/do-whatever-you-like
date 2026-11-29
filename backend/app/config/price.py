from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class PriceSettings(BaseSettings):
    """
    Price history & buy-time checker (/tools/price-history).

    Nothing heavy runs here and nothing is written to disk. A product page is fetched once (SSRF-safe,
    size-capped), its price read from the page's own structured data, and past prices come from the
    Internet Archive's Wayback Machine (free, no key). Exchange rates come from Frankfurter (ECB) with
    open.er-api.com as the fallback. Every lookup can also add a dated price to a shared history:
    a free Upstash Redis database when its REST URL and token are set, otherwise this process's memory.
    """

    # Shared, durable price history (optional). The free Upstash plan is plenty: one small hash per product.
    REDIS_REST_URL: str = Field(default="", validation_alias=AliasChoices("PRICE_REDIS_REST_URL", "UPSTASH_REDIS_REST_URL"))
    REDIS_REST_TOKEN: str = Field(default="", validation_alias=AliasChoices("PRICE_REDIS_REST_TOKEN", "UPSTASH_REDIS_REST_TOKEN"))
    # Products whose shared history is kept (oldest dropped first) and days of points per product.
    MAX_TRACKED_PRODUCTS: int = 20000
    MAX_POINTS_PER_PRODUCT: int = 1500
    MEMORY_MAX_PRODUCTS: int = 3000

    FETCH_TIMEOUT: int = 18
    FETCH_MAX_MB: int = 8
    MAX_REDIRECTS: int = 5

    # Wayback Machine: the index is slow (10-30 s), each snapshot 3-30 s, so the browser asks for a few at a time.
    ARCHIVE_INDEX_TIMEOUT: int = 24
    ARCHIVE_SNAPSHOT_TIMEOUT: int = 22
    ARCHIVE_MAX_SNAPSHOTS: int = 36
    ARCHIVE_BATCH: int = 4
    ARCHIVE_YEARS: int = 8

    SEARCH_TIMEOUT: int = 14
    SEARCH_MAX_RESULTS: int = 8
    FX_TTL_SECONDS: int = 6 * 3600

    # Optional: a free cron (cron-job.org etc.) can POST /price/refresh to keep popular products' history fresh.
    REFRESH_MAX_PRODUCTS: int = 25
    DEBUG: bool = False

    model_config = SettingsConfigDict(env_prefix="PRICE_", env_file=".env", env_file_encoding="utf-8", extra="ignore", populate_by_name=True)


settings = PriceSettings()
