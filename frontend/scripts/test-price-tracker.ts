/**
 * Checks for the price checker's analysis (src/lib/price-tracker.ts): sale dates for any year,
 * buy / wait verdicts on known histories, fake-discount detection, link parsing, exports.
 *
 *   cd frontend && npx tsx --tsconfig tsconfig.json scripts/test-price-tracker.ts
 */
import {
  analyze, bookmarklet, categorize, checkLink, compareQuery, convert, formatMoney, keepaChart, matchScore, matchTerms, mergePoints, releaseHint, sameProduct, saleIcs, toCsv, upcomingSales,
  type PricePoint,
} from "../src/lib/price-tracker";

let fails = 0;
let passes = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passes++;
  else {
    fails++;
    console.log("FAIL", name, detail ?? "");
  }
}
const day = (s: string) => new Date(`${s}T12:00:00Z`);
const series = (start: string, prices: number[], stepDays = 30): PricePoint[] =>
  prices.map((price, i) => ({ date: new Date(day(start).getTime() + i * stepDays * 86_400_000).toISOString().slice(0, 10), price, source: "archive" }));

// --- Sale calendar: real dates ---
const bf = (y: number) => upcomingSales("US", "tv", day(`${y}-11-01`), 60).find((s) => s.id.startsWith("black-friday"));
check("Black Friday 2026 window ends on Cyber Monday 30 Nov", bf(2026)?.end === "2026-11-30", bf(2026));
check("Black Friday 2025 ends on Cyber Monday 1 Dec", bf(2025)?.end === "2025-12-01", bf(2025));
check("Black Friday 2031 computed (no table needed)", bf(2031)?.end === "2031-12-01", bf(2031));
const festive = upcomingSales("IN", "phone", day("2026-09-01"), 90).find((s) => s.id.startsWith("india-festive"));
check("India festive sale ends the day before Diwali 2026 (8 Nov)", festive?.end === "2026-11-07", festive);
check("India festive sale starts early October 2026", festive?.start === "2026-10-06", festive);
check("Prime Day 2026 in July", upcomingSales("US", "audio", day("2026-06-20"), 40).some((s) => s.id === "prime-day-2026" && s.start.startsWith("2026-07")));
check("No Black Friday entry for China", !upcomingSales("CN", "phone", day("2026-11-01"), 60).some((s) => s.id.startsWith("black-friday")));
check("11.11 for Singapore", upcomingSales("SG", "other", day("2026-10-20"), 30).some((s) => s.id === "1111-2026"));
check("Boxing Day spans the new year", upcomingSales("GB", "tv", day("2026-12-20"), 20).find((s) => s.id === "boxing-day-2026")?.end === "2027-01-02");
check("Fashion-only sale skipped for phones", !upcomingSales("IN", "phone", day("2026-05-25"), 30).some((s) => s.id.startsWith("india-eoss")));
check("Unknown country still gets global sales", upcomingSales("", "tv", day("2026-11-01"), 60).some((s) => s.id.startsWith("black-friday")));

// --- Verdicts ---
const now = day("2026-03-01");
const cheapNow = analyze({ points: series("2025-03-01", [1000, 980, 1020, 990, 950, 1000, 970, 940, 1010, 990, 960, 900]), current: 850, currency: "USD", country: "US", title: "Wireless Headphones", now });
check("At an all-time low → buy", cheapNow.verdict === "buy", cheapNow);
check("All-time low headline", /lowest/.test(cheapNow.headline), cheapNow.headline);

const pricey = analyze({ points: series("2025-03-01", [800, 790, 810, 780, 800, 760, 790, 800, 770, 790, 800, 780]), current: 990, currency: "USD", country: "US", title: "Wireless Headphones", now });
check("Far above usual → wait", pricey.verdict === "wait" || pricey.verdict === "wait-strong", pricey);
check("Wait gives a target price below today", pricey.target != null && pricey.target < 990, pricey.target);

const beforeBf = analyze({ points: series("2025-10-01", [500, 500, 480, 500, 500, 500, 490, 500, 500, 500, 500]), current: 500, currency: "USD", country: "US", title: "55 inch OLED Smart TV", now: day("2026-11-10") });
check("Ten days before Black Friday, a TV at its usual price → wait", beforeBf.verdict.startsWith("wait"), beforeBf);
check("Names the coming sale", beforeBf.nextSale?.name.includes("Black Friday") === true, beforeBf.nextSale);

const noHistory = analyze({ points: [], current: 299, currency: "EUR", country: "DE", title: "Kaffeemaschine", now: day("2026-04-10") });
check("No history → low confidence", noHistory.confidence === "low");
check("No history → still a verdict", ["fair", "wait", "buy", "wait-strong"].includes(noHistory.verdict), noHistory.verdict);

const oos = analyze({ points: series("2025-03-01", [100, 90, 95]), current: 95, availability: "out_of_stock", now });
check("Out of stock verdict", oos.verdict === "unavailable");
check("No price → unknown", analyze({ points: [], now }).verdict === "unknown");

// --- Fake discount ---
const fake = analyze({ points: series("2025-06-01", [2999, 2999, 2899, 2999, 2999, 2950, 2999, 2999]), current: 2899, listPrice: 5999, currency: "INR", now });
check("Inflated MRP flagged", fake.fakeDiscount != null, fake.fakeDiscount);
check("Real saving stated", fake.fakeDiscount?.real != null && fake.fakeDiscount.real < 0.1, fake.fakeDiscount);
const genuine = analyze({ points: series("2025-06-01", [5999, 5999, 5899, 5999, 5999]), current: 3999, listPrice: 5999, currency: "INR", now });
check("Genuine discount not flagged", genuine.fakeDiscount == null, genuine.fakeDiscount);

// --- Trend ---
const falling = analyze({ points: series("2025-12-01", [1000, 960, 920, 880], 20), current: 860, now: day("2026-02-25") });
check("Falling trend detected", (falling.stats.trend30 ?? 0) < -0.02, falling.stats.trend30);

// --- Merging ---
const merged = mergePoints([{ date: "2026-01-01", price: 10, source: "archive" }], [{ date: "2026-01-01", price: 12, source: "live" }, { date: "bad", price: 1, source: "live" }, { date: "2026-01-02", price: -5, source: "live" }]);
check("Live beats archive on the same day; junk dropped", merged.length === 1 && merged[0].price === 12, merged);

// --- Helpers ---
check("Category: phone", categorize("Apple iPhone 15 (Black, 128 GB)") === "phone");
check("Category: audio", categorize("Sony WH-1000XM5 Wireless Headphones") === "audio");
check("Category: fashion", categorize("Roadster Men Black Cotton T-shirt") === "fashion");
check("Category: other", categorize("Garden hose reel") === "other");
check("iPhone release hint in July", releaseHint("Apple iPhone 16", day("2026-07-15"))?.soon === true);
check("No iPhone hint right after launch", releaseHint("Apple iPhone 17", day("2026-09-20"))?.soon === false);
check("Link from a share message", "url" in checkLink("Look at this! https://amzn.in/d/abc123 great deal") && (checkLink("Look at this! https://amzn.in/d/abc123")as { url: string }).url === "https://amzn.in/d/abc123");
check("Bare domain link", "url" in checkLink("www.flipkart.com/x/p/itm123"));
check("Not a link", "error" in checkLink("hello there"));
check("INR formatting uses lakh grouping", formatMoney(114100, "INR") === "₹1,14,100", formatMoney(114100, "INR"));
check("USD cents kept", formatMoney(19.99, "USD") === "$19.99", formatMoney(19.99, "USD"));
check("Convert via base", Math.abs((convert(100, "USD", "INR", { base: "USD", rates: { INR: 90, USD: 1 }, source: "" }) ?? 0) - 9000) < 1e-6);
check("Convert cross rate", Math.abs((convert(90, "INR", "EUR", { base: "USD", rates: { INR: 90, EUR: 0.9, USD: 1 }, source: "" }) ?? 0) - 0.9) < 1e-6);
check("CSV header and rows", toCsv(series("2026-01-01", [5, 6]), "USD").split("\n").length === 3);
const ics = saleIcs({ id: "bf-2026", name: "Black Friday", start: "2026-11-20", end: "2026-11-30", depth: 0.2, weight: 1 }, { title: "TV, 55\"", url: "https://x.com/p" });
check("ICS has dates and escaped title", ics.includes("DTSTART;VALUE=DATE:20261120") && ics.includes("DTEND;VALUE=DATE:20261201") && ics.includes("TV\\, 55"), ics);
const bm = bookmarklet("https://example.com");
check("Bookmarklet is a javascript: URL", bm.startsWith("javascript:") && decodeURIComponent(bm).includes("https://example.com/tools/price-history?"));
// The bookmarklet must be valid JavaScript.
try {
  new Function(decodeURIComponent(bm.slice("javascript:".length)));
  check("Bookmarklet parses", true);
} catch (e) {
  check("Bookmarklet parses", false, e);
}

// --- Matching the same product across shops ---
const t16 = matchTerms("iphone 16");
check("'16' doesn't match iPhone 17 … 256GB", matchScore("Apple iPhone 17 (Black, 256 GB)", t16) === 0.5);
check("'iphone 16' matches iPhone 16", matchScore("Apple iPhone 16 (Black, 128 GB)", t16) === 1);
const tsony = matchTerms("sony wh-1000xm5");
check("dashed model code kept whole", tsony.includes("wh1000xm5"), tsony);
check("model code matches without dashes", matchScore("Sony WH1000XM5 Headphones", tsony) === 1);
check("other model doesn't match", matchScore("Sony WH-CH720N", tsony) === 0.5);
const cq = compareQuery("Apple 2026 MacBook Air 13″ Laptop with M5 chip: AI and Apple Intelligence, 34.46 cm (13.6″) Liquid Retina Display");
check("compare query keeps brand, line, size and chip", cq === "apple 2026 macbook air 13 m5", cq);
check("compare query stops at the model code", compareQuery("Sony WH-1000XM5 Best Active Noise Cancelling Wireless Headphones") === "sony wh1000xm5");
// Same product across shops, from real listing names.
const mac = "Apple 2026 MacBook Air 13″ Laptop with M5 chip: AI and Apple Intelligence, 34.46 cm (13.6″) Liquid Retina Display, 16GB Unified Memory, 1TB SSD Storage";
check("same MacBook on Amazon", sameProduct(mac, 170990, { title: "2026 MacBook Air 13″ Laptop with M5 chip: AI and Apple Intelligence, 34.46 cm (13.6″) Liquid Retina Display, 16GB Unified Memory, 1TB SSD Storage", price: 164990 }) === "same");
check("512GB MacBook is another version", sameProduct(mac, 170990, { title: "Apple MacBook Air (M5, 2026) M5 - (16 GB/512 GB SSD/Tahoe) MDHH4HN/A", price: 134890 }) === "variant");
check("15-inch MacBook isn't the 13-inch", sameProduct(mac, 170990, { title: "2026 MacBook Air 15″ Laptop with M5 chip: AI and Apple Intelligence, 38.91 cm (15.3″) Liquid Retina Display, 16GB, 1TB", price: 161900 }) === null);
check("MacBook Neo is another model", sameProduct(mac, 170990, { title: "2026 MacBook Neo 13\" Laptop with A18 Pro chip", price: 80890 }) === null);
check("a screen guard is an accessory", sameProduct(mac, 170990, { title: "Matte Screen Protector Guard for MacBook Air 13\" (M2-M5), 2-Pack", price: 949 }) === null);
const ip = "Apple iPhone 15 (Black, 128 GB)";
check("iPhone 15 Plus isn't the iPhone 15", sameProduct(ip, 59900, { title: "Apple iPhone 15 Plus (Black, 128 GB)", price: 69900 }) === null);
check("'15.40 cm' isn't the model 15", sameProduct(ip, 59900, { title: "iPhone 17e 256 GB: 15.40 cm (6.1″) Super Retina XDR Display", price: 74990 }) === null);
check("brand left out still matches", sameProduct(ip, 59900, { title: "iPhone 15 (128 GB) - Black", price: 61990 }) === "same");
check("other colour, same size is the same product", sameProduct(ip, 59900, { title: "Apple iPhone 15 (Blue, 128 GB)", price: 59999 }) === "same");
check("Keepa chart for Amazon India", keepaChart("B09XS7JWHH", "amazon-in", 365)?.image.includes("domain=10&range=365") === true);
check("No Keepa chart for Flipkart", keepaChart("B09XS7JWHH", "flipkart", 365) === null);
check("No Keepa chart for a bad id", keepaChart("x", "amazon-us", 365) === null);

// --- Cheaper elsewhere beats "good price here" ---
const lowHere = analyze({ points: series("2025-06-01", [74900, 74900, 71000, 74900, 74900, 69999]), current: 69999, currency: "INR", country: "IN", title: "Apple iPhone 15 (Blue, 128 GB)", now: day("2026-11-29"), cheaperElsewhere: { price: 47750, store: "Flipkart" } });
check("cheaper listing elsewhere overrides buy", lowHere.verdict === "elsewhere" && lowHere.score <= 45, lowHere);
check("cheaper listing named with the saving", /47,750/.test(lowHere.headline) && /32%/.test(lowHere.reasons[0].text), lowHere.reasons[0]);
const tiny = analyze({ points: series("2025-06-01", [100, 100, 98]), current: 98, currency: "USD", now, cheaperElsewhere: { price: 97, store: "X" } });
check("a 1% difference isn't 'cheaper elsewhere'", tiny.verdict !== "elsewhere", tiny.verdict);

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
