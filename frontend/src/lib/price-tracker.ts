/**
 * Price history & buy-time checker (/tools/price-history): API calls, the buy-or-wait analysis,
 * the shopping-sale calendar and the on-device watchlist.
 *
 * The analysis is deterministic and runs here, so it updates live as archived prices arrive and
 * never needs an AI or paid API. It weighs where today's price sits in its own history, the recent
 * trend, how often it has been cheaper, whether the "was" price was ever real, the next big sale in
 * the shopper's country (dates computed for any year, so the calendar never goes stale) and the
 * product's release cycle.
 */

// ---------- Types ----------

export type Availability = "in_stock" | "out_of_stock" | "preorder" | "limited" | "unknown";
export type Reach = "available" | "ships_to_you" | "may_ship" | "not_available" | "unknown";
/** similar: an archived price of the same model and size on another listing (another colour or seller). */
export type PointSource = "live" | "archive" | "shared" | "you" | "similar";

export type PricePoint = { date: string; price: number; source: PointSource };

export type StoreInfo = { id: string; name: string; country: string; currency?: string | null; ships_intl: boolean };

export type Product = {
  key: string;
  url: string;
  canonical_url: string;
  store: StoreInfo;
  title?: string | null;
  image?: string | null;
  brand?: string | null;
  price?: number | null;
  list_price?: number | null;
  currency?: string | null;
  availability: Availability;
  rating?: number | null;
  reviews?: number | null;
  method?: string | null;
  blocked: boolean;
  note?: string | null;
  reach: { status: Reach; user_country?: string | null; message: string; local_stores: { store: string; name: string; url: string }[] };
  history: PricePoint[];
  archive_url: string;
  archive_alt_urls?: string[];
  asin?: string | null;
};

export type SearchResult = { title: string; url: string; store: string; store_name: string; price?: number | null; currency?: string | null; image?: string | null };
export type SearchResponse = { query: string; country?: string | null; results: SearchResult[]; links: { store: string; name: string; url: string }[]; message?: string | null };
export type Snapshot = { timestamp: string; original: string };
export type Country = { code: string; name: string; currency: string };
export type Capabilities = { shared_history: boolean; countries: Country[]; stores: StoreInfo[] };
export type Fx = { base: string; date?: string | null; rates: Record<string, number>; source: string };

// ---------- API ----------

class PriceToolError extends Error {}

async function call<T>(action: string, init?: { body?: unknown; query?: string; signal?: AbortSignal }): Promise<T> {
  const url = `/api/tools/price/${action}${init?.query ? `?${init.query}` : ""}`;
  const opts: RequestInit = init?.body !== undefined
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body), signal: init.signal }
    : { signal: init?.signal };
  let res = await fetch(url, opts);
  // A sleeping free-tier server can miss the first deadline while it boots; it's up by the retry.
  if (res.status === 502 || res.status === 504) res = await fetch(url, opts);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new PriceToolError((body && typeof body.detail === "string" && body.detail) || "Something went wrong. Try again.");
  return body as T;
}

export const loadCapabilities = (signal?: AbortSignal) => call<Capabilities>("capabilities", { signal });
export const detectCountry = (signal?: AbortSignal) => call<{ country: string | null }>("country", { signal }).then((r) => r.country).catch(() => null);
export const lookupProduct = (url: string, country: string, signal?: AbortSignal) => call<Product>("lookup", { body: { url, country }, signal });
export const searchProducts = (query: string, country: string, signal?: AbortSignal) => call<SearchResponse>("search", { body: { query, country }, signal });
export const archiveIndex = (url: string, altUrls: string[] = [], signal?: AbortSignal) =>
  call<{ snapshots: Snapshot[]; total: number; message?: string | null }>("archive-index", { body: { url, alt_urls: altUrls.slice(0, 3) }, signal });

// ---------- Matching the same product across shops ----------

// Decimals stay one token ("15.40 cm" is not the model number 15).
const norm = (s: string) => s.toLowerCase().replace(/(\d)[.,](\d)/g, "$1d$2").replace(/[^a-z0-9]+/g, " ").trim();

/** Search words, with a dashed model code kept whole ("wh-1000xm5" → "wh1000xm5"). */
export function matchTerms(query: string): string[] {
  const out: string[] = [];
  for (const w of query.toLowerCase().split(/\s+/)) {
    const squashed = w.replace(/[^a-z0-9]/g, "");
    if (w.includes("-") && /\d/.test(squashed) && /[a-z]/.test(squashed)) out.push(squashed);
    else out.push(...norm(w).split(" ").filter((t) => t.length >= 2 || /^\d+$/.test(t)));
  }
  return out;
}

/** Share of the terms found in a name: whole words, or a model code with or without its dashes. */
export function matchScore(title: string, terms: string[]): number {
  if (!terms.length) return 1;
  const t = ` ${norm(title)} `;
  const squashed = t.replace(/ /g, "");
  return terms.filter((w) => t.includes(` ${w} `) || (/\d/.test(w) && /[a-z]/.test(w) && squashed.includes(w))).length / terms.length;
}

/**
 * A short search for the same product elsewhere: brand, model and size words, without the marketing
 * ("Apple 2026 MacBook Air 13″ Laptop with M5 chip: AI and…" → "Apple 2026 MacBook Air 13 Laptop with M5").
 */
export function compareQuery(title: string): string {
  const terms = coreTerms(title);
  // A model code ("wh1000xm5", "m5") ends the useful part: shop searches get worse with every extra word.
  const code = terms.findIndex((t) => /\d/.test(t) && /[a-z]/.test(t));
  return terms.slice(0, code >= 0 ? Math.min(code + 1, 6) : 6).join(" ");
}

// Words every listing has, which say nothing about which product it is.
const GENERIC = new Set([
  "with", "and", "for", "the", "of", "in", "a", "an", "to", "by", "new", "latest", "original", "genuine", "laptop", "notebook", "smartphone", "mobile",
  "phone", "wireless", "bluetooth", "inch", "inches", "cm", "edition", "chip", "version", "model", "pack", "combo", "free", "official", "india", "online",
]);

/** The words that identify a product: brand, line, model and size, from the name before the marketing. */
export function coreTerms(title: string): string[] {
  const head = title.split(/[:|(\[–—,;]| - /)[0];
  return matchTerms(head).filter((t) => !GENERIC.has(t));
}

const ACCESSORY = /\b(case|cover|skin|sleeve|protector|screen guard|tempered|glass|charger|adapter|cable|stand|strap|band|film|decal|sticker|pouch|holder|mount|replacement|compatible with|for (apple|samsung|iphone|macbook|ipad|galaxy|pixel|sony))\b/i;

// Words that make a different model of the same line.
const MODEL_WORDS = new Set(["plus", "pro", "max", "ultra", "mini", "lite", "fe", "neo", "slim", "se", "xl"]);

/** The screen size in inches a listing names ("13″", "13.6 inch", "55-inch"), if any. */
function screenSize(title: string): number | null {
  const m = title.match(/\b(\d{1,2}(?:\.\d)?)\s?(?:″|"|''|-?inch(?:es)?\b|in\b)/i);
  return m ? Number(m[1]) : null;
}

/** Storage and memory sizes named in a listing ("16GB", "1 TB"): different sizes are different versions. */
export function specSizes(title: string): Set<string> {
  const out = new Set<string>();
  for (const m of title.toLowerCase().matchAll(/\b(\d+(?:\.\d+)?)\s?(gb|tb)\b/g)) out.add(`${Number(m[1])}${m[2]}`);
  return out;
}

/**
 * Is a search result the same product as the one shown? "same", "variant" (another size of it), or null.
 * Accessories, other models and prices far from this one are left out.
 */
export function sameProduct(title: string, price: number | null | undefined, other: { title: string; price?: number | null }, otherPrice?: number | null): "same" | "variant" | null {
  if (ACCESSORY.test(other.title) && !ACCESSORY.test(title)) return null;
  const terms = coreTerms(title);
  if (terms.length) {
    // Shops often leave the brand out ("iPhone 15 (256 GB)"), so a missing first word doesn't count against a match.
    const rest = terms.slice(1);
    const ok = matchScore(other.title, terms) >= 0.75 || (rest.length >= 2 && matchScore(other.title, rest) >= 0.75);
    if (!ok) return null;
  }
  // "iPhone 15 Plus" is not "iPhone 15", and a 15″ laptop is not the 13″ one.
  const mineWords = new Set(norm(title).split(" "));
  const theirWords = new Set(norm(other.title).split(" "));
  if ([...MODEL_WORDS].some((w) => mineWords.has(w) !== theirWords.has(w))) return null;
  const a = screenSize(title);
  const b = screenSize(other.title);
  if (a && b && Math.abs(a - b) >= 0.5) return null;
  const theirs = otherPrice ?? other.price;
  if (price && theirs && (theirs < price * 0.5 || theirs > price * 2)) return null;
  const mine = specSizes(title);
  const sizes = specSizes(other.title);
  if (mine.size && sizes.size && ![...sizes].every((s) => mine.has(s))) return "variant";
  return "same";
}

// ---------- Amazon's own daily price chart (Keepa) ----------

// Keepa's marketplace ids for the Amazon storefronts it tracks.
const KEEPA_DOMAIN: Record<string, number> = {
  "amazon-us": 1, "amazon-gb": 2, "amazon-de": 3, "amazon-fr": 4, "amazon-jp": 5, "amazon-ca": 6, "amazon-it": 8, "amazon-es": 9,
  "amazon-in": 10, "amazon-mx": 11, "amazon-br": 12,
};

/** A public chart image of an Amazon product's daily price, or null for other shops. */
export function keepaChart(asin: string | null | undefined, storeId: string, days: number): { image: string; page: string } | null {
  const domain = KEEPA_DOMAIN[storeId];
  if (!asin || !domain || !/^[A-Z0-9]{10}$/.test(asin)) return null;
  const range = Number.isFinite(days) ? Math.round(days) : 1825;
  return {
    image: `https://graph.keepa.com/pricehistory.png?asin=${asin}&domain=${domain}&range=${range}&width=900&height=340&amazon=1&new=1`,
    page: `https://keepa.com/#!product/${domain}-${asin}`,
  };
}
export const archivePrices = (url: string, snapshots: Snapshot[], reference: number | null, currency: string | null, signal?: AbortSignal) =>
  call<{ points: PricePoint[]; checked: number; dropped: number; busy: boolean }>("archive-prices", {
    body: { url, snapshots, reference_price: reference || undefined, currency: currency || undefined },
    signal,
  });
export const loadFx = (base: string, signal?: AbortSignal) => call<Fx>("fx", { query: `base=${encodeURIComponent(base)}`, signal });

/** Checks a pasted link in the browser before calling the server. Returns the cleaned URL or an error message. */
export function checkLink(raw: string): { url: string } | { error: string } {
  const text = raw.trim();
  // People paste whole share messages ("Check this out! https://amzn.in/d/xyz"): take the link out of them.
  const found = text.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? (/^[\w-]+(\.[\w-]+)+\//.test(text) ? `https://${text.split(/\s/)[0]}` : "");
  if (!found) return { error: "Paste a link to a product page (it starts with https://)." };
  try {
    const u = new URL(found);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw new Error();
    return { url: u.toString() };
  } catch {
    return { error: "That link doesn't look right. Copy it again from the shop's page." };
  }
}

// ---------- Money ----------

export function formatMoney(value: number | null | undefined, currency?: string | null, opts: { compact?: boolean } = {}): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const cur = currency && /^[A-Z]{3}$/.test(currency) ? currency : undefined;
  const whole = Math.abs(value) >= 1000 || Number.isInteger(value);
  try {
    return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", {
      style: cur ? "currency" : "decimal",
      currency: cur,
      maximumFractionDigits: whole ? 0 : 2,
      minimumFractionDigits: 0,
      notation: opts.compact && Math.abs(value) >= 100000 ? "compact" : "standard",
    }).format(value);
  } catch {
    return `${cur ? `${cur} ` : ""}${value.toLocaleString()}`;
  }
}

export function convert(value: number, from: string | null | undefined, to: string | null | undefined, fx: Fx | null): number | null {
  if (!from || !to || from === to) return value;
  if (!fx) return null;
  if (fx.base === from && fx.rates[to]) return value * fx.rates[to];
  if (fx.rates[from] && fx.rates[to]) return (value / fx.rates[from]) * fx.rates[to];
  return null;
}

export const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;

// ---------- Dates ----------

const DAY = 86_400_000;
const iso = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
export const parseDay = (s: string) => new Date(`${s}T00:00:00Z`);
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY);
export function formatDay(s: string | Date, withYear = true): string {
  const d = typeof s === "string" ? parseDay(s) : s;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: withYear ? "numeric" : undefined, timeZone: "UTC" });
}

/** The nth weekday (0 = Sunday) of a month; n = -1 is the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  if (n > 0) {
    const first = utc(year, month, 1);
    return utc(year, month, 1 + ((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7);
  }
  const last = utc(year, month + 1, 0);
  return utc(year, month, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

// Lunar festivals can't be computed simply; these tables run to 2035 and later years fall back to an estimate.
const DIWALI: Record<number, string> = {
  2024: "2024-11-01", 2025: "2025-10-20", 2026: "2026-11-08", 2027: "2027-10-29", 2028: "2028-10-17", 2029: "2029-11-05",
  2030: "2030-10-26", 2031: "2031-11-14", 2032: "2032-11-02", 2033: "2033-10-22", 2034: "2034-11-10", 2035: "2035-10-30",
};
const EID_AL_FITR: Record<number, string> = {
  2025: "2025-03-30", 2026: "2026-03-20", 2027: "2027-03-09", 2028: "2028-02-26", 2029: "2029-02-14", 2030: "2030-02-04",
  2031: "2031-01-24", 2032: "2032-01-14", 2033: "2033-01-02", 2034: "2034-12-12", 2035: "2035-12-01",
};

// ---------- Product categories ----------

export type Category = "phone" | "laptop" | "tablet" | "tv" | "audio" | "wearable" | "camera" | "gaming" | "appliance" | "fashion" | "beauty" | "home" | "grocery" | "books" | "toys" | "other";

const CATEGORY_RULES: [Category, RegExp][] = [
  ["phone", /\b(i ?phone|galaxy [sazm]\d|pixel \d|smartphone|mobile phone|oneplus \d|redmi|realme|vivo|oppo|iqoo|motorola|moto g|nothing phone|\d+ ?gb ram.*\d+ ?gb (storage|rom))\b/i],
  ["laptop", /\b(laptop|notebook|macbook|chromebook|thinkpad|ideapad|vivobook|zenbook|inspiron|pavilion|rog |legion|aspire)\b/i],
  ["tablet", /\b(ipad|tablet|galaxy tab|kindle|e-?reader)\b/i],
  ["tv", /\b(tv|television|oled|qled|smart tv|monitor|projector)\b/i],
  ["audio", /\b(headphones?|earbuds?|earphones?|airpods|speaker|soundbar|neckband|tws|buds|headset)\b/i],
  ["wearable", /\b(smart ?watch|apple watch|galaxy watch|fitness band|smart ring|fitbit|garmin)\b/i],
  ["camera", /\b(camera|dslr|mirrorless|gopro|lens|instax)\b/i],
  ["gaming", /\b(playstation|ps5|ps4|xbox|nintendo|switch 2|steam deck|gaming console|controller)\b/i],
  ["appliance", /\b(washing machine|refrigerator|fridge|air conditioner|\bac\b|microwave|vacuum|air fryer|dishwasher|geyser|water heater|purifier|mixer grinder|oven|chimney|inverter)\b/i],
  ["fashion", /\b(shirt|t-shirt|tee|jeans|trousers|dress|kurta|saree|sari|jacket|hoodie|sweater|sneakers?|shoes?|sandals?|boots?|handbag|wallet|sunglasses|watch for (men|women))\b/i],
  ["beauty", /\b(serum|moisturi[sz]er|lipstick|shampoo|perfume|fragrance|sunscreen|face wash|trimmer|hair dryer|makeup)\b/i],
  ["home", /\b(sofa|mattress|bed|chair|table|wardrobe|curtain|cookware|bedsheet|lamp|furniture|shelf)\b/i],
  ["grocery", /\b(rice|atta|oil|coffee|tea|snacks?|protein|detergent|diapers?|chocolate|grocery|pack of \d+)\b/i],
  ["books", /\b(paperback|hardcover|kindle edition|novel|book)\b/i],
  ["toys", /\b(lego|toy|puzzle|doll|board game)\b/i],
];

export function categorize(title?: string | null): Category {
  const t = title ?? "";
  for (const [cat, re] of CATEGORY_RULES) if (re.test(t)) return cat;
  return "other";
}

const CATEGORY_LABEL: Record<Category, string> = {
  phone: "phones", laptop: "laptops", tablet: "tablets", tv: "TVs and screens", audio: "headphones and speakers", wearable: "smartwatches",
  camera: "cameras", gaming: "gaming", appliance: "home appliances", fashion: "clothes and shoes", beauty: "beauty products", home: "furniture and home",
  grocery: "groceries", books: "books", toys: "toys", other: "this kind of product",
};
export const categoryLabel = (c: Category) => CATEGORY_LABEL[c];

const ELECTRONICS: Category[] = ["phone", "laptop", "tablet", "tv", "audio", "wearable", "camera", "gaming", "appliance"];

// ---------- The sale calendar ----------

export type Sale = {
  id: string;
  name: string;
  start: string;
  end: string;
  /** Typical extra discount on popular items during the event (a rough guide, shown as "often up to"). */
  depth: number;
  /** How much it matters for this product, 0–1. */
  weight: number;
  estimated?: boolean;
  note?: string;
};

type SaleRule = {
  id: string;
  name: string;
  countries: string[] | "ALL";
  except?: string[];
  depth: number;
  categories?: Category[];
  /** Weight for products outside `categories`. */
  otherWeight?: number;
  /** Countries where the event exists but is overshadowed by a local one (Black Friday in India). */
  minor?: Record<string, number>;
  estimated?: boolean;
  note?: string;
  range: (year: number) => [Date, Date] | null;
};

const PRIME = ["US", "GB", "DE", "FR", "IT", "ES", "CA", "JP", "AU", "IN", "BR", "MX", "SG", "AE", "SA", "TR", "NL", "SE", "PL", "BE", "EG", "IE"];
const BOXING = ["GB", "CA", "AU", "NZ", "IE", "ZA", "HK", "SG"];
const DOUBLE_DAY = ["CN", "SG", "MY", "ID", "TH", "PH", "VN", "TW", "HK"];
const EU_WINTER = ["GB", "FR", "DE", "IT", "ES", "NL", "BE", "AT", "IE", "PT", "SE", "DK", "NO", "FI", "PL", "CH", "CZ", "GR"];
const MUSLIM_MAJORITY = ["AE", "SA", "EG", "PK", "BD", "ID", "MY", "TR"];

const thanksgiving = (y: number) => nthWeekday(y, 10, 4, 4);

const SALE_RULES: SaleRule[] = [
  {
    id: "black-friday", name: "Black Friday & Cyber Monday", countries: "ALL", except: ["CN"], depth: 0.25, categories: [...ELECTRONICS, "toys", "fashion", "beauty"], otherWeight: 0.6,
    minor: { IN: 0.5, JP: 0.6, KR: 0.5, ID: 0.5, VN: 0.5, PK: 0.5, BD: 0.5, NP: 0.5, LK: 0.5 },
    note: "The biggest discount week of the year in most countries, ending on Cyber Monday.",
    range: (y) => {
      const bf = addDays(thanksgiving(y), 1);
      return [addDays(bf, -7), addDays(bf, 3)];
    },
  },
  {
    id: "buen-fin", name: "El Buen Fin", countries: ["MX"], depth: 0.2, categories: ELECTRONICS, otherWeight: 0.6,
    range: (y) => {
      const revolution = nthWeekday(y, 10, 1, 3);
      return [addDays(revolution, -3), revolution];
    },
  },
  {
    id: "prime-day", name: "Amazon Prime Day", countries: PRIME, depth: 0.2, categories: ELECTRONICS, otherWeight: 0.5, estimated: true,
    note: "Usually mid-July; other shops run rival sales the same week.",
    range: (y) => {
      const start = nthWeekday(y, 6, 2, 2);
      return [start, addDays(start, 3)];
    },
  },
  {
    id: "prime-october", name: "Amazon Prime Big Deal Days", countries: ["US", "GB", "DE", "FR", "IT", "ES", "CA", "NL", "SE", "PL", "BE", "TR", "AU", "JP"], depth: 0.15,
    categories: ELECTRONICS, otherWeight: 0.4, estimated: true,
    range: (y) => {
      const start = nthWeekday(y, 9, 2, 2);
      return [start, addDays(start, 1)];
    },
  },
  {
    id: "india-festive", name: "Big Billion Days & Great Indian Festival", countries: ["IN"], depth: 0.3, categories: [...ELECTRONICS, "fashion", "home"], otherWeight: 0.7,
    estimated: true, note: "Flipkart's and Amazon's biggest sales, in the weeks before Diwali.",
    range: (y) => {
      const d = DIWALI[y] ? parseDay(DIWALI[y]) : utc(y, 9, 28);
      return [addDays(d, -33), addDays(d, -1)];
    },
  },
  {
    id: "india-republic", name: "Republic Day sales", countries: ["IN"], depth: 0.15, categories: ELECTRONICS, otherWeight: 0.5, estimated: true,
    range: (y) => [utc(y, 0, 13), utc(y, 0, 20)],
  },
  {
    id: "india-freedom", name: "Independence Day sales", countries: ["IN"], depth: 0.15, categories: ELECTRONICS, otherWeight: 0.5, estimated: true,
    range: (y) => [utc(y, 7, 4), utc(y, 7, 10)],
  },
  {
    id: "india-eoss", name: "End of season sales (Myntra, AJIO)", countries: ["IN"], depth: 0.4, categories: ["fashion", "beauty"], otherWeight: 0, estimated: true,
    range: (y) => [utc(y, 5, 1), utc(y, 5, 10)],
  },
  {
    id: "india-eoss-winter", name: "Winter end of season sales", countries: ["IN"], depth: 0.4, categories: ["fashion"], otherWeight: 0, estimated: true,
    range: (y) => [utc(y, 11, 1), utc(y, 11, 10)],
  },
  { id: "618", name: "618 shopping festival", countries: ["CN"], depth: 0.2, categories: ELECTRONICS, otherWeight: 0.6, range: (y) => [utc(y, 5, 1), utc(y, 5, 18)] },
  { id: "1111", name: "11.11 Singles' Day", countries: [...DOUBLE_DAY, "KR"], depth: 0.25, otherWeight: 1, range: (y) => [utc(y, 10, 1), utc(y, 10, 11)] },
  { id: "1212", name: "12.12 sale", countries: DOUBLE_DAY.filter((c) => c !== "CN"), depth: 0.2, otherWeight: 0.8, range: (y) => [utc(y, 11, 10), utc(y, 11, 12)] },
  { id: "99", name: "9.9 sale", countries: DOUBLE_DAY.filter((c) => c !== "CN"), depth: 0.15, otherWeight: 0.6, range: (y) => [utc(y, 8, 7), utc(y, 8, 9)] },
  { id: "boxing-day", name: "Boxing Day sales", countries: BOXING, depth: 0.25, otherWeight: 0.8, range: (y) => [utc(y, 11, 26), utc(y + 1, 0, 2)] },
  {
    id: "eu-winter", name: "January sales", countries: EU_WINTER, depth: 0.3, categories: ["fashion", "home", "appliance", "tv"], otherWeight: 0.4,
    // France's legal winter sales start on the second Wednesday of January; most of Europe runs alongside.
    range: (y) => [nthWeekday(y, 0, 3, 2), addDays(nthWeekday(y, 0, 3, 2), 27)],
  },
  {
    id: "eu-summer", name: "Summer sales", countries: EU_WINTER, depth: 0.3, categories: ["fashion", "home"], otherWeight: 0.2,
    range: (y) => [nthWeekday(y, 5, 3, -1), addDays(nthWeekday(y, 5, 3, -1), 27)],
  },
  {
    id: "us-presidents", name: "Presidents' Day sales", countries: ["US"], depth: 0.15, categories: ["appliance", "home", "tv"], otherWeight: 0.2,
    range: (y) => [addDays(nthWeekday(y, 1, 1, 3), -3), nthWeekday(y, 1, 1, 3)],
  },
  {
    id: "us-memorial", name: "Memorial Day sales", countries: ["US"], depth: 0.15, categories: ["appliance", "home", "fashion"], otherWeight: 0.2,
    range: (y) => [addDays(nthWeekday(y, 4, 1, -1), -4), nthWeekday(y, 4, 1, -1)],
  },
  {
    id: "us-labor", name: "Labor Day sales", countries: ["US"], depth: 0.15, categories: ["appliance", "home", "fashion"], otherWeight: 0.2,
    range: (y) => [addDays(nthWeekday(y, 8, 1, 1), -4), nthWeekday(y, 8, 1, 1)],
  },
  {
    id: "us-back-to-school", name: "Back-to-school deals", countries: ["US", "CA", "GB"], depth: 0.12, categories: ["laptop", "tablet", "audio"], otherWeight: 0,
    range: (y) => [utc(y, 6, 15), utc(y, 7, 31)],
  },
  {
    id: "us-big-game", name: "TV deals before the Super Bowl", countries: ["US"], depth: 0.15, categories: ["tv"], otherWeight: 0,
    range: (y) => {
      const sb = nthWeekday(y, 1, 0, 2);
      return [addDays(sb, -21), sb];
    },
  },
  { id: "au-eofy", name: "End of financial year sales", countries: ["AU"], depth: 0.2, otherWeight: 0.8, range: (y) => [utc(y, 5, 1), utc(y, 5, 30)] },
  {
    id: "hot-sale", name: "Hot Sale", countries: ["MX", "AR"], depth: 0.2, otherWeight: 0.8, estimated: true,
    range: (y) => {
      const s = nthWeekday(y, 4, 1, -1);
      return [s, addDays(s, 8)];
    },
  },
  {
    id: "ramadan", name: "Ramadan & Eid sales", countries: MUSLIM_MAJORITY, depth: 0.2, otherWeight: 0.7,
    range: (y) => {
      const eid = EID_AL_FITR[y];
      if (!eid) return null;
      const d = parseDay(eid);
      return [addDays(d, -28), addDays(d, 2)];
    },
  },
];

/** Sales overlapping [from, from + days] for a country, most relevant first. Works for any year. */
export function upcomingSales(country: string | null | undefined, category: Category, from: Date, days = 120): Sale[] {
  const cc = (country ?? "").toUpperCase();
  const until = addDays(from, days);
  const out: Sale[] = [];
  for (const r of SALE_RULES) {
    if (r.countries !== "ALL" && !r.countries.includes(cc)) continue;
    if (r.except?.includes(cc)) continue;
    if (!cc && r.countries !== "ALL") continue;
    const weight = (!r.categories || r.categories.includes(category) ? 1 : (r.otherWeight ?? 0.3)) * (r.minor?.[cc] ?? 1);
    if (weight <= 0) continue;
    for (const y of [from.getUTCFullYear() - 1, from.getUTCFullYear(), from.getUTCFullYear() + 1]) {
      const range = r.range(y);
      if (!range) continue;
      const [s, e] = range;
      if (e < from || s > until) continue;
      out.push({ id: `${r.id}-${y}`, name: r.name, start: iso(s), end: iso(e), depth: r.depth, weight, estimated: r.estimated, note: r.note });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

// ---------- Release cycles ----------

type Cycle = { match: RegExp; months: number[]; text: string };
const CYCLES: Cycle[] = [
  { match: /\bi ?phone\b/i, months: [8], text: "New iPhones are announced every September; the current models usually get cheaper then." },
  { match: /\bapple watch\b/i, months: [8], text: "New Apple Watches arrive every September." },
  { match: /\bgalaxy s\d/i, months: [0, 1], text: "Samsung launches the next Galaxy S every January–February; older models drop after." },
  { match: /\bgalaxy z (fold|flip)/i, months: [6], text: "New foldable Galaxys arrive every July." },
  { match: /\bpixel \d/i, months: [7], text: "New Pixels are announced every August." },
  { match: /\bairpods\b/i, months: [8], text: "Apple refreshes AirPods at its September event every year or two." },
  { match: /\b(oled|qled|smart tv|television)\b/i, months: [2, 3, 4], text: "New TV models arrive in spring; last year's models are cheapest from autumn to the next spring." },
];

export function releaseHint(title: string | null | undefined, now: Date): { text: string; soon: boolean } | null {
  for (const c of CYCLES) {
    if (!c.match.test(title ?? "")) continue;
    const m = now.getUTCMonth();
    const ahead = Math.min(...c.months.map((x) => (x - m + 12) % 12));
    return { text: c.text, soon: ahead > 0 && ahead <= 2 };
  }
  return null;
}

// ---------- The analysis ----------

export type Verdict = "buy" | "fair" | "wait" | "wait-strong" | "elsewhere" | "unavailable" | "unknown";

export type Analysis = {
  verdict: Verdict;
  headline: string;
  score: number;
  confidence: "high" | "medium" | "low";
  current: number | null;
  stats: {
    low: PricePoint | null;
    high: PricePoint | null;
    average: number | null;
    median: number | null;
    typical: number | null;
    points: number;
    spanDays: number;
    fromLow: number | null;
    cheaperShare: number | null;
    trend30: number | null;
    volatility: number | null;
  };
  target: number | null;
  reasons: { tone: "good" | "bad" | "neutral"; text: string }[];
  fakeDiscount: { claimed: number; real: number | null; text: string } | null;
  sales: Sale[];
  nextSale: Sale | null;
  ongoingSale: Sale | null;
  release: { text: string; soon: boolean } | null;
  category: Category;
};

/** Daily series: one price per date, the most trustworthy source winning (today's reading > archive > shared). */
export function mergePoints(...lists: (PricePoint[] | undefined)[]): PricePoint[] {
  const rank: Record<PointSource, number> = { you: 4, live: 3, archive: 2, shared: 1, similar: 0 };
  const byDay = new Map<string, PricePoint>();
  for (const list of lists) {
    for (const p of list ?? []) {
      if (!p || !(p.price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) continue;
      const old = byDay.get(p.date);
      if (!old || rank[p.source] >= rank[old.source]) byDay.set(p.date, p);
    }
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
};

/** % change per 30 days from a least-squares line through the last `days` of points. */
function trendPer30(points: PricePoint[], now: Date, days = 120): number | null {
  const recent = points.filter((p) => daysBetween(parseDay(p.date), now) <= days);
  if (recent.length < 3) return null;
  const xs = recent.map((p) => daysBetween(now, parseDay(p.date)));
  const ys = recent.map((p) => p.price);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i] - my);
    den += (x - mx) ** 2;
  });
  if (!den || !my) return null;
  return ((num / den) * 30) / my;
}

export function analyze(input: {
  points: PricePoint[];
  current?: number | null;
  listPrice?: number | null;
  currency?: string | null;
  country?: string | null;
  title?: string | null;
  availability?: Availability;
  reach?: Reach;
  /** A full daily chart is shown elsewhere (Amazon via Keepa), so thin saved history isn't the whole story. */
  externalChart?: boolean;
  /** The cheapest listing of the same product on another shop or seller, in the same currency. */
  cheaperElsewhere?: { price: number; store: string } | null;
  now?: Date;
}): Analysis {
  const now = input.now ?? new Date();
  const cur = input.currency;
  const money = (v: number | null | undefined) => formatMoney(v, cur);
  const category = categorize(input.title);
  const points = mergePoints(input.points);
  const current = input.current ?? points.at(-1)?.price ?? null;
  // Prices from long ago say little about today's market: weigh the last two years.
  const window = points.filter((p) => daysBetween(parseDay(p.date), now) <= 730);
  const used = window.length >= 3 ? window : points;
  const prices = used.map((p) => p.price);
  const low = used.length ? used.reduce((a, b) => (b.price < a.price || (b.price === a.price && b.date > a.date) ? b : a)) : null;
  const high = used.length ? used.reduce((a, b) => (b.price > a.price ? b : a)) : null;
  const average = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null;
  const med = median(prices);
  const typical = quantile(prices, 0.25);
  const spanDays = used.length ? daysBetween(parseDay(used[0].date), parseDay(used.at(-1)!.date)) : 0;
  const fromLow = current != null && low ? (current - low.price) / low.price : null;
  // How often the price has been lower than today (by month, so a long run at one price counts once).
  const months = new Map<string, number>();
  for (const p of used) months.set(p.date.slice(0, 7), Math.min(months.get(p.date.slice(0, 7)) ?? Infinity, p.price));
  const monthMins = [...months.values()];
  const cheaperShare = current != null && monthMins.length >= 3 ? monthMins.filter((m) => m < current * 0.98).length / monthMins.length : null;
  const trend30 = trendPer30(points, now);
  const sd = average && prices.length > 1 ? Math.sqrt(prices.reduce((a, b) => a + (b - average) ** 2, 0) / prices.length) : null;
  const volatility = sd != null && average ? sd / average : null;

  const sales = upcomingSales(input.country, category, addDays(now, -1), 120);
  const today = iso(now);
  const ongoingSale = sales.find((s) => s.start <= today && s.end >= today && s.weight >= 0.5) ?? null;
  const nextSale = sales.find((s) => s.start > today && s.weight >= 0.5) ?? null;
  const release = releaseHint(input.title, now);

  const reasons: Analysis["reasons"] = [];
  const enough = used.length >= 3 && high && low && high.price > low.price;
  let score = 50;

  if (enough && current != null && high && low) {
    const position = (current - low.price) / (high.price - low.price);
    score += (0.5 - Math.min(1.2, Math.max(-0.2, position))) * 60;
    if (fromLow != null && fromLow <= 0.02) {
      score += 14;
      reasons.push({ tone: "good", text: current < low.price ? `This is the lowest price we've seen (previous low ${money(low.price)}).` : `This matches the lowest price we've seen (${money(low.price)}, ${formatDay(low.date)}).` });
    } else if (fromLow != null) {
      reasons.push({
        tone: fromLow > 0.15 ? "bad" : "neutral",
        text: `${pct(fromLow)} above the lowest price we've seen (${money(low.price)} on ${formatDay(low.date)}).`,
      });
    }
    if (med != null) {
      const vsMed = (current - med) / med;
      if (vsMed <= -0.05) reasons.push({ tone: "good", text: `${pct(-vsMed)} below its usual price of ${money(med)}.` });
      else if (vsMed >= 0.05) reasons.push({ tone: "bad", text: `${pct(vsMed)} above its usual price of ${money(med)}.` });
    }
    if (cheaperShare != null) {
      if (cheaperShare >= 0.4) {
        score -= 8;
        reasons.push({ tone: "bad", text: `It was cheaper than today in ${Math.round(cheaperShare * monthMins.length)} of the last ${monthMins.length} months we have.` });
      } else if (cheaperShare <= 0.1) {
        score += 6;
        reasons.push({ tone: "good", text: `It has rarely been cheaper: ${Math.round(cheaperShare * monthMins.length)} of ${monthMins.length} months.` });
      }
    }
  } else if (current != null) {
    reasons.push({ tone: "neutral", text: input.externalChart ? "We have few saved prices for this product, so this score leans on the sale calendar. Check Amazon's daily chart below for its full price history." : points.length <= 1 ? "We have no past prices for this product yet, so this advice leans on the shopping calendar." : "We only have a few past prices, so treat this as a rough guide." });
  }

  if (trend30 != null && Math.abs(trend30) >= 0.02) {
    if (trend30 < 0) {
      score -= Math.min(12, -trend30 * 150);
      reasons.push({ tone: "neutral", text: `The price has been falling (about ${pct(-trend30)} a month lately), so it may keep dropping.` });
    } else {
      score += Math.min(6, trend30 * 80);
      reasons.push({ tone: "neutral", text: `The price has been rising (about ${pct(trend30)} a month lately).` });
    }
  }

  const stable = volatility != null && used.length >= 5 && volatility < 0.03;
  if (stable) reasons.push({ tone: "neutral", text: "Its price barely changes, so waiting usually doesn't save much." });

  if (ongoingSale) {
    score += 6;
    reasons.push({ tone: "good", text: `${ongoingSale.name} is on now (until ${formatDay(ongoingSale.end, false)}).` });
  } else if (nextSale) {
    const inDays = daysBetween(now, parseDay(nextSale.start));
    if (inDays <= 60 && (fromLow == null || fromLow > 0.04)) {
      const penalty = (inDays <= 21 ? 18 : inDays <= 40 ? 12 : 7) * nextSale.weight * (stable ? 0.4 : 1);
      score -= penalty;
      reasons.push({ tone: "bad", text: `${nextSale.name} starts around ${formatDay(nextSale.start, false)} (in ${inDays} days)${nextSale.estimated ? ", dates are estimated" : ""}. Prices on ${categoryLabel(category)} often fall then.` });
    }
  }
  if (release?.soon) {
    score -= 8;
    reasons.push({ tone: "bad", text: release.text });
  }

  let fakeDiscount: Analysis["fakeDiscount"] = null;
  if (input.listPrice && current && input.listPrice > current * 1.05) {
    const claimed = 1 - current / input.listPrice;
    if (high && used.length >= 4 && high.price < input.listPrice * 0.93) {
      const real = med ? 1 - current / med : null;
      fakeDiscount = {
        claimed,
        real,
        text: `The shop says ${pct(claimed)} off ${money(input.listPrice)}, but we never saw it sell for more than ${money(high.price)}.${real != null ? ` Against its usual price the saving is ${real > 0 ? pct(real) : "nothing"}.` : ""}`,
      };
      score -= 4;
    } else if (claimed >= 0.1) {
      reasons.push({ tone: "neutral", text: `Shown as ${pct(claimed)} off its list price of ${money(input.listPrice)}.` });
    }
  }

  // The same product for noticeably less on another listing beats any "good price here".
  const elsewhere = input.cheaperElsewhere && current != null && input.cheaperElsewhere.price < current * 0.97 ? input.cheaperElsewhere : null;
  if (elsewhere && current != null) {
    score = Math.min(score, 45);
    reasons.unshift({
      tone: "bad",
      text: `The same product is ${money(elsewhere.price)} on another ${elsewhere.store} listing: ${pct(1 - elsewhere.price / current)} less (${money(current - elsewhere.price)}). Check that seller's rating and warranty before you buy.`,
    });
  }

  score = Math.round(Math.max(0, Math.min(100, score)));
  const confidence: Analysis["confidence"] = used.length >= 10 && spanDays >= 180 ? "high" : used.length >= 4 ? "medium" : "low";

  let verdict: Verdict;
  let headline: string;
  if (current == null) {
    verdict = "unknown";
    headline = "We need today's price to advise you";
  } else if (input.availability === "out_of_stock") {
    verdict = "unavailable";
    headline = "Out of stock right now";
  } else if (elsewhere) {
    verdict = "elsewhere";
    headline = `Cheaper elsewhere: ${money(elsewhere.price)} on ${elsewhere.store}`;
  } else if (score >= 66) {
    verdict = "buy";
    headline = fromLow != null && fromLow <= 0.02 ? "Buy now: it's at its lowest price" : "Buy now: this is a good price";
  } else if (score >= 50) {
    verdict = "fair";
    headline = "A fair price: buy if you need it soon";
  } else if (score >= 36) {
    verdict = "wait";
    headline = nextSale ? `Wait for ${nextSale.name} if you can` : "Wait if you can: it's often cheaper";
  } else {
    verdict = "wait-strong";
    headline = nextSale ? `Wait: ${nextSale.name} is coming` : "Wait: a better price is likely";
  }

  // What a good price looks like: the cheaper quarter of its own history, never below the lowest seen.
  let target: number | null = null;
  if (enough && typical != null && low) target = Math.max(low.price, Math.round(typical));
  else if (current != null && nextSale) target = Math.round(current * (1 - nextSale.depth * 0.5));
  // A "target" within a few percent of today isn't worth waiting for.
  if (target != null && current != null && target > current * 0.97) target = null;

  return {
    verdict, headline, score, confidence, current,
    stats: { low, high, average, median: med, typical, points: used.length, spanDays, fromLow, cheaperShare, trend30, volatility },
    target, reasons, fakeDiscount, sales, nextSale, ongoingSale, release, category,
  };
}

// ---------- Watchlist (this device only) ----------

export type WatchItem = {
  key: string;
  url: string;
  title: string;
  image?: string | null;
  store: string;
  currency?: string | null;
  target?: number | null;
  added: string;
  checked: string;
  last?: number | null;
  points: PricePoint[];
};

const WATCH_KEY = "price-watch-v1";
const WATCH_EVENT = "price-watch-change";

export function readWatchlist(): WatchItem[] {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x) => x && typeof x.key === "string" && typeof x.url === "string") : [];
  } catch {
    return [];
  }
}

function writeWatchlist(list: WatchItem[]) {
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    /* Storage full or blocked: the watchlist simply isn't saved. */
  }
  window.dispatchEvent(new Event(WATCH_EVENT));
}

export function subscribeWatchlist(cb: () => void) {
  const onStorage = (e: StorageEvent) => e.key === WATCH_KEY && cb();
  window.addEventListener(WATCH_EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(WATCH_EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function upsertWatch(item: Omit<WatchItem, "added" | "checked" | "points"> & { points?: PricePoint[] }) {
  const list = readWatchlist();
  const today = iso(new Date());
  const old = list.find((x) => x.key === item.key);
  const points = mergePoints(old?.points, item.points).slice(-400);
  const next: WatchItem = { ...old, ...item, added: old?.added ?? today, checked: today, points };
  writeWatchlist([next, ...list.filter((x) => x.key !== item.key)]);
}

export function removeWatch(key: string) {
  writeWatchlist(readWatchlist().filter((x) => x.key !== key));
}

export function watchedPoints(key: string): PricePoint[] {
  return readWatchlist().find((x) => x.key === key)?.points ?? [];
}

// ---------- Exports ----------

export function toCsv(points: PricePoint[], currency?: string | null): string {
  const label: Record<PointSource, string> = { live: "Shop (today)", archive: "Internet Archive", shared: "Seen earlier", you: "You", similar: "Same model, another listing" };
  return ["date,price,currency,source", ...points.map((p) => `${p.date},${p.price},${currency ?? ""},${label[p.source]}`)].join("\n");
}

/** An all-day calendar event (with a reminder the evening before) for a sale. */
export function saleIcs(sale: Sale, product: { title?: string | null; url: string }): string {
  const d = (s: string) => s.replaceAll("-", "");
  const end = iso(addDays(parseDay(sale.end), 1));
  const esc = (s: string) => s.replace(/[\\,;]/g, (m) => `\\${m}`).replace(/\n/g, "\\n");
  const title = (product.title ?? "your product").slice(0, 80);
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Do-Whatever-You-Like//Price history//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:${sale.id}-${Math.abs(hash(product.url))}@do-whatever-you-like`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${d(sale.start)}`, `DTEND;VALUE=DATE:${d(end)}`,
    `SUMMARY:${esc(`${sale.name}: check the price of ${title}`)}`,
    `DESCRIPTION:${esc(`${sale.estimated ? "Dates are estimated. " : ""}Check the price: ${product.url}`)}`,
    "BEGIN:VALARM", "TRIGGER:-PT12H", "ACTION:DISPLAY", `DESCRIPTION:${esc(sale.name)}`, "END:VALARM", "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/**
 * A bookmarklet for shops that block servers (or show prices only to signed-in shoppers): clicked on
 * a product page, it reads the price there, in the shopper's own browser, and opens this tool with it.
 */
export function bookmarklet(origin: string): string {
  const src = `(()=>{let p,c,t=document.title,i;const n=x=>{if(x==null)return;const s=String(x).replace(/[^0-9.,]/g,"");if(!s)return;const d=s.lastIndexOf(","),e=s.lastIndexOf(".");const v=parseFloat(d>e&&s.length-d<=3?s.replace(/\\./g,"").replace(",","."):s.replace(/,/g,""));return v>0?v:undefined};const w=o=>{if(!o||typeof o!="object")return;if(Array.isArray(o))return o.forEach(w);const ty=[].concat(o["@type"]||[]).join();if(/Product/.test(ty)){t=o.name||t;i=i||[].concat(o.image||[])[0];const of=[].concat(o.offers||[]);for(const f of of){const v=n(f.price||f.lowPrice||(f.priceSpecification||{}).price);if(v&&!p){p=v;c=f.priceCurrency}}}Object.values(o).forEach(v=>typeof v=="object"&&w(v))};document.querySelectorAll('script[type="application/ld+json"]').forEach(s=>{try{w(JSON.parse(s.textContent))}catch(e){}});const q=s=>document.querySelector(s);if(!p){const a=q("#corePrice_feature_div .a-offscreen,#corePriceDisplay_desktop_feature_div .a-offscreen,.priceToPay .a-offscreen,[itemprop=price]");if(a)p=n(a.getAttribute("content")||a.textContent)}if(!p){const m=q('meta[property="product:price:amount"],meta[property="og:price:amount"]');if(m)p=n(m.content);const mc=q('meta[property="product:price:currency"],meta[property="og:price:currency"]');if(mc)c=mc.content}const pt=q("#productTitle");if(pt)t=pt.textContent.trim();if(!i){const m=q('meta[property="og:image"]');if(m)i=m.content}const u=new URLSearchParams({url:location.href});if(p)u.set("p",p);if(c)u.set("c",c);if(t)u.set("t",String(t).slice(0,200));if(i&&typeof i=="string")u.set("img",i.slice(0,500));window.open("${origin}/tools/price-history?"+u,"_blank")})()`;
  return `javascript:${encodeURIComponent(src)}`;
}

export const SOURCE_LABEL: Record<PointSource, string> = {
  live: "Today, from the shop", archive: "Internet Archive copy", shared: "Seen by another visitor", you: "From your browser",
  similar: "Same model on another listing (Internet Archive)",
};
