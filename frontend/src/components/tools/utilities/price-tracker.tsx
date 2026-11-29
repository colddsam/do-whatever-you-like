"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  BellOff,
  CalendarPlus,
  Check,
  CircleCheck,
  CircleDashed,
  ClipboardPaste,
  Clock,
  Copy,
  Download,
  Globe,
  Hourglass,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  ShieldAlert,
  Store,
  Table2,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { getTool, stepsFor } from "@/lib/tools";
import { wakeBackend } from "@/lib/media";
import { triggerHaptic } from "@/lib/haptics";
import {
  analyze,
  archiveIndex,
  compareQuery,
  keepaChart,
  matchScore,
  matchTerms,
  sameProduct,
  archivePrices,
  bookmarklet,
  categoryLabel,
  checkLink,
  convert,
  detectCountry,
  formatDay,
  formatMoney,
  loadCapabilities,
  loadFx,
  lookupProduct,
  mergePoints,
  pct,
  readWatchlist,
  removeWatch,
  saleIcs,
  searchProducts,
  SOURCE_LABEL,
  subscribeWatchlist,
  toCsv,
  upsertWatch,
  type Analysis,
  type Country,
  type Fx,
  type PricePoint,
  type Product,
  type SearchResponse,
  type SearchResult,
  type Snapshot,
  type WatchItem,
} from "@/lib/price-tracker";
import { cn } from "@/lib/utils";
import { Notice } from "../pdf/kit";
import { Workbench } from "../workbench";
import { PriceChart } from "./price-chart";

const EASE = [0.22, 1, 0.36, 1] as const;
const COUNTRY_KEY = "price-country";
const BATCH = 4;
const PARALLEL = 2;
const emptyList: WatchItem[] = [];
let watchCache: { raw: string; list: WatchItem[] } = { raw: "", list: emptyList };

// Phones get a short hint that fits the box whole; the server renders the long one (hydration then swaps it).
const WIDE_QUERY = "(min-width: 900px)";
const subscribeWide = (cb: () => void) => {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const isWide = () => window.matchMedia(WIDE_QUERY).matches;

/** Stable snapshot for useSyncExternalStore: the same array until the stored list really changes. */
function watchSnapshot(): WatchItem[] {
  const list = readWatchlist();
  const raw = JSON.stringify(list);
  if (raw !== watchCache.raw) watchCache = { raw, list };
  return watchCache.list;
}

// Shown before the server's list arrives (and if it can't be reached).
const FALLBACK_COUNTRIES: Country[] = [
  { code: "IN", name: "India", currency: "INR" }, { code: "US", name: "United States", currency: "USD" }, { code: "GB", name: "United Kingdom", currency: "GBP" },
  { code: "CA", name: "Canada", currency: "CAD" }, { code: "AU", name: "Australia", currency: "AUD" }, { code: "DE", name: "Germany", currency: "EUR" },
  { code: "FR", name: "France", currency: "EUR" }, { code: "AE", name: "United Arab Emirates", currency: "AED" }, { code: "SG", name: "Singapore", currency: "SGD" },
];

// One row of starters: links show the link path, names show the search path.
const EXAMPLES = [
  { label: "Amazon link", value: "https://www.amazon.in/dp/B09XS7JWHH" },
  { label: "Flipkart link", value: "https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W" },
  { label: "iPhone 15", value: "iphone 15 128gb" },
  { label: "Sony WH-1000XM5", value: "sony wh-1000xm5" },
  { label: "Air fryer", value: "air fryer" },
];

/** A link (or a share message holding one) rather than a product name. */
const looksLikeLink = (text: string) => /https?:\/\//i.test(text) || /^(www\.)?[\w-]+(\.[\w-]+)+\/\S*/i.test(text.trim());

const RANGES = [
  { id: "3m", label: "3M", days: 92 },
  { id: "6m", label: "6M", days: 183 },
  { id: "1y", label: "1Y", days: 366 },
  { id: "all", label: "All", days: Infinity },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

type CompareState = { loading: boolean; items: SearchResult[]; variants: SearchResult[] };
type ArchiveState = { phase: "idle" | "index" | "prices" | "done" | "paused" | "failed"; total: number; done: number; found: number; captures: number; message?: string | null; queue: Snapshot[] };
const ARCHIVE_IDLE: ArchiveState = { phase: "idle", total: 0, done: 0, found: 0, captures: 0, queue: [] };

const today = () => new Date().toISOString().slice(0, 10);

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const slug = (s?: string | null) => (s ?? "product").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "product";

export function PriceTracker({ toolId }: { toolId: string }) {
  const tool = getTool(toolId)!;
  const reduce = useReducedMotion();
  // One box for both: a link opens that product, words search the shops.
  const [input, setInput] = useState("");
  const [lastQuery, setLastQuery] = useState("");
  const [countries, setCountries] = useState<Country[]>(FALLBACK_COUNTRIES);
  const [sharedHistory, setSharedHistory] = useState(false);
  const [country, setCountryState] = useState<string>("");
  const [busy, setBusy] = useState<"lookup" | "search" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [product, setProduct] = useState<Product | null>(null);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [archivePts, setArchivePts] = useState<PricePoint[]>([]);
  // Archived prices of the same model on other listings (another colour or seller), used when this listing has few.
  const [similarPts, setSimilarPts] = useState<PricePoint[]>([]);
  const [similar, setSimilar] = useState<{ phase: "loading" | "done"; found: number; from: string[] } | null>(null);
  const borrow = useRef<{ key: string; own: number; archiveDone: boolean; items: SearchResult[] | null; started: boolean } | null>(null);
  const borrowReq = useRef<AbortController | null>(null);
  const [youPts, setYouPts] = useState<PricePoint[]>([]);
  const [archive, setArchive] = useState<ArchiveState>(ARCHIVE_IDLE);
  const [fx, setFx] = useState<Fx | null>(null);
  const [range, setRange] = useState<RangeId>("all");
  const [showTable, setShowTable] = useState(false);
  const [manual, setManual] = useState("");
  const [targetText, setTargetText] = useState("");
  const [copied, setCopied] = useState(false);
  const watchlist = useSyncExternalStore(subscribeWatchlist, watchSnapshot, () => emptyList);
  const wideInput = useSyncExternalStore(subscribeWide, isWide, () => true);
  const [checking, setChecking] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [compare, setCompare] = useState<CompareState | null>(null);
  const [chartView, setChartView] = useState<"auto" | "ours" | "amazon">("auto");
  const inputRef = useRef<HTMLInputElement>(null);
  // Each job has its own request, so a search never cancels a lookup (or the comparison) by accident.
  const request = useRef<AbortController | null>(null);
  const searchReq = useRef<AbortController | null>(null);
  const compareReq = useRef<AbortController | null>(null);
  const archiveRun = useRef<AbortController | null>(null);
  const started = useRef(false);

  const userCurrency = countries.find((c) => c.code === country)?.currency ?? null;

  const setCountry = (cc: string) => {
    setCountryState(cc);
    try {
      localStorage.setItem(COUNTRY_KEY, cc);
    } catch {
      /* not saved */
    }
  };

  // ---------- Archive: past prices, a few copies at a time, so the chart fills in as they arrive ----------

  const runArchive = async (p: Product, queue: Snapshot[], reference: number | null, ctrl: AbortController) => {
    const work = [...queue];
    const worker = async () => {
      while (work.length && !ctrl.signal.aborted) {
        const batch = work.splice(0, BATCH);
        try {
          const res = await archivePrices(p.archive_url, batch, reference, p.currency ?? null, ctrl.signal);
          if (ctrl.signal.aborted) return;
          setArchivePts((prev) => mergePoints(prev, res.points));
          if (borrow.current?.key === p.key) borrow.current.own += res.points.length;
          setArchive((a) => ({ ...a, done: a.done + batch.length, found: a.found + res.points.length, queue: a.queue.filter((s) => !batch.includes(s)) }));
          if (res.busy) {
            work.length = 0;
            setArchive((a) => ({ ...a, phase: "paused", message: "The Internet Archive asked us to slow down. Load the rest in a minute." }));
          }
        } catch (e) {
          if (ctrl.signal.aborted) return;
          setArchive((a) => ({ ...a, done: a.done + batch.length, queue: a.queue.filter((s) => !batch.includes(s)) }));
          if (e instanceof Error && /slow/i.test(e.message)) work.length = 0;
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (!ctrl.signal.aborted) setArchive((a) => (a.phase === "prices" ? { ...a, phase: a.queue.length ? "paused" : "done" } : a));
  };

  const startArchive = async (p: Product, reference: number | null) => {
      archiveRun.current?.abort();
      const ctrl = new AbortController();
      archiveRun.current = ctrl;
      setArchive({ ...ARCHIVE_IDLE, phase: "index" });
      try {
        const idx = await archiveIndex(p.archive_url, p.archive_alt_urls ?? [], ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (!idx.snapshots.length) {
          setArchive({ ...ARCHIVE_IDLE, phase: "done", captures: idx.total, message: idx.message });
        } else {
          setArchive({ phase: "prices", total: idx.snapshots.length, done: 0, found: 0, captures: idx.total, queue: idx.snapshots });
          await runArchive(p, idx.snapshots, reference, ctrl);
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setArchive({ ...ARCHIVE_IDLE, phase: "failed", message: e instanceof Error ? e.message : "The Internet Archive didn't answer." });
      }
      if (ctrl.signal.aborted) return;
      if (borrow.current?.key === p.key) borrow.current.archiveDone = true;
      maybeBorrow(p);
  };

  // ---------- Thin history: borrow the same model's archived prices from its other listings ----------

  const maybeBorrow = (p: Product) => {
    const b = borrow.current;
    if (!b || b.key !== p.key || b.started || !b.archiveDone || !b.items || b.own >= 6 || !p.price) return;
    const siblings = b.items.filter((x) => x.currency === p.currency).slice(0, 3);
    if (!siblings.length) return;
    b.started = true;
    void borrowHistory(p, siblings);
  };

  const borrowHistory = async (p: Product, siblings: SearchResult[]) => {
    borrowReq.current?.abort();
    const ctrl = new AbortController();
    borrowReq.current = ctrl;
    const ref = p.price!;
    setSimilar({ phase: "loading", found: 0, from: [...new Set(siblings.map((x) => x.store_name))] });
    // The listings are read side by side (each archive index takes 10–30 s); one that fails is skipped.
    const one = async (sib: SearchResult) => {
      try {
        const idx = await archiveIndex(sib.url, [], ctrl.signal);
        const work = idx.snapshots.slice(0, 16);
        while (work.length && !ctrl.signal.aborted) {
          const batch = work.splice(0, BATCH);
          try {
            const res = await archivePrices(sib.url, batch, ref, p.currency ?? null, ctrl.signal);
            if (ctrl.signal.aborted) return;
            // Only prices close to this one: the same model and size rarely sells for a quarter more or less.
            const pts = res.points.filter((x) => x.price >= ref * 0.75 && x.price <= ref * 1.25).map((x) => ({ ...x, source: "similar" as const }));
            setSimilarPts((prev) => mergePoints(prev, pts));
            setSimilar((sm) => (sm ? { ...sm, found: sm.found + pts.length } : sm));
            if (res.busy) work.length = 0;
          } catch {
            if (ctrl.signal.aborted) return;
          }
        }
      } catch {
        /* this listing has no readable archive */
      }
    };
    await Promise.all(siblings.map(one));
    if (!ctrl.signal.aborted) setSimilar((sm) => (sm ? { ...sm, phase: "done" } : sm));
  };

  const resumeArchive = () => {
    if (!product || !archive.queue.length) return;
    const ctrl = new AbortController();
    archiveRun.current = ctrl;
    setArchive((a) => ({ ...a, phase: "prices", message: null }));
    void runArchive(product, archive.queue, product.price ?? youPts.at(-1)?.price ?? null, ctrl);
  };

  // ---------- Compare: the same product on other shops ----------

  const startCompare = async (p: Product, cc: string) => {
    if (!p.title) return;
    compareReq.current?.abort();
    const ctrl = new AbortController();
    compareReq.current = ctrl;
    setCompare({ loading: true, items: [], variants: [] });
    try {
      const r = await searchProducts(compareQuery(p.title), cc || "US", ctrl.signal);
      if (ctrl.signal.aborted) return;
      const items: SearchResult[] = [];
      const variants: SearchResult[] = [];
      // One row per shop listing: the same name at the same price on the same shop is a duplicate.
      const seen = new Set<string>([p.canonical_url.split("?")[0]]);
      for (const x of r.results) {
        const id = x.url.split("?")[0];
        const dup = `${x.store}|${x.title.slice(0, 60).toLowerCase()}|${x.price}`;
        if (!x.price || seen.has(id) || seen.has(dup)) continue;
        const kind = sameProduct(p.title, p.price, x, x.currency === p.currency ? x.price : null);
        if (!kind) continue;
        seen.add(id);
        seen.add(dup);
        (kind === "same" ? items : variants).push(x);
      }
      setCompare({ loading: false, items, variants: variants.slice(0, 4) });
      if (borrow.current?.key === p.key) borrow.current.items = items;
      maybeBorrow(p);
    } catch {
      if (!ctrl.signal.aborted) setCompare({ loading: false, items: [], variants: [] });
    }
  };

  // ---------- Look up a product ----------

  const lookup = async (raw: string, opts: { cc?: string; keepResults?: boolean; given?: { p?: number; c?: string; t?: string; img?: string } } = {}) => {
      const checked = checkLink(raw);
      if ("error" in checked) {
        setError(checked.error);
        triggerHaptic("error");
        return;
      }
      request.current?.abort();
      archiveRun.current?.abort();
      compareReq.current?.abort();
      borrowReq.current?.abort();
      setSimilarPts([]);
      setSimilar(null);
      const ctrl = new AbortController();
      request.current = ctrl;
      setError(null);
      setBusy("lookup");
      setProduct(null);
      setCompare(null);
      setPicked(checked.url);
      if (!opts.keepResults) setResults(null);
      setArchivePts([]);
      setArchive(ARCHIVE_IDLE);
      setManual("");
      setShowTable(false);
      const given = opts.given;
      const yours: PricePoint[] = given?.p ? [{ date: today(), price: given.p, source: "you" }] : [];
      setYouPts(yours);
      try {
        const found = await lookupProduct(checked.url, opts.cc ?? country, ctrl.signal);
        if (ctrl.signal.aborted) return;
        // The bookmarklet read the page in the shopper's own browser: fill in what the server couldn't.
        const p: Product = {
          ...found,
          title: found.title || given?.t || null,
          image: found.image || given?.img || null,
          currency: !found.price && given?.c ? given.c : found.currency,
        };
        setProduct(p);
        const watched = readWatchlist().find((w) => w.key === p.key);
        if (watched) {
          setYouPts((prev) => mergePoints(prev, watched.points));
          setTargetText(watched.target ? String(watched.target) : "");
          if (p.price) upsertWatch({ ...watched, last: p.price, points: [{ date: today(), price: p.price, source: "live" }] });
        } else setTargetText("");
        try {
          const u = new URL(window.location.href);
          u.search = new URLSearchParams({ url: checked.url }).toString();
          window.history.replaceState(null, "", u);
        } catch {
          /* address bar unchanged */
        }
        triggerHaptic(p.price || given?.p ? "success" : "warning");
        setChartView("auto");
        borrow.current = { key: p.key, own: p.history.length, archiveDone: false, items: null, started: false };
        void startArchive(p, p.price ?? given?.p ?? null);
        void startCompare(p, opts.cc ?? country);
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
        triggerHaptic("error");
      } finally {
        if (request.current === ctrl) setBusy(null);
      }
  };

  const search = async (text?: string, cc?: string) => {
    const q = (text ?? input).trim();
    if (q.length < 2) {
      setError("Paste a product link, or type a product name like “iPhone 15 128GB”.");
      inputRef.current?.focus();
      return;
    }
    if (looksLikeLink(q)) {
      void lookup(q);
      return;
    }
    setLastQuery(q);
    searchReq.current?.abort();
    request.current?.abort();
    archiveRun.current?.abort();
    compareReq.current?.abort();
    const ctrl = new AbortController();
    searchReq.current = ctrl;
    setError(null);
    setBusy("search");
    setResults(null);
    setProduct(null);
    setCompare(null);
    borrowReq.current?.abort();
    setSimilarPts([]);
    setSimilar(null);
    setPicked(null);
    setArchive(ARCHIVE_IDLE);
    setArchivePts([]);
    try {
      const r = await searchProducts(q, cc ?? (country || "US"), ctrl.signal);
      if (ctrl.signal.aborted) return;
      setResults(r);
      setBusy(null);
      triggerHaptic(r.results.length ? "success" : "warning");
      // Show the closest match's history right away; the other results stay above to compare or pick.
      const terms = matchTerms(q);
      // The closest match; among equally close ones, the cheapest (a priced one before one without a price).
      const best = [...r.results].sort(
        (a, b) => matchScore(b.title, terms) - matchScore(a.title, terms) || Number(!a.price) - Number(!b.price) || (a.price ?? 0) - (b.price ?? 0),
      )[0];
      if (best) void lookup(best.url, { cc: cc ?? (country || "US"), keepResults: true });
    } catch (e) {
      if (!ctrl.signal.aborted) {
        setError(e instanceof Error ? e.message : "Search failed. Try again.");
        setBusy(null);
      }
    }
  };

  // ---------- Start-up: country, server wake-up, a link in the address ----------

  useEffect(() => {
    wakeBackend();
    const ctrl = new AbortController();
    loadCapabilities(ctrl.signal)
      .then((c) => {
        if (ctrl.signal.aborted) return;
        if (c.countries?.length) setCountries(c.countries);
        setSharedHistory(c.shared_history);
      })
      .catch(() => {});
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(COUNTRY_KEY);
    } catch {
      /* private mode */
    }
    const params = new URLSearchParams(window.location.search);
    const begin = (cc: string) => {
      if (ctrl.signal.aborted) return;
      setCountryState(cc);
      const url = params.get("url");
      if (url && !started.current) {
        started.current = true;
        setInput(url);
        const p = Number(params.get("p"));
        void lookup(url, {
          cc,
          given: params.get("p") || params.get("t") ? { p: p > 0 ? p : undefined, c: params.get("c") ?? undefined, t: params.get("t") ?? undefined, img: params.get("img") ?? undefined } : undefined,
        });
      } else if (params.get("q") && !started.current) {
        started.current = true;
        setInput(params.get("q")!);
        void search(params.get("q")!, cc);
      }
    };
    if (saved) begin(saved);
    else void detectCountry(ctrl.signal).then((cc) => begin(cc ?? (navigator.language?.split("-")[1]?.toUpperCase() || "US")));
    return () => ctrl.abort();
    // Runs once on open; lookup reads the country passed in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      request.current?.abort();
      searchReq.current?.abort();
      compareReq.current?.abort();
      borrowReq.current?.abort();
      archiveRun.current?.abort();
    },
    [],
  );

  // Exchange rates when the product's currency isn't the shopper's.
  const productCurrency = product?.currency ?? null;
  useEffect(() => {
    const bases = new Set<string>();
    if (productCurrency && userCurrency && productCurrency !== userCurrency) bases.add(productCurrency);
    for (const r of [...(results?.results ?? []), ...(compare?.items ?? []), ...(compare?.variants ?? [])]) if (r.currency && userCurrency && r.currency !== userCurrency) bases.add(r.currency);
    if (!bases.size || !userCurrency) return;
    const ctrl = new AbortController();
    loadFx(userCurrency, ctrl.signal)
      .then((f) => !ctrl.signal.aborted && setFx(f))
      .catch(() => {});
    return () => ctrl.abort();
  }, [productCurrency, userCurrency, results, compare]);

  // ---------- The analysis ----------

  const points = useMemo(() => mergePoints(product?.history, archivePts, youPts, similarPts), [product, archivePts, youPts, similarPts]);
  const ownPoints = points.filter((p) => p.source !== "similar").length;
  const current = product?.price ?? youPts.filter((p) => p.date === today()).at(-1)?.price ?? null;
  // The cheapest listing of this exact product elsewhere (same currency), for the verdict.
  const cheapestSame = useMemo(() => {
    const same = (compare?.items ?? []).filter((x) => x.price && x.currency === product?.currency);
    if (!same.length) return null;
    const best = same.reduce((a, b) => (b.price! < a.price! ? b : a));
    return { price: best.price!, store: best.store_name };
  }, [compare, product]);
  const target = Number(targetText) > 0 ? Number(targetText) : null;
  const analysis: Analysis | null = useMemo(
    () =>
      product
        ? analyze({
            points, current, listPrice: product.list_price, currency: product.currency, country, title: product.title, availability: product.availability,
            reach: product.reach.status, externalChart: Boolean(keepaChart(product.asin, product.store.id, 365)),
            cheaperElsewhere: cheapestSame,
          })
        : null,
    [product, points, current, country, cheapestSame],
  );
  const shown = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    if (!Number.isFinite(days)) return points;
    // Counted back from the newest price (today's, once loaded), which keeps this pure.
    const newest = points.at(-1)?.date;
    if (!newest) return points;
    const since = new Date(new Date(`${newest}T00:00:00Z`).getTime() - days * 86_400_000).toISOString().slice(0, 10);
    const inRange = points.filter((p) => p.date >= since);
    return inRange.length >= 2 ? inRange : points;
  }, [points, range]);

  const watched = product ? watchlist.find((w) => w.key === product.key) : undefined;
  const amazonChart = product ? keepaChart(product.asin, product.store.id, RANGES.find((r) => r.id === range)!.days) : null;
  const archiveDone = archive.phase === "done" || archive.phase === "failed" || archive.phase === "paused";
  const thinHistory = Boolean(product) && archiveDone && similar?.phase !== "loading" && points.length < 4;
  // With few saved prices, Amazon's own daily chart says more, so it opens first (until the shopper picks one).
  const view: "ours" | "amazon" = !amazonChart ? "ours" : chartView === "auto" ? (ownPoints < 4 ? "amazon" : "ours") : chartView;
  const historyLoading = archive.phase === "index" || archive.phase === "prices";
  const stepIndex = busy === "lookup" ? 1 : product ? (historyLoading ? 2 : 3) : 0;

  const saveManual = () => {
    const v = Number(manual.replace(/[^0-9.]/g, ""));
    if (!(v > 0)) return;
    setYouPts((prev) => mergePoints(prev, [{ date: today(), price: v, source: "you" }]));
    if (product && watched) upsertWatch({ ...watched, last: v, points: [{ date: today(), price: v, source: "you" }] });
    setManual("");
    triggerHaptic("success");
  };

  const toggleWatch = () => {
    if (!product) return;
    if (watched) {
      removeWatch(product.key);
      triggerHaptic("light");
      return;
    }
    upsertWatch({
      key: product.key, url: product.canonical_url, title: product.title ?? product.store.name, image: product.image, store: product.store.name,
      currency: product.currency, target, last: current, points: current ? [{ date: today(), price: current, source: product.price ? "live" : "you" }] : [],
    });
    triggerHaptic("success");
  };

  const saveTarget = (text: string) => {
    setTargetText(text);
    const v = Number(text);
    if (watched) upsertWatch({ ...watched, target: v > 0 ? v : null });
  };

  const recheckAll = async () => {
    for (const w of readWatchlist()) {
      setChecking(w.key);
      try {
        const p = await lookupProduct(w.url, country);
        if (p.price) upsertWatch({ ...w, last: p.price, title: p.title ?? w.title, image: p.image ?? w.image, points: [{ date: today(), price: p.price, source: "live" }] });
      } catch {
        /* keep the old reading */
      }
    }
    setChecking(null);
    triggerHaptic("success");
  };

  const share = async () => {
    if (!product) return;
    const url = `${window.location.origin}/tools/price-history?url=${encodeURIComponent(product.canonical_url)}`;
    try {
      if (navigator.share && window.matchMedia("(pointer: coarse)").matches) await navigator.share({ title: product.title ?? "Price history", url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
      triggerHaptic("success");
    } catch {
      /* cancelled */
    }
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) return inputRef.current?.focus();
      setInput(text);
      triggerHaptic("light");
      if (looksLikeLink(text)) void lookup(text);
    } catch {
      // No clipboard permission (or Firefox): the box is focused so a normal paste works.
      inputRef.current?.focus();
    }
  };

  const submit = () => {
    const text = input.trim();
    if (!text) {
      setError("Paste a product link, or type a product name like “iPhone 15 128GB”.");
      inputRef.current?.focus();
      return;
    }
    if (looksLikeLink(text)) void lookup(text);
    else void search(text);
  };

  const reset = () => {
    request.current?.abort();
    searchReq.current?.abort();
    compareReq.current?.abort();
    archiveRun.current?.abort();
    setProduct(null);
    setResults(null);
    setCompare(null);
    setPicked(null);
    borrowReq.current?.abort();
    setSimilarPts([]);
    setSimilar(null);
    setError(null);
    setArchive(ARCHIVE_IDLE);
    setArchivePts([]);
    setYouPts([]);
    setBusy(null);
    try {
      const u = new URL(window.location.href);
      u.search = "";
      window.history.replaceState(null, "", u);
    } catch {
      /* fine */
    }
  };

  const inputIsLink = looksLikeLink(input);
  const countryName = countries.find((c) => c.code === country)?.name ?? null;

  return (
    <Workbench
      steps={stepsFor(tool)}
      current={stepIndex}
      footer={
        <p className="text-[12px] leading-relaxed text-ink-3">
          Today&apos;s price is read from the shop&apos;s page; past prices come from copies saved by the{" "}
          <a href="https://web.archive.org" target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2 hover:text-ink">Internet Archive</a>
          {sharedHistory ? " and from prices other visitors saw" : ""}, and Amazon&apos;s daily chart from Keepa. Exchange rates from ExchangeRate-API. Sale dates marked “estimated” follow each
          event&apos;s usual timing. Advice is a guide, not a promise: prices can change at any moment. Your watchlist stays on this device.
        </p>
      }
    >
      <div className="grid grid-cols-1 gap-5 p-4 sm:p-6">
        {/* The one search box: a link opens that product, words search the shops. */}
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          // minmax(0, 1fr): an <input>'s built-in minimum width must not stretch the column past narrow phones.
          className="grid min-w-0 grid-cols-1 gap-3"
        >
          <label htmlFor="price-input" className="sr-only">Product link or product name</label>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <div className="group relative flex min-w-0 flex-1 items-center rounded-md border border-line bg-surface transition-colors focus-within:border-ink-3 focus-within:ring-2 focus-within:ring-accent/25">
              <span aria-hidden className="pointer-events-none pl-3.5 text-ink-3">
                {inputIsLink ? <TrendingDown className="size-[18px]" /> : <Search className="size-[18px]" />}
              </span>
              <input
                ref={inputRef}
                id="price-input"
                type="text"
                inputMode={inputIsLink ? "url" : "search"}
                enterKeyHint={inputIsLink ? "go" : "search"}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={wideInput ? "Paste a product link, or type a product name" : "Paste a link or search"}
                // text-ellipsis: on the narrowest phones the hint ends in "…" instead of being cut mid-word.
                className="h-12 min-w-0 flex-1 text-ellipsis bg-transparent pl-2 pr-0.5 text-[16px] text-ink placeholder:text-ink-3 focus:outline-none sm:h-[52px] sm:px-3"
              />
              {input ? (
                <button
                  type="button"
                  onClick={() => {
                    setInput("");
                    inputRef.current?.focus();
                  }}
                  className="mr-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink"
                  title="Clear"
                >
                  <X aria-hidden className="size-4" />
                  <span className="sr-only">Clear</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void paste()}
                  title="Paste from clipboard"
                  // Icon-only on phones (the same footprint as the clear button that replaces it), labelled from sm up.
                  className="mr-1.5 inline-flex size-9 shrink-0 items-center justify-center gap-1.5 rounded-md text-[13px] font-medium text-ink-2 hover:bg-paper-2 hover:text-ink sm:w-auto sm:px-2.5"
                >
                  <ClipboardPaste aria-hidden className="size-4" />
                  <span className="sr-only sm:not-sr-only">Paste</span>
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={busy !== null}
              className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-md bg-ink px-5 text-[15px] font-medium text-paper transition-colors hover:bg-ink/85 disabled:opacity-60 sm:h-[52px] sm:min-w-[11.5rem]"
            >
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : inputIsLink ? <TrendingDown aria-hidden className="size-4" /> : <Search aria-hidden className="size-4" />}
              {busy === "search" ? "Searching shops…" : busy === "lookup" ? "Checking…" : inputIsLink ? "Check price history" : "Search & compare"}
            </button>
          </div>

          <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-[13px] leading-relaxed text-ink-3">
              {input && !inputIsLink
                ? "We'll search shops in your country, compare prices and open the best match's history."
                : "Works with Amazon, Flipkart, Walmart, Myntra, Shopify shops and most others. Short share links work too."}
            </p>
            <label className="flex shrink-0 items-center gap-2 text-[13px] text-ink-2">
              <MapPin aria-hidden className="size-4 text-ink-3" />
              <span>Shopping in</span>
              <select
                value={country}
                onChange={(e) => {
                  setCountry(e.target.value);
                  if (product) void lookup(product.url, { cc: e.target.value, keepResults: true });
                }}
                className="h-9 max-w-[11rem] rounded-md border border-line bg-surface pl-2 pr-1 text-[13px] text-ink focus:border-ink-3 focus:outline-none"
              >
                {!country && <option value="">Detecting…</option>}
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} · {c.currency}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {!product && !results && !busy && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="label-mono mr-1 text-ink-3">Try</span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => {
                    setInput(ex.value);
                    if (looksLikeLink(ex.value)) void lookup(ex.value);
                    else void search(ex.value);
                  }}
                  className="inline-flex h-8 items-center rounded-md border border-line bg-paper px-2.5 text-[13px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink"
                >
                  {ex.label}
                </button>
              ))}
            </div>
          )}
        </form>

        {error && <Notice tone="danger">{error}</Notice>}

        {/* Search results: the products found, with the one shown marked. */}
        {results && (
          <SearchResults results={results} query={lastQuery} picked={picked} userCurrency={userCurrency} fx={fx} onPick={(url) => void lookup(url, { keepResults: true })} />
        )}

        {busy === "lookup" && <LookupSkeleton />}

        {/* The product */}
        <AnimatePresence initial={false}>
          {product && analysis && (
            <motion.div
              key={product.key}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35, ease: EASE }}
              className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start lg:gap-5"
            >
              {/* Main column: the product, the verdict, the history and the comparison. */}
              <div className="grid min-w-0 grid-cols-1 gap-4 lg:col-span-8">
                <ProductHeader product={product} current={current} userCurrency={userCurrency} fx={fx} onReset={reset} />

                {product.note && (
                  <Notice tone={product.blocked ? "warning" : "info"}>
                    {product.note}
                    {product.blocked && !current && " Or use the price-check button below on the shop's page."}
                  </Notice>
                )}

                {!current && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveManual();
                    }}
                    className="flex flex-col gap-2 rounded-md border border-line bg-paper p-3 sm:flex-row sm:items-center"
                  >
                    <label htmlFor="price-manual" className="text-sm text-ink-2 sm:flex-1">What price does the shop show you today?</label>
                    <div className="flex gap-2">
                      <input
                        id="price-manual"
                        inputMode="decimal"
                        value={manual}
                        onChange={(e) => setManual(e.target.value)}
                        placeholder={product.currency ?? "Price"}
                        className="h-10 min-w-0 flex-1 rounded-md border border-line bg-surface px-3 text-[16px] text-ink focus:border-ink-3 focus:outline-none sm:w-36 sm:flex-none"
                      />
                      <button type="submit" className="h-10 shrink-0 rounded-md bg-ink px-4 text-sm font-medium text-paper hover:bg-ink/85">Use it</button>
                    </div>
                  </form>
                )}

                <VerdictCard analysis={analysis} product={product} historyLoading={historyLoading} />

                <Stats analysis={analysis} currency={product.currency} historyLoading={historyLoading} />

                {/* Chart */}
                <section aria-labelledby="price-chart-title" className="min-w-0 rounded-lg border border-line bg-surface p-3 sm:p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 id="price-chart-title" className="text-[15px] font-semibold text-ink">Price history</h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="inline-flex rounded-md border border-line bg-paper p-0.5" role="group" aria-label="Time range">
                        {RANGES.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            aria-pressed={range === r.id}
                            onClick={() => setRange(r.id)}
                            className={cn("h-8 min-w-9 rounded-[5px] px-2.5 text-[12px] font-medium", range === r.id ? "bg-ink text-paper" : "text-ink-2 hover:text-ink")}
                          >
                            {r.label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        aria-pressed={showTable}
                        onClick={() => setShowTable((v) => !v)}
                        title="Show every price as a table"
                        className={cn("inline-flex size-9 items-center justify-center rounded-md border border-line", showTable ? "bg-ink text-paper" : "bg-paper text-ink-2 hover:text-ink")}
                      >
                        <Table2 aria-hidden className="size-4" />
                        <span className="sr-only">Show every price as a table</span>
                      </button>
                    </div>
                  </div>
                  {amazonChart && (
                    <div className="mb-3 inline-flex max-w-full rounded-md border border-line bg-paper p-0.5" role="tablist" aria-label="Which chart">
                      {([["ours", `Saved prices · ${points.length}`], ["amazon", "Amazon daily"]] as const).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={view === id}
                          onClick={() => setChartView(id)}
                          className={cn("h-8 rounded-[5px] px-3 text-[12px] font-medium", view === id ? "bg-ink text-paper" : "text-ink-2 hover:text-ink")}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {view === "amazon" && amazonChart ? (
                    <AmazonChart chart={amazonChart} title={product.title} />
                  ) : shown.length >= 2 ? (
                    <PriceChart points={shown} currency={product.currency} usual={analysis.stats.median} target={target} className="h-64 w-full sm:h-80" />
                  ) : (
                    <div className="flex h-44 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-line bg-paper px-4 text-center text-sm text-ink-3">
                      {historyLoading || similar?.phase === "loading" ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <CircleDashed aria-hidden className="size-5" />}
                      {historyLoading || similar?.phase === "loading"
                        ? "Looking for older prices in the Internet Archive… the chart fills in as they arrive."
                        : "No saved past prices for this product yet."}
                      {amazonChart && !historyLoading && (
                        <button type="button" onClick={() => setChartView("amazon")} className="mt-1 text-[13px] font-medium text-ink underline underline-offset-2">
                          See Amazon&apos;s daily chart
                        </button>
                      )}
                    </div>
                  )}
                  <ArchiveStatus state={archive} onResume={resumeArchive} onRetry={() => product && void startArchive(product, current)} />
                  {similar && (
                    <p className="mt-2 flex items-start gap-2 text-[12px] leading-relaxed text-ink-3" aria-live="polite">
                      {similar.phase === "loading" && <Loader2 aria-hidden className="mt-0.5 size-3.5 shrink-0 animate-spin" />}
                      <span>
                        {similar.phase === "loading"
                          ? `This listing has few saved prices, so we're adding archived prices of the same model from other listings (${similar.from.join(", ")})… ${similar.found} so far`
                          : similar.found
                            ? `Added ${similar.found} archived price${similar.found === 1 ? "" : "s"} of the same model and size from other listings (${similar.from.join(", ")}). Hover the chart to see which.`
                            : "Other listings of the same model had no saved prices either."}
                      </span>
                    </p>
                  )}
                  {thinHistory && (
                    <p className="mt-3 rounded-md border border-line bg-paper px-3 py-2 text-[13px] leading-relaxed text-ink-2">
                      Few saved prices exist for this product yet (it may be new, or rarely archived), so the advice leans on the sale calendar.
                      {amazonChart ? " Amazon's own daily chart shows its full history. " : " "}
                      From today every check adds a price here{watched ? "" : ": watch it and check back"}.
                    </p>
                  )}
                  {showTable && <PointsTable points={points} currency={product.currency} />}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => download(`price-history-${slug(product.title)}.csv`, toCsv(points, product.currency), "text/csv")}
                      disabled={!points.length}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-paper px-3 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-50"
                    >
                      <Download aria-hidden className="size-4" /> Download CSV
                    </button>
                    <button type="button" onClick={share} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-paper px-3 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink">
                      {copied ? <Check aria-hidden className="size-4 text-success" /> : <Copy aria-hidden className="size-4" />} {copied ? "Link copied" : "Share"}
                    </button>
                  </div>
                </section>

                <CompareCard product={product} current={current} compare={compare} userCurrency={userCurrency} fx={fx} onPick={(url) => void lookup(url, { keepResults: true })} />

                {analysis.fakeDiscount && (
                  <div className="flex gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4">
                    <ShieldAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
                    <div>
                      <p className="text-[15px] font-semibold text-ink">That discount isn&apos;t what it seems</p>
                      <p className="mt-1 text-sm leading-relaxed text-ink-2">{analysis.fakeDiscount.text}</p>
                    </div>
                  </div>
                )}
              </div>

              {/* Side column: keep track, where to buy, when the sales are. Sticky beside the chart on wide screens. */}
              <aside aria-label="Watch, availability and sales" className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:sticky lg:top-24 lg:col-span-4 lg:grid-cols-1">
                <WatchCard
                  product={product}
                  watched={Boolean(watched)}
                  targetText={targetText}
                  onTarget={saveTarget}
                  onToggle={toggleWatch}
                  current={current}
                  suggested={analysis.target}
                />
                <ReachCard product={product} countries={countries} />
                <div className="sm:col-span-2 lg:col-span-1">
                  <SalesCard analysis={analysis} product={product} country={countryName} />
                </div>
              </aside>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Watchlist */}
        {watchlist.length > 0 && (
          <Watchlist
            items={watchlist}
            checking={checking}
            onOpen={(w) => {
              setInput(w.url);
              void lookup(w.url);
              inputRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
            }}
            onRemove={(k) => removeWatch(k)}
            onRecheck={() => void recheckAll()}
            activeKey={product?.key}
          />
        )}

        <BookmarkletHelp />
      </div>
    </Workbench>
  );
}

/** Placeholder shaped like the result, so the page doesn't jump when it arrives. */
function LookupSkeleton() {
  return (
    <div aria-live="polite" className="grid gap-4">
      <p className="flex items-center gap-2 text-sm text-ink-2">
        <Loader2 aria-hidden className="size-4 animate-spin text-accent" />
        Opening the shop&apos;s page and reading today&apos;s price… (a sleeping server can take up to a minute to wake)
      </p>
      <div className="flex animate-pulse gap-4" aria-hidden>
        <div className="size-20 shrink-0 rounded-md bg-paper-2 sm:size-24" />
        <div className="grid flex-1 content-start gap-2.5 pt-1">
          <div className="h-4 w-4/5 rounded bg-paper-2" />
          <div className="h-4 w-2/5 rounded bg-paper-2" />
          <div className="h-7 w-32 rounded bg-paper-2" />
        </div>
      </div>
      <div className="h-28 animate-pulse rounded-lg bg-paper-2" aria-hidden />
    </div>
  );
}

/* ---------- Pieces ---------- */

function converted(value: number | null | undefined, from: string | null | undefined, to: string | null, fx: Fx | null) {
  if (value == null || !from || !to || from === to) return null;
  const v = convert(value, from, to, fx);
  return v == null ? null : `≈ ${formatMoney(v, to)}`;
}

function ProductHeader({ product, current, userCurrency, fx, onReset }: { product: Product; current: number | null; userCurrency: string | null; fx: Fx | null; onReset: () => void }) {
  const stock = {
    in_stock: { label: "In stock", cls: "text-success border-success/40" },
    limited: { label: "Only a few left", cls: "text-warning border-warning/40" },
    out_of_stock: { label: "Out of stock", cls: "text-danger border-danger/40" },
    preorder: { label: "Pre-order", cls: "text-ink-2 border-line" },
    unknown: null,
  }[product.availability];
  const approx = converted(current, product.currency, userCurrency, fx);
  const off = product.list_price && current && product.list_price > current ? 1 - current / product.list_price : null;
  return (
    <div className="flex gap-3 sm:gap-4">
      <a
        href={product.canonical_url}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-white p-1 sm:size-28"
        aria-label={`Open ${product.title ?? "the product"} in the shop`}
      >
        {product.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
          <img src={product.image} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
        ) : (
          <Store aria-hidden className="size-7 text-ink-3" />
        )}
      </a>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h2 title={product.title ?? undefined} className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink sm:line-clamp-3 sm:text-[17px]">
            {product.title ?? "Product"}
          </h2>
          <button type="button" onClick={onReset} className="-mr-1 -mt-1 inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" title="Start over">
            <X aria-hidden className="size-4" />
            <span className="sr-only">Start over</span>
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13px] text-ink-2">
          <span className="inline-flex items-center gap-1"><Store aria-hidden className="size-3.5 text-ink-3" />{product.store.name}</span>
          {stock && <span className={cn("label-mono inline-flex h-5 items-center rounded-sm border px-1.5 text-[12px]", stock.cls)}>{stock.label}</span>}
          {product.rating ? <span className="tabular-nums">★ {product.rating.toFixed(1)}{product.reviews ? ` (${product.reviews.toLocaleString()})` : ""}</span> : null}
          <a href={product.canonical_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 text-ink underline decoration-line underline-offset-2 hover:decoration-ink">
            Open in shop <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </div>
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-[24px] font-semibold tabular-nums tracking-tight text-ink sm:text-[28px]">{formatMoney(current, product.currency)}</span>
          {off != null && (
            <>
              <span className="text-sm tabular-nums text-ink-3 line-through">{formatMoney(product.list_price, product.currency)}</span>
              <span className="label-mono rounded-sm bg-success/10 px-1.5 text-[12px] text-success">{pct(off)} off</span>
            </>
          )}
          {approx && <span className="text-sm tabular-nums text-ink-2">{approx}</span>}
        </p>
        {product.method === "page scripts" && <p className="mt-1 text-[12px] text-warning">Read from the page&apos;s code: check it matches the shop.</p>}
      </div>
    </div>
  );
}

const VERDICT_STYLE: Record<Analysis["verdict"], { icon: typeof CircleCheck; tone: string; bar: string; iconTone: string }> = {
  buy: { icon: CircleCheck, tone: "border-success/50 bg-success/5", bar: "bg-success", iconTone: "text-success" },
  fair: { icon: Check, tone: "border-ink-3/50 bg-paper", bar: "bg-ink", iconTone: "text-ink-2" },
  wait: { icon: Hourglass, tone: "border-warning/50 bg-warning/5", bar: "bg-warning", iconTone: "text-warning" },
  "wait-strong": { icon: Clock, tone: "border-danger/40 bg-danger/5", bar: "bg-danger", iconTone: "text-danger" },
  elsewhere: { icon: Store, tone: "border-warning/50 bg-warning/5", bar: "bg-warning", iconTone: "text-warning" },
  unavailable: { icon: AlertTriangle, tone: "border-line bg-paper", bar: "bg-ink-3", iconTone: "text-ink-2" },
  unknown: { icon: CircleDashed, tone: "border-line bg-paper", bar: "bg-ink-3", iconTone: "text-ink-3" },
};

function VerdictCard({ analysis, product, historyLoading }: { analysis: Analysis; product: Product; historyLoading: boolean }) {
  const s = VERDICT_STYLE[analysis.verdict];
  const Icon = s.icon;
  const showTarget = analysis.target && (analysis.verdict === "wait" || analysis.verdict === "wait-strong" || analysis.verdict === "fair");
  return (
    <section aria-live="polite" aria-label="Should you buy now?" className={cn("rounded-lg border p-4 sm:p-5", s.tone)}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <Icon aria-hidden className={cn("mt-0.5 size-6 shrink-0", s.iconTone)} />
          <div className="min-w-0">
            <p className="label-mono text-ink-3">Our advice</p>
            <h3 className="mt-0.5 text-[18px] font-semibold leading-snug text-ink sm:text-[21px]">{analysis.headline}</h3>
          </div>
        </div>
        {analysis.verdict !== "unknown" && (
          <div className="shrink-0 rounded-md border border-line/70 bg-surface/70 px-3 py-2 sm:w-52" title="Higher means a better moment to buy">
            <div className="flex items-baseline justify-between gap-3 text-[12px] text-ink-3">
              <span>Buy-time score</span>
              <span className="text-[17px] font-semibold tabular-nums text-ink">
                {analysis.score}
                <span className="text-[12px] font-normal text-ink-3">/100</span>
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={analysis.score} aria-label="Buy-time score">
              <div className={cn("h-full rounded-full transition-[width] duration-500", s.bar)} style={{ width: `${analysis.score}%` }} />
            </div>
            <p className="mt-1.5 flex items-center gap-1 whitespace-nowrap text-[12px] text-ink-3">
              {historyLoading && <Loader2 aria-hidden className="size-3 animate-spin" />}
              Confidence: {analysis.confidence}
              {historyLoading ? " · updating" : ""}
            </p>
          </div>
        )}
      </div>
      {analysis.reasons.length > 0 && (
        <ul className="mt-4 grid grid-cols-1 gap-2 border-t border-line/70 pt-3">
          {analysis.reasons.map((r) => (
            <li key={r.text} className="flex gap-2.5 text-sm leading-relaxed text-ink-2">
              {r.tone === "good" ? (
                <TrendingDown aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
              ) : r.tone === "bad" ? (
                <TrendingUp aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
              ) : (
                <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
              )}
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      )}
      {showTarget && (
        <p className="mt-3 rounded-md bg-surface/70 px-3 py-2 text-sm text-ink">
          A good price to wait for: <strong className="tabular-nums">{formatMoney(analysis.target, product.currency)}</strong> or less
          {analysis.current ? ` (${pct(1 - analysis.target! / analysis.current)} below today)` : ""}.
        </p>
      )}
    </section>
  );
}

function Stats({ analysis, currency, historyLoading }: { analysis: Analysis; currency?: string | null; historyLoading: boolean }) {
  const { low, high, average, points } = analysis.stats;
  // With only today's price, "lowest / average / highest" would all repeat it: say what we know instead.
  if (points < 2 || !low || !high || low.price === high.price) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-line bg-surface px-4 py-3">
        <div>
          <p className="label-mono text-ink-3">Today</p>
          <p className="mt-0.5 text-[18px] font-semibold tabular-nums text-ink">{formatMoney(analysis.current, currency)}</p>
        </div>
        <p className="flex items-center gap-1.5 text-[13px] text-ink-3">
          {historyLoading && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
          {historyLoading ? "Collecting past prices…" : points >= 2 ? `Same price at all ${points} checks so far` : "No past prices to compare yet"}
        </p>
      </div>
    );
  }
  const items = [
    {
      label: "Today",
      value: formatMoney(analysis.current, currency),
      sub: analysis.stats.fromLow != null && analysis.stats.fromLow > 0.005 ? `${pct(analysis.stats.fromLow)} above lowest` : analysis.current ? "the lowest seen" : "",
      tone: analysis.stats.fromLow != null && analysis.stats.fromLow <= 0.005 ? "text-success" : "text-ink-3",
    },
    { label: "Lowest", value: formatMoney(low.price, currency), sub: formatDay(low.date), tone: "text-ink-3" },
    { label: "Average", value: formatMoney(average ? Math.round(average) : null, currency), sub: `from ${points} prices`, tone: "text-ink-3" },
    { label: "Highest", value: formatMoney(high.price, currency), sub: formatDay(high.date), tone: "text-ink-3" },
  ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-line bg-line [gap:1px] sm:grid-cols-4">
      {items.map((it) => (
        <div key={it.label} className="min-w-0 bg-surface p-3">
          <dt className="label-mono text-ink-3">{it.label}</dt>
          <dd className="mt-1 truncate text-[17px] font-semibold tabular-nums text-ink">{it.value}</dd>
          {it.sub && <dd className={cn("truncate text-[12px]", it.tone)}>{it.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

function ArchiveStatus({ state, onResume, onRetry }: { state: ArchiveState; onResume: () => void; onRetry: () => void }) {
  if (state.phase === "idle") return null;
  const busy = state.phase === "index" || state.phase === "prices";
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-ink-3" aria-live="polite">
      {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
      {state.phase === "index" && <span>Asking the Internet Archive for saved copies of this page (10–30 s)…</span>}
      {state.phase === "prices" && (
        <>
          <span>Reading old prices: {state.done} of {state.total} saved copies · {state.found} found</span>
          <span className="h-1 w-24 overflow-hidden rounded-full bg-line"><span className="block h-full bg-accent transition-[width]" style={{ width: `${(state.done / Math.max(1, state.total)) * 100}%` }} /></span>
        </>
      )}
      {state.phase === "done" && (
        <span>{state.message ?? `Checked ${state.total} saved copies from ${state.captures.toLocaleString()} in the archive: ${state.found} had a readable price.`}</span>
      )}
      {state.phase === "paused" && (
        <>
          <span>{state.message ?? "Some old prices weren't loaded."}</span>
          <button type="button" onClick={onResume} className="inline-flex items-center gap-1 text-ink underline underline-offset-2"><RefreshCw aria-hidden className="size-3.5" /> Load the rest</button>
        </>
      )}
      {state.phase === "failed" && (
        <>
          <span>{state.message}</span>
          <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 text-ink underline underline-offset-2"><RefreshCw aria-hidden className="size-3.5" /> Try again</button>
        </>
      )}
    </div>
  );
}

function PointsTable({ points, currency }: { points: PricePoint[]; currency?: string | null }) {
  return (
    <div className="mt-3 max-h-72 overflow-auto rounded-md border border-line">
      <table className="w-full text-left text-[13px]">
        <thead className="sticky top-0 bg-paper text-ink-3">
          <tr>
            <th className="px-3 py-2 font-medium">Date</th>
            <th className="px-3 py-2 font-medium">Price</th>
            <th className="px-3 py-2 font-medium">From</th>
          </tr>
        </thead>
        <tbody>
          {[...points].reverse().map((p) => (
            <tr key={p.date} className="border-t border-line">
              <td className="px-3 py-1.5 text-ink-2">{formatDay(p.date)}</td>
              <td className="px-3 py-1.5 font-medium text-ink">{formatMoney(p.price, currency)}</td>
              <td className="px-3 py-1.5 text-ink-3">{SOURCE_LABEL[p.source]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReachCard({ product, countries }: { product: Product; countries: Country[] }) {
  const r = product.reach;
  const look = {
    available: { icon: CircleCheck, cls: "text-success", title: "Sold in your country" },
    ships_to_you: { icon: Globe, cls: "text-success", title: "Delivers to your country" },
    may_ship: { icon: Globe, cls: "text-warning", title: "May ship to you" },
    not_available: { icon: AlertTriangle, cls: "text-danger", title: "Not sold where you are" },
    unknown: { icon: MapPin, cls: "text-ink-3", title: "Where it's sold" },
  }[r.status];
  const Icon = look.icon;
  const storeCountry = countries.find((c) => c.code === product.store.country)?.name;
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Icon aria-hidden className={cn("size-5 shrink-0", look.cls)} />{look.title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{r.message}</p>
      {storeCountry && r.status !== "available" && <p className="mt-1 text-[12px] text-ink-3">{product.store.name} is based in {storeCountry}{product.store.ships_intl ? " and ships abroad" : ""}.</p>}
      {r.local_stores.length > 0 && (
        <div className="mt-3">
          <p className="label-mono mb-1.5 text-ink-3">{r.status === "available" ? "Search it at" : "Find it near you"}</p>
          <div className="flex flex-wrap gap-1.5">
            {r.local_stores.map((s) => (
              <a key={s.store} href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-paper px-2.5 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink">
                {s.name} <ArrowUpRight aria-hidden className="size-3.5" />
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function WatchCard({ product, watched, targetText, onTarget, onToggle, current, suggested }: {
  product: Product; watched: boolean; targetText: string; onTarget: (t: string) => void; onToggle: () => void; current: number | null; suggested: number | null;
}) {
  const target = Number(targetText);
  const hit = watched && target > 0 && current != null && current <= target;
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Bell aria-hidden className="size-5 shrink-0 text-ink-2" />Watch the price</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Set the price you&apos;d pay. Saved on this device; press “Check all” in your watchlist any time.</p>
      <div className="mt-3 flex gap-2">
        <label htmlFor="price-target" className="sr-only">Target price</label>
        <div className="flex min-w-0 flex-1 items-center rounded-md border border-line bg-surface focus-within:border-ink-3">
          <span aria-hidden className="pl-3 text-[13px] text-ink-3">{product.currency ?? ""}</span>
          <input
            id="price-target"
            inputMode="decimal"
            value={targetText}
            onChange={(e) => onTarget(e.target.value.replace(/[^0-9.]/g, ""))}
            placeholder={suggested ? String(Math.round(suggested)) : "Target price"}
            className="h-10 min-w-0 flex-1 bg-transparent px-2 text-[16px] tabular-nums text-ink placeholder:text-ink-3 focus:outline-none sm:text-sm"
          />
        </div>
        <button
          type="button"
          onClick={onToggle}
          className={cn("inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md px-3.5 text-sm font-medium", watched ? "border border-line bg-paper text-ink hover:border-ink-3" : "bg-ink text-paper hover:bg-ink/85")}
        >
          {watched ? <BellOff aria-hidden className="size-4" /> : <Bell aria-hidden className="size-4" />}
          {watched ? "Stop" : "Watch"}
        </button>
      </div>
      {suggested && !targetText && (
        <button type="button" onClick={() => onTarget(String(Math.round(suggested)))} className="mt-2 text-left text-[12px] text-ink-3 underline decoration-line underline-offset-2 hover:text-ink">
          Use the suggested target: {formatMoney(suggested, product.currency)}
        </button>
      )}
      {watched && !hit && <p className="mt-2 text-[12px] text-success">Watching. It&apos;s in your watchlist below.</p>}
      {hit && <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-success"><CircleCheck aria-hidden className="size-4" />It&apos;s at or below your target now.</p>}
    </section>
  );
}

function SalesCard({ analysis, product, country }: { analysis: Analysis; product: Product; country: string | null }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const sales = analysis.sales.filter((s) => s.end >= todayIso).slice(0, 5);
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><CalendarPlus aria-hidden className="size-5 shrink-0 text-ink-2" />Next big sales{country ? ` in ${country}` : ""}</h3>
      {analysis.release && <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{analysis.release.text}</p>}
      {sales.length ? (
        <ul className="mt-3 grid grid-cols-1 gap-2">
          {sales.map((s) => {
            const on = s.start <= todayIso;
            return (
              <li key={s.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 rounded-md border border-line bg-paper px-3 py-2.5">
                <div className="min-w-[12rem] flex-1">
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm font-medium leading-snug text-ink">
                    {s.name}
                    {on && <span className="label-mono rounded-sm bg-success/10 px-1 text-[12px] text-success">On now</span>}
                  </p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">
                    {formatDay(s.start, false)} – {formatDay(s.end)}
                    {s.estimated ? " · estimated" : ""} · often up to {pct(s.depth)} off {s.weight >= 1 ? categoryLabel(analysis.category) : "many items"}
                  </p>
                </div>
                {!on && (
                  <button
                    type="button"
                    onClick={() => {
                      download(`${slug(s.name)}.ics`, saleIcs(s, { title: product.title, url: product.canonical_url }), "text/calendar");
                      triggerHaptic("success");
                    }}
                    title="Add a reminder to your calendar"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink"
                  >
                    <CalendarPlus aria-hidden className="size-3.5" /> Remind me
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1.5 text-sm text-ink-2">No big sales for {categoryLabel(analysis.category)} in the next four months.</p>
      )}
    </section>
  );
}

function SearchResults({ results, query, picked, userCurrency, fx, onPick }: {
  results: SearchResponse; query: string; picked: string | null; userCurrency: string | null; fx: Fx | null; onPick: (url: string) => void;
}) {
  const [all, setAll] = useState(false);
  const terms = matchTerms(query);
  const priced = results.results.filter((r) => r.price && matchScore(r.title, terms) >= 0.6);
  const value = (r: SearchResult) => convert(r.price ?? 0, r.currency, userCurrency, fx) ?? r.price ?? 0;
  const cheapest = priced.length > 1 ? priced.reduce((a, b) => (value(b) < value(a) ? b : a)) : null;
  // Four at first (the open one always among them), so the product's details aren't pushed far down.
  const openIndex = results.results.findIndex((r) => r.url === picked);
  const visible = all ? results.results : results.results.filter((_, i) => i < 4 || i === openIndex);
  return (
    <section aria-labelledby="results-title" className="grid grid-cols-1 gap-3">
      {results.message && <Notice tone="info">{results.message}</Notice>}
      {results.results.length > 0 && (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="results-title" className="text-[15px] font-semibold text-ink">
              {results.results.length} products for “{results.query}”
            </h3>
            <p className="text-[12px] text-ink-3">Tap one to see its price history</p>
          </div>
          <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {visible.map((r) => {
              const approx = converted(r.price, r.currency, userCurrency, fx);
              const open = picked === r.url;
              return (
                <li key={r.url} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={open}
                    onClick={() => onPick(r.url)}
                    className={cn(
                      "flex h-full w-full items-center gap-3 rounded-md border bg-paper p-2.5 text-left transition-colors hover:border-ink-3",
                      open ? "border-ink ring-1 ring-ink" : "border-line",
                    )}
                  >
                    <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-white p-0.5">
                      {r.image ? (
                        // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
                        <img src={r.image} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
                      ) : (
                        <Store aria-hidden className="size-5 text-ink-3" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[13px] font-medium leading-snug text-ink" title={r.title}>{r.title}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-ink-3">
                        <span>{r.store_name}</span>
                        <span aria-hidden>·</span>
                        {r.price ? (
                          <span className="font-semibold tabular-nums text-ink">
                            {formatMoney(r.price, r.currency)}
                            {approx && <span className="ml-1 font-normal text-ink-3">{approx}</span>}
                          </span>
                        ) : (
                          <span>price on the shop&apos;s page</span>
                        )}
                        {open && <span className="label-mono rounded-sm bg-ink px-1.5 text-[12px] text-paper">Showing</span>}
                        {cheapest === r && <span className="label-mono rounded-sm bg-success/10 px-1.5 text-[12px] text-success">Lowest</span>}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {results.results.length > visible.length && (
            <button type="button" onClick={() => setAll(true)} className="justify-self-start text-[13px] font-medium text-ink underline decoration-line underline-offset-2 hover:decoration-ink">
              Show all {results.results.length} results
            </button>
          )}
        </>
      )}
      {results.links.length > 0 && (
        <details className="group rounded-md border border-line bg-paper px-3 py-2 [&_summary::-webkit-details-marker]:hidden" open={results.results.length === 0}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium text-ink-2">
            Search it on {results.links.length} more shops in your country
            <span aria-hidden className="text-ink-3 transition-transform group-open:rotate-45">+</span>
          </summary>
          <div className="mt-2 flex flex-wrap gap-1.5 pb-1">
            {results.links.map((l) => (
              <a key={l.store} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink">
                {l.name} <ArrowUpRight aria-hidden className="size-3.5" />
              </a>
            ))}
          </div>
          <p className="pb-1 text-[12px] text-ink-3">Found it there? Copy the product&apos;s link and paste it in the box above.</p>
        </details>
      )}
    </section>
  );
}

function Watchlist({ items, checking, onOpen, onRemove, onRecheck, activeKey }: {
  items: WatchItem[]; checking: string | null; onOpen: (w: WatchItem) => void; onRemove: (k: string) => void; onRecheck: () => void; activeKey?: string;
}) {
  return (
    <section aria-labelledby="watchlist-title" className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="watchlist-title" className="text-[15px] font-semibold text-ink">Your watchlist <span className="font-normal text-ink-3">({items.length})</span></h3>
        <button type="button" onClick={onRecheck} disabled={Boolean(checking)} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-paper px-3 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-60">
          <RefreshCw aria-hidden className={cn("size-4", checking && "animate-spin")} /> {checking ? "Checking…" : "Check all"}
        </button>
      </div>
      <ul className="grid grid-cols-1 gap-2">
        {items.map((w) => {
          const prev = w.points.filter((p) => p.date < (w.points.at(-1)?.date ?? "")).at(-1)?.price;
          const change = w.last && prev ? (w.last - prev) / prev : null;
          const hit = w.target && w.last != null && w.last <= w.target;
          return (
            <li key={w.key} className={cn("flex items-center gap-3 rounded-md border bg-paper p-2", activeKey === w.key ? "border-ink-3" : "border-line")}>
              <button type="button" onClick={() => onOpen(w)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-white">
                  {w.image ? (
                    // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
                    <img src={w.image} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
                  ) : (
                    <Store aria-hidden className="size-4 text-ink-3" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{w.title}</span>
                  <span className="block text-[12px] text-ink-3">
                    {w.store} · {formatMoney(w.last, w.currency)}
                    {change != null && Math.abs(change) >= 0.005 && <span className={change < 0 ? "text-success" : "text-danger"}> {change < 0 ? "▼" : "▲"} {pct(Math.abs(change))}</span>}
                    {w.target ? ` · target ${formatMoney(w.target, w.currency)}` : ""}
                    {checking === w.key ? " · checking…" : ""}
                  </span>
                </span>
                {hit && <span className="label-mono shrink-0 rounded-sm bg-success/10 px-1.5 text-[12px] text-success">Target hit</span>}
              </button>
              <button type="button" onClick={() => onRemove(w.key)} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" title="Remove">
                <X aria-hidden className="size-4" />
                <span className="sr-only">Remove {w.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function BookmarkletHelp() {
  const ref = useRef<HTMLAnchorElement>(null);
  // React blocks javascript: URLs in JSX, so the bookmarklet's address is set on the element directly.
  useEffect(() => {
    ref.current?.setAttribute("href", bookmarklet(window.location.origin));
  }, []);
  return (
    <details className="group rounded-lg border border-line bg-paper p-4 [&_summary::-webkit-details-marker]:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-ink">
        <span className="flex items-center gap-2"><ShieldAlert aria-hidden className="size-4 text-ink-2" />Shop blocks us, or shows prices only when you&apos;re signed in?</span>
        <span className="text-ink-3 transition-transform group-open:rotate-45">+</span>
      </summary>
      <div className="mt-3 grid gap-2 text-sm leading-relaxed text-ink-2">
        <p>Some shops turn away servers. Drag this button to your bookmarks bar, then click it on any product page: it reads the price there, in your own browser, and opens it here with its history.</p>
        <p>
          <a
            ref={ref}
            onClick={(e) => e.preventDefault()}
            draggable
            className="inline-flex h-9 cursor-grab items-center gap-1.5 rounded-md border border-ink bg-surface px-3 text-[13px] font-medium text-ink"
          >
            <TrendingDown aria-hidden className="size-4" /> Price check
          </a>
        </p>
        <p className="text-[12px] text-ink-3">On a phone, copy a product&apos;s link from the shop&apos;s app (Share → Copy link) and paste it above instead.</p>
      </div>
    </details>
  );
}

function AmazonChart({ chart, title }: { chart: { image: string; page: string }; title?: string | null }) {
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  // Keepa draws its labels at a fixed pixel size, so the image is asked for at the width it's shown
  // (never under 420 px: narrower phones scroll it sideways rather than shrinking the text).
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width / 40) * 40));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  if (failed) return <p className="rounded-md border border-dashed border-line bg-paper p-4 text-sm text-ink-3">Amazon&apos;s daily chart isn&apos;t available for this product.</p>;
  const w = Math.min(1000, Math.max(420, width || 800));
  const h = w < 640 ? 300 : 340;
  const src = chart.image.replace(/width=\d+/, `width=${w}`).replace(/height=\d+/, `height=${h}`);
  return (
    <figure className="overflow-hidden rounded-md border border-line bg-white">
      <div ref={setBox} className="overflow-x-auto overscroll-x-contain">
        {width > 0 && (
          // eslint-disable-next-line @next/next/no-img-element -- a chart image served by Keepa for this product.
          <img
            key={src}
            src={src}
            width={w}
            height={h}
            alt={`Daily Amazon price chart${title ? ` for ${title}` : ""}`}
            className="block h-auto max-w-none"
            style={{ width: w }}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
          />
        )}
        {width === 0 && <div className="aspect-[900/340] w-full animate-pulse bg-paper-2" aria-hidden />}
      </div>
      <figcaption className="border-t border-line bg-paper px-3 py-1.5 text-[12px] leading-relaxed text-ink-3">
        Amazon&apos;s price, every day, charted by{" "}
        <a href={chart.page} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">Keepa</a>. The time range follows the buttons above
        {width > 0 && width < 420 ? "; swipe sideways to see it all" : ""}.
      </figcaption>
    </figure>
  );
}

function Thumb({ src, className }: { src?: string | null; className?: string }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-sm border border-line/60 bg-white p-0.5", className)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
        <img src={src} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
      ) : (
        <Store aria-hidden className="size-4 text-ink-3" />
      )}
    </span>
  );
}

function CompareCard({ product, current, compare, userCurrency, fx, onPick }: {
  product: Product; current: number | null; compare: CompareState | null; userCurrency: string | null; fx: Fx | null; onPick: (url: string) => void;
}) {
  if (!compare) return null;
  const here = current ? [{ title: product.title ?? "This product", url: product.canonical_url, store: product.store.id, store_name: product.store.name, price: current, currency: product.currency, image: product.image } as SearchResult] : [];
  const rows = [...here, ...compare.items];
  const value = (r: SearchResult) => convert(r.price ?? 0, r.currency, userCurrency, fx) ?? r.price ?? 0;
  rows.sort((a, b) => value(a) - value(b));
  const best = rows[0];
  const mineValue = current ? (convert(current, product.currency, userCurrency, fx) ?? current) : null;
  return (
    <section aria-labelledby="compare-title" className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="compare-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Store aria-hidden className="size-5 shrink-0 text-ink-2" />Compare prices</h3>
        {!compare.loading && compare.items.length > 0 && <p className="text-[12px] text-ink-3">The same product, cheapest first</p>}
      </div>
      {compare.loading ? (
        <div className="mt-3 grid gap-2" aria-live="polite">
          <p className="flex items-center gap-2 text-sm text-ink-3"><Loader2 aria-hidden className="size-4 animate-spin" /> Looking for this product on other shops…</p>
          <div className="h-14 animate-pulse rounded-md bg-paper-2" aria-hidden />
          <div className="h-14 animate-pulse rounded-md bg-paper-2" aria-hidden />
        </div>
      ) : compare.items.length === 0 ? (
        <>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-2">We didn&apos;t find this exact product with a price on other shops in your country. The links under “{product.reach.status === "available" ? "Sold in your country" : "Where it's sold"}” search them for you.</p>
          <Variants items={compare.variants} userCurrency={userCurrency} fx={fx} onPick={onPick} />
        </>
      ) : (
        <>
          <ul className="mt-3 grid grid-cols-1 gap-2">
            {rows.map((r) => {
              const mine = r.url === product.canonical_url;
              const approx = converted(r.price, r.currency, userCurrency, fx);
              const diff = mineValue != null && !mine ? value(r) - mineValue : 0;
              return (
                <li key={r.url} className={cn("flex min-w-0 items-center gap-3 rounded-md border bg-paper p-2.5", mine ? "border-ink-3" : "border-line")}>
                  <Thumb src={r.image} className="size-11 sm:size-12" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[13px] font-medium leading-snug text-ink" title={r.title}>{r.title}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-ink-3">
                      <span>{r.store_name}</span>
                      {mine && <span className="label-mono rounded-sm bg-ink px-1.5 text-[12px] text-paper">This one</span>}
                      {r === best && rows.length > 1 && <span className="label-mono rounded-sm bg-success/10 px-1.5 text-[12px] text-success">Lowest</span>}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-right">
                      <span className="block text-[15px] font-semibold tabular-nums text-ink">{formatMoney(r.price, r.currency)}</span>
                      {approx && <span className="block text-[12px] tabular-nums text-ink-3">{approx}</span>}
                      {!mine && Math.abs(diff) >= 1 && (
                        <span className={cn("block text-[12px] tabular-nums", diff < 0 ? "text-success" : "text-ink-3")}>
                          {diff < 0 ? "save " : "+"}
                          {formatMoney(Math.abs(diff), userCurrency ?? product.currency)}
                        </span>
                      )}
                    </span>
                    {!mine && (
                      <button type="button" onClick={() => onPick(r.url)} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-2 hover:border-ink-3 hover:text-ink">
                        See history
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          <Variants items={compare.variants} userCurrency={userCurrency} fx={fx} onPick={onPick} />
        </>
      )}
    </section>
  );
}

function Variants({ items, userCurrency, fx, onPick }: { items: SearchResult[]; userCurrency: string | null; fx: Fx | null; onPick: (url: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="mt-4">
      <p className="label-mono mb-1.5 text-ink-3">Other versions (different storage or size)</p>
      <ul className="grid grid-cols-1 gap-1.5">
        {items.map((r) => {
          const approx = converted(r.price, r.currency, userCurrency, fx);
          return (
            <li key={r.url} className="min-w-0">
              <button
                type="button"
                onClick={() => onPick(r.url)}
                className="flex w-full min-w-0 items-center gap-3 rounded-md border border-line bg-paper px-2.5 py-2 text-left transition-colors hover:border-ink-3"
              >
                <Thumb src={r.image} className="size-9" />
                <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug text-ink-2" title={r.title}>{r.title}</span>
                <span className="shrink-0 text-right text-[13px] font-medium tabular-nums text-ink">
                  {formatMoney(r.price, r.currency)}
                  {approx && <span className="block text-[12px] font-normal text-ink-3">{approx}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
