from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

Availability = Literal["in_stock", "out_of_stock", "preorder", "limited", "unknown"]
Reach = Literal["available", "ships_to_you", "may_ship", "not_available", "unknown"]


class LookupRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=2048, description="A product page on any online shop.", examples=["https://www.amazon.in/dp/B09XS7JWHH"])
    country: str = Field("", max_length=2, description="Where you shop (ISO 3166 code). Used to say if the product reaches you.", examples=["IN"])


class SearchRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=200, examples=["sony wh-1000xm5"])
    country: str = Field("", max_length=2, examples=["IN"])


class ArchiveIndexRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=2048)
    alt_urls: List[str] = Field(default_factory=list, max_length=3, description="Other addresses of the same page (lookup's archive_alt_urls).")


class ArchiveSnapshot(BaseModel):
    timestamp: str = Field(..., pattern=r"^\d{14}$")
    original: str = Field(..., max_length=2048)


class ArchivePricesRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=2048, description="The product page the snapshots belong to.")
    snapshots: List[ArchiveSnapshot] = Field(..., min_length=1, max_length=6)
    reference_price: Optional[float] = Field(None, gt=0, description="Today's price, to drop archived prices that clearly belong to another item.")
    currency: Optional[str] = Field(None, max_length=3)


class PricePoint(BaseModel):
    date: str = Field(..., description="YYYY-MM-DD")
    price: float
    source: Literal["live", "archive", "shared"] = "shared"


class StoreInfo(BaseModel):
    id: str
    name: str
    country: str = Field(..., description="ISO code, or GLOBAL for shops that sell everywhere.")
    currency: Optional[str] = None
    ships_intl: bool = False


class ReachInfo(BaseModel):
    status: Reach
    user_country: Optional[str] = None
    message: str
    local_stores: List[Dict[str, str]] = Field(default_factory=list, description="Shops in your country, each with a search link for this product.")


class Product(BaseModel):
    key: str = Field(..., description="Stable id for this product (shop + product id).")
    url: str
    canonical_url: str
    store: StoreInfo
    title: Optional[str] = None
    image: Optional[str] = None
    brand: Optional[str] = None
    price: Optional[float] = None
    list_price: Optional[float] = Field(None, description="The crossed-out 'was' / MRP price the shop shows, if any.")
    currency: Optional[str] = None
    availability: Availability = "unknown"
    rating: Optional[float] = None
    reviews: Optional[int] = None
    method: Optional[str] = Field(None, description="Where the price was read from (structured data, meta tags, shop layout).")
    blocked: bool = Field(False, description="The shop showed a robot check instead of the page.")
    note: Optional[str] = None
    reach: ReachInfo
    history: List[PricePoint] = Field(default_factory=list, description="Dated prices already known for this product.")
    archive_url: str = Field(..., description="Pass this to /price/archive/index to load older prices.")
    archive_alt_urls: List[str] = Field(default_factory=list, description="Other addresses of the same page, for a wider archive search.")
    asin: Optional[str] = Field(None, description="Amazon's product id, for Amazon's own daily price chart.")


class SearchResult(BaseModel):
    title: str
    url: str
    store: str
    store_name: str
    price: Optional[float] = None
    currency: Optional[str] = None
    image: Optional[str] = None


class StoreLink(BaseModel):
    store: str
    name: str
    url: str


class SearchResponse(BaseModel):
    query: str
    country: Optional[str] = None
    results: List[SearchResult]
    links: List[StoreLink] = Field(default_factory=list, description="Search this on other shops that sell in your country.")
    message: Optional[str] = None


class ArchiveIndexResponse(BaseModel):
    snapshots: List[ArchiveSnapshot]
    total: int = Field(..., description="Captures the archive holds for this page (before sampling).")
    message: Optional[str] = None


class ArchivePricesResponse(BaseModel):
    points: List[PricePoint]
    checked: int
    dropped: int = Field(0, description="Snapshots whose price didn't look like this product (another variant or currency).")
    busy: bool = Field(False, description="The archive asked us to slow down: try the rest later.")


class FxResponse(BaseModel):
    base: str
    date: Optional[str] = None
    rates: Dict[str, float]
    source: str


class CountryInfo(BaseModel):
    code: str
    name: str
    currency: str


class PriceCapabilities(BaseModel):
    shared_history: bool = Field(..., description="Prices seen by anyone are kept for everyone (a free Redis database is set up).")
    countries: List[CountryInfo]
    stores: List[StoreInfo]


class RefreshResponse(BaseModel):
    checked: int
    updated: int
