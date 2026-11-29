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
  Clock,
  Copy,
  Download,
  Globe,
  Hourglass,
  Link2,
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

const EXAMPLES = [
  { label: "Amazon", url: "https://www.amazon.in/dp/B09XS7JWHH" },
  { label: "Flipkart", url: "https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W" },
  { label: "Myntra", url: "https://www.myntra.com/tshirts/roadster/roadster-men-black-cotton-pure-cotton-t-shirt/1700944/buy" },
];

const RANGES = [
  { id: "3m", label: "3M", days: 92 },
  { id: "6m", label: "6M", days: 183 },
  { id: "1y", label: "1Y", days: 366 },
  { id: "all", label: "All", days: Infinity },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

type Mode = "link" | "search";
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
  const [mode, setMode] = useState<Mode>("link");
  const [link, setLink] = useState("");
  const [query, setQuery] = useState("");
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
  const [checking, setChecking] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [compare, setCompare] = useState<CompareState | null>(null);
  const [chartView, setChartView] = useState<"ours" | "amazon">("ours");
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

  const lookup = async (raw: string, opts: { cc?: string; given?: { p?: number; c?: string; t?: string; img?: string } } = {}) => {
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
        setLink(checked.url);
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
        setChartView("ours");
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
    const q = (text ?? query).trim();
    if (q.length < 2) {
      setError("Type what you're looking for, e.g. “iPhone 16 128GB”.");
      return;
    }
    if (/^https?:\/\//i.test(q)) {
      setMode("link");
      setLink(q);
      void lookup(q);
      return;
    }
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
      const best = [...r.results].sort((a, b) => matchScore(b.title, terms) - matchScore(a.title, terms) || Number(!b.price) - Number(!a.price))[0];
      if (best) void lookup(best.url, { cc: cc ?? (country || "US") });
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
        setLink(url);
        const p = Number(params.get("p"));
        void lookup(url, {
          cc,
          given: params.get("p") || params.get("t") ? { p: p > 0 ? p : undefined, c: params.get("c") ?? undefined, t: params.get("t") ?? undefined, img: params.get("img") ?? undefined } : undefined,
        });
      } else if (params.get("q") && !started.current) {
        started.current = true;
        setMode("search");
        setQuery(params.get("q")!);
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
  const thinHistory = Boolean(product) && archiveDone && ownPoints < 4 && similar?.phase !== "loading" && points.length < 4;
  // With few saved prices, Amazon's own daily chart says more, so it opens first.
  const view: "ours" | "amazon" = amazonChart && (chartView === "amazon" || (thinHistory && chartView === "ours" && points.length < 2)) ? "amazon" : "ours";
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

  return (
    <Workbench
      steps={stepsFor(tool)}
      current={stepIndex}
      footer={
        <p className="text-[12px] leading-relaxed text-ink-3">
          Today&apos;s price is read from the shop&apos;s page; past prices come from copies saved by the{" "}
          <a href="https://web.archive.org" target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2 hover:text-ink">Internet Archive</a>
          {sharedHistory ? " and from prices other visitors saw" : ""}. Exchange rates from ExchangeRate-API. Sale dates marked “estimated” follow each event&apos;s usual timing. Advice is a guide, not a promise:
          prices can change at any moment. Your watchlist stays on this device.
        </p>
      }
    >
      <div className="grid grid-cols-1 gap-5 p-4 sm:p-6">
        {/* Country + mode */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="How to find the product" className="inline-flex rounded-md border border-line bg-paper p-0.5">
            {([["link", "Paste a link", Link2], ["search", "Search products", Search]] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                onClick={() => {
                  setMode(id);
                  setError(null);
                }}
                className={cn("inline-flex h-9 items-center gap-1.5 rounded-[7px] px-3 text-sm font-medium transition-colors", mode === id ? "bg-ink text-paper" : "text-ink-2 hover:text-ink")}
              >
                <Icon aria-hidden className="size-4" />
                {label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <MapPin aria-hidden className="size-4 text-ink-3" />
            <span className="sr-only sm:not-sr-only">I shop in</span>
            <select
              value={country}
              onChange={(e) => {
                setCountry(e.target.value);
                if (product) void lookup(product.url, { cc: e.target.value });
              }}
              className="h-9 max-w-[12rem] rounded-md border border-line bg-surface px-2 text-sm text-ink focus:border-ink-3 focus:outline-none"
            >
              {!country && <option value="">Choose…</option>}
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.currency})
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Inputs */}
        {mode === "link" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void lookup(link);
            }}
            className="grid gap-2.5"
          >
            <label htmlFor="price-link" className="label-mono text-ink-3">Product link from any shop</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="price-link"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://www.amazon.in/dp/…  or any shop's product page"
                className="h-12 min-w-0 flex-1 rounded-md border border-line bg-surface px-3.5 text-[15px] text-ink placeholder:text-ink-3 focus:border-ink-3 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy === "lookup"}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-md bg-ink px-5 text-[15px] font-medium text-paper transition-colors hover:bg-ink/85 disabled:opacity-60"
              >
                {busy === "lookup" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <TrendingDown aria-hidden className="size-4" />}
                {busy === "lookup" ? "Checking…" : "Check price history"}
              </button>
            </div>
            {!product && !busy && (
              <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink-3">
                Try:
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => {
                      setLink(ex.url);
                      void lookup(ex.url);
                    }}
                    className="rounded-sm border border-line bg-paper px-2 py-0.5 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink"
                  >
                    {ex.label}
                  </button>
                ))}
                <span>· works with Amazon, Flipkart, Walmart, eBay, Shopify shops and most others</span>
              </p>
            )}
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
            className="grid gap-2.5"
          >
            <label htmlFor="price-q" className="label-mono text-ink-3">What are you looking for?</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="price-q"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. Sony WH-1000XM5, iPhone 16 128GB, air fryer"
                className="h-12 min-w-0 flex-1 rounded-md border border-line bg-surface px-3.5 text-[15px] text-ink placeholder:text-ink-3 focus:border-ink-3 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy === "search"}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-md bg-ink px-5 text-[15px] font-medium text-paper transition-colors hover:bg-ink/85 disabled:opacity-60"
              >
                {busy === "search" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Search aria-hidden className="size-4" />}
                {busy === "search" ? "Searching shops…" : "Search shops"}
              </button>
            </div>
          </form>
        )}

        {error && <Notice tone="danger">{error}</Notice>}

        {busy === "lookup" && (
          <div aria-live="polite" className="flex items-center gap-3 rounded-md border border-line bg-paper px-4 py-3.5 text-sm text-ink-2">
            <Loader2 aria-hidden className="size-4 animate-spin text-accent" />
            Opening the shop&apos;s page and reading today&apos;s price… (a sleeping server can take up to a minute to wake)
          </div>
        )}

        {/* Search results */}
        {mode === "search" && results && (
          <SearchResults results={results} query={query} picked={picked} userCurrency={userCurrency} fx={fx} onPick={(url) => void lookup(url)} />
        )}

        {/* The product */}
        <AnimatePresence initial={false}>
          {product && analysis && (
            <motion.div
              key={product.key}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35, ease: EASE }}
              className="grid min-w-0 grid-cols-1 gap-4"
            >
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
                      className="h-10 w-36 rounded-md border border-line bg-surface px-3 text-sm text-ink focus:border-ink-3 focus:outline-none"
                    />
                    <button type="submit" className="h-10 rounded-md bg-ink px-4 text-sm font-medium text-paper hover:bg-ink/85">Use it</button>
                  </div>
                </form>
              )}

              <VerdictCard analysis={analysis} product={product} historyLoading={historyLoading} />

              <Stats analysis={analysis} currency={product.currency} />

              {/* Chart */}
              <section aria-labelledby="price-chart-title" className="min-w-0 rounded-lg border border-line bg-surface p-3 sm:p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 id="price-chart-title" className="text-[15px] font-semibold text-ink">Price history</h3>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-md border border-line bg-paper p-0.5" role="group" aria-label="Time range">
                      {RANGES.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          aria-pressed={range === r.id}
                          onClick={() => setRange(r.id)}
                          className={cn("h-7 rounded-[5px] px-2.5 text-[12px] font-medium", range === r.id ? "bg-ink text-paper" : "text-ink-2 hover:text-ink")}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      aria-pressed={showTable}
                      onClick={() => setShowTable((v) => !v)}
                      title="Show as a table"
                      className={cn("inline-flex size-8 items-center justify-center rounded-md border border-line", showTable ? "bg-ink text-paper" : "bg-paper text-ink-2 hover:text-ink")}
                    >
                      <Table2 aria-hidden className="size-4" />
                      <span className="sr-only">Show as a table</span>
                    </button>
                  </div>
                </div>
                {amazonChart && (
                  <div className="mb-2 inline-flex rounded-md border border-line bg-paper p-0.5" role="tablist" aria-label="Which chart">
                    {([["ours", `Saved prices (${points.length})`], ["amazon", "Amazon daily chart"]] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={view === id}
                        onClick={() => setChartView(id)}
                        className={cn("h-7 rounded-[5px] px-2.5 text-[12px] font-medium", view === id ? "bg-ink text-paper" : "text-ink-2 hover:text-ink")}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {view === "amazon" && amazonChart ? (
                  <AmazonChart chart={amazonChart} title={product.title} />
                ) : shown.length >= 2 ? (
                  <PriceChart points={shown} currency={product.currency} usual={analysis.stats.median} target={target} className="h-64 w-full sm:h-72" />
                ) : (
                  <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-line bg-paper text-center text-sm text-ink-3">
                    {historyLoading ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <CircleDashed aria-hidden className="size-5" />}
                    {historyLoading ? "Looking for older prices in the Internet Archive…" : "No saved past prices for this product yet."}
                  </div>
                )}
                <ArchiveStatus state={archive} onResume={resumeArchive} onRetry={() => product && void startArchive(product, current)} />
                {similar && (
                  <p className="mt-2 flex items-center gap-2 text-[12px] text-ink-3" aria-live="polite">
                    {similar.phase === "loading" && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
                    {similar.phase === "loading"
                      ? `This listing has few saved prices, so we're adding archived prices of the same model from other listings (${similar.from.join(", ")})… ${similar.found} so far`
                      : similar.found
                        ? `Added ${similar.found} archived price${similar.found === 1 ? "" : "s"} of the same model and size from other listings (${similar.from.join(", ")}). Hover the chart to see which.`
                        : "Other listings of the same model had no saved prices either."}
                  </p>
                )}
                {thinHistory && (
                  <p className="mt-2 rounded-md border border-line bg-paper px-3 py-2 text-[13px] leading-relaxed text-ink-2">
                    Few saved prices exist for this product yet (it may be new, or rarely archived), so the advice leans on the sale calendar.
                    {amazonChart ? " Amazon's own daily price chart is shown instead. " : " "}
                    From today every check adds a price here{watched ? "" : ": add it to your watchlist below and check back"}.
                  </p>
                )}
                {showTable && <PointsTable points={points} currency={product.currency} />}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => download(`price-history-${slug(product.title)}.csv`, toCsv(points, product.currency), "text/csv")} disabled={!points.length} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-paper px-3 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-50">
                    <Download aria-hidden className="size-4" /> CSV
                  </button>
                  <button type="button" onClick={share} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-paper px-3 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink">
                    {copied ? <Check aria-hidden className="size-4 text-success" /> : <Copy aria-hidden className="size-4" />} {copied ? "Link copied" : "Share"}
                  </button>
                </div>
              </section>

              <CompareCard product={product} current={current} compare={compare} userCurrency={userCurrency} fx={fx} onPick={(url) => void lookup(url)} />

              {analysis.fakeDiscount && (
                <div className="flex gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4">
                  <ShieldAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
                  <div>
                    <p className="text-[15px] font-semibold text-ink">That discount isn&apos;t what it seems</p>
                    <p className="mt-1 text-sm leading-relaxed text-ink-2">{analysis.fakeDiscount.text}</p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <ReachCard product={product} countries={countries} />
                <WatchCard
                  product={product}
                  watched={Boolean(watched)}
                  targetText={targetText}
                  onTarget={saveTarget}
                  onToggle={toggleWatch}
                  current={current}
                  suggested={analysis.target}
                />
              </div>

              <SalesCard analysis={analysis} product={product} country={countries.find((c) => c.code === country)?.name ?? null} />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Watchlist */}
        {watchlist.length > 0 && (
          <Watchlist
            items={watchlist}
            checking={checking}
            onOpen={(w) => { setMode("link"); setLink(w.url); void lookup(w.url); }}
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
  return (
    <div className="flex gap-3 sm:gap-4">
      <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-white sm:size-24">
        {product.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
          <img src={product.image} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
        ) : (
          <Store aria-hidden className="size-7 text-ink-3" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="line-clamp-2 text-[16px] font-semibold leading-snug text-ink sm:text-[17px]">{product.title ?? "Product"}</h2>
          <button type="button" onClick={onReset} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" title="Start over">
            <X aria-hidden className="size-4" />
            <span className="sr-only">Start over</span>
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-ink-2">
          <span className="inline-flex items-center gap-1"><Store aria-hidden className="size-3.5 text-ink-3" />{product.store.name}</span>
          {stock && <span className={cn("label-mono inline-flex h-5 items-center rounded-sm border px-1.5 text-[12px]", stock.cls)}>{stock.label}</span>}
          {product.rating ? <span>★ {product.rating.toFixed(1)}{product.reviews ? ` (${product.reviews.toLocaleString()})` : ""}</span> : null}
          <a href={product.canonical_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 text-ink underline decoration-line underline-offset-2 hover:decoration-ink">
            Open in shop <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </div>
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[26px] font-semibold tracking-tight text-ink">{formatMoney(current, product.currency)}</span>
          {product.list_price && current && product.list_price > current && (
            <span className="text-sm text-ink-3 line-through">{formatMoney(product.list_price, product.currency)}</span>
          )}
          {approx && <span className="text-sm text-ink-2">{approx}</span>}
          {product.method === "page scripts" && <span className="text-[12px] text-warning">(read from the page&apos;s code: check it matches the shop)</span>}
        </p>
      </div>
    </div>
  );
}

const VERDICT_STYLE: Record<Analysis["verdict"], { icon: typeof CircleCheck; tone: string; bar: string; label: string }> = {
  buy: { icon: CircleCheck, tone: "border-success/50 bg-success/5", bar: "bg-success", label: "Buy now" },
  fair: { icon: Check, tone: "border-ink-3/50 bg-paper", bar: "bg-ink", label: "Fair price" },
  wait: { icon: Hourglass, tone: "border-warning/50 bg-warning/5", bar: "bg-warning", label: "Wait if you can" },
  "wait-strong": { icon: Clock, tone: "border-danger/40 bg-danger/5", bar: "bg-danger", label: "Wait" },
  elsewhere: { icon: Store, tone: "border-warning/50 bg-warning/5", bar: "bg-warning", label: "Cheaper elsewhere" },
  unavailable: { icon: AlertTriangle, tone: "border-line bg-paper", bar: "bg-ink-3", label: "Out of stock" },
  unknown: { icon: CircleDashed, tone: "border-line bg-paper", bar: "bg-ink-3", label: "Not sure yet" },
};

function VerdictCard({ analysis, product, historyLoading }: { analysis: Analysis; product: Product; historyLoading: boolean }) {
  const s = VERDICT_STYLE[analysis.verdict];
  const Icon = s.icon;
  return (
    <section aria-live="polite" aria-label="Should you buy now?" className={cn("rounded-lg border p-4 sm:p-5", s.tone)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Icon aria-hidden className={cn("mt-0.5 size-6 shrink-0", analysis.verdict === "buy" ? "text-success" : analysis.verdict === "wait" || analysis.verdict === "elsewhere" ? "text-warning" : analysis.verdict === "wait-strong" ? "text-danger" : "text-ink-2")} />
          <div>
            <p className="label-mono text-ink-3">{s.label}</p>
            <h3 className="mt-0.5 text-[19px] font-semibold leading-snug text-ink sm:text-[21px]">{analysis.headline}</h3>
          </div>
        </div>
        {analysis.verdict !== "unknown" && (
          <div className="min-w-[9rem]" title="Higher means a better moment to buy">
            <div className="flex items-baseline justify-between text-[12px] text-ink-3">
              <span>Buy-time score</span>
              <span className="text-[15px] font-semibold text-ink">{analysis.score}<span className="text-[12px] font-normal text-ink-3">/100</span></span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={analysis.score} aria-label="Buy-time score">
              <div className={cn("h-full rounded-full transition-[width] duration-500", s.bar)} style={{ width: `${analysis.score}%` }} />
            </div>
            <p className="mt-1 text-[12px] text-ink-3">
              Confidence: {analysis.confidence}
              {historyLoading ? " · updating…" : ""}
            </p>
          </div>
        )}
      </div>
      {analysis.reasons.length > 0 && (
        <ul className="mt-3 grid grid-cols-1 gap-1.5">
          {analysis.reasons.map((r) => (
            <li key={r.text} className="flex gap-2 text-sm leading-relaxed text-ink-2">
              {r.tone === "good" ? <TrendingDown aria-hidden className="mt-0.5 size-4 shrink-0 text-success" /> : r.tone === "bad" ? <TrendingUp aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" /> : <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />}
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      )}
      {analysis.target && (analysis.verdict === "wait" || analysis.verdict === "wait-strong" || analysis.verdict === "fair") && (
        <p className="mt-3 text-sm text-ink">
          A good price to wait for: <strong>{formatMoney(analysis.target, product.currency)}</strong> or less
          {analysis.current ? ` (${pct(1 - analysis.target / analysis.current)} below today)` : ""}.
        </p>
      )}
    </section>
  );
}

function Stats({ analysis, currency }: { analysis: Analysis; currency?: string | null }) {
  const { low, high, average, points, spanDays } = analysis.stats;
  const items = [
    { label: "Today", value: formatMoney(analysis.current, currency), sub: analysis.stats.fromLow != null && analysis.stats.fromLow > 0.005 ? `${pct(analysis.stats.fromLow)} above low` : analysis.current ? "at the low" : "" },
    { label: "Lowest", value: formatMoney(low?.price, currency), sub: low ? formatDay(low.date) : "" },
    { label: "Average", value: formatMoney(average ? Math.round(average) : null, currency), sub: points ? `${points} price${points === 1 ? "" : "s"}` : "" },
    { label: "Highest", value: formatMoney(high?.price, currency), sub: high ? formatDay(high.date) : spanDays ? "" : "" },
  ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-line sm:grid-cols-4">
      {items.map((it, i) => (
        <div key={it.label} className={cn("bg-surface p-3", i % 2 === 1 && "border-l border-line", i >= 2 && "border-t border-line sm:border-t-0", i === 2 && "sm:border-l")}>
          <dt className="label-mono text-ink-3">{it.label}</dt>
          <dd className="mt-1 text-[17px] font-semibold text-ink">{it.value}</dd>
          {it.sub && <dd className="text-[12px] text-ink-3">{it.sub}</dd>}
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
    <section className="rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Icon aria-hidden className={cn("size-5", look.cls)} />{look.title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{r.message}</p>
      {storeCountry && r.status !== "available" && <p className="mt-1 text-[12px] text-ink-3">{product.store.name} is based in {storeCountry}{product.store.ships_intl ? " and ships abroad" : ""}.</p>}
      {r.local_stores.length > 0 && (
        <div className="mt-3">
          <p className="label-mono mb-1.5 text-ink-3">{r.status === "available" ? "Compare at" : "Find it near you"}</p>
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
    <section className="rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Bell aria-hidden className="size-5 text-ink-2" />Watch the price</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Set the price you&apos;d pay. Your watchlist is kept on this device: open this page any time and press “Check all” to see what changed.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label htmlFor="price-target" className="sr-only">Target price</label>
        <input
          id="price-target"
          inputMode="decimal"
          value={targetText}
          onChange={(e) => onTarget(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder={suggested ? `e.g. ${Math.round(suggested)}` : `Target (${product.currency ?? "price"})`}
          className="h-10 w-40 rounded-md border border-line bg-surface px-3 text-sm text-ink focus:border-ink-3 focus:outline-none"
        />
        <button
          type="button"
          onClick={onToggle}
          className={cn("inline-flex h-10 items-center gap-1.5 rounded-md px-4 text-sm font-medium", watched ? "border border-line bg-paper text-ink hover:border-ink-3" : "bg-ink text-paper hover:bg-ink/85")}
        >
          {watched ? <BellOff aria-hidden className="size-4" /> : <Bell aria-hidden className="size-4" />}
          {watched ? "Stop watching" : "Watch"}
        </button>
      </div>
      {suggested && !targetText && <p className="mt-2 text-[12px] text-ink-3">Suggested from its history: {formatMoney(suggested, product.currency)}</p>}
      {hit && <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-success"><CircleCheck aria-hidden className="size-4" />It&apos;s at or below your target now.</p>}
    </section>
  );
}

function SalesCard({ analysis, product, country }: { analysis: Analysis; product: Product; country: string | null }) {
  const sales = analysis.sales.filter((s) => s.end >= new Date().toISOString().slice(0, 10)).slice(0, 5);
  return (
    <section className="rounded-lg border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><CalendarPlus aria-hidden className="size-5 text-ink-2" />Next big sales{country ? ` in ${country}` : ""}</h3>
      {analysis.release && <p className="mt-1.5 text-sm text-ink-2">{analysis.release.text}</p>}
      {sales.length ? (
        <ul className="mt-3 grid grid-cols-1 gap-2">
          {sales.map((s) => {
            const on = s.start <= new Date().toISOString().slice(0, 10);
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-paper px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    {s.name} {on && <span className="label-mono ml-1 rounded-sm bg-success/10 px-1 text-[12px] text-success">On now</span>}
                  </p>
                  <p className="text-[12px] text-ink-3">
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
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink"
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
  const terms = matchTerms(query);
  const priced = results.results.filter((r) => r.price && matchScore(r.title, terms) >= 0.6);
  const value = (r: SearchResult) => convert(r.price ?? 0, r.currency, userCurrency, fx) ?? r.price ?? 0;
  const cheapest = priced.length > 1 ? priced.reduce((a, b) => (value(b) < value(a) ? b : a)) : null;
  return (
    <div className="grid grid-cols-1 gap-3">
      {results.message && <Notice tone="info">{results.message}</Notice>}
      {results.results.length > 0 && (
        <>
          <p className="text-[13px] text-ink-2">
            {results.results.length} products found. The closest match opens below; pick another to see its price history.
          </p>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {results.results.map((r) => {
            const approx = converted(r.price, r.currency, userCurrency, fx);
            const open = picked === r.url;
            return (
              <li key={r.url}>
                <button type="button" aria-pressed={open} onClick={() => onPick(r.url)} className={cn("flex w-full items-center gap-3 rounded-md border bg-paper p-2.5 text-left transition-colors hover:border-ink-3", open ? "border-ink ring-1 ring-ink" : "border-line")}>
                  <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-white">
                    {r.image ? (
                      // eslint-disable-next-line @next/next/no-img-element -- remote shop images, any host.
                      <img src={r.image} alt="" className="size-full object-contain" referrerPolicy="no-referrer" loading="lazy" />
                    ) : (
                      <Store aria-hidden className="size-5 text-ink-3" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[13px] font-medium leading-snug text-ink">{r.title}</span>
                    <span className="mt-0.5 block text-[12px] text-ink-3">
                      {r.store_name}
                      {r.price ? <> · <span className="font-semibold text-ink">{formatMoney(r.price, r.currency)}</span>{approx ? ` ${approx}` : ""}</> : " · price on the shop's page"}
                    </span>
                    {(open || cheapest === r) && (
                      <span className="mt-1 flex gap-1.5">
                        {open && <span className="label-mono rounded-sm bg-ink px-1.5 text-[12px] text-paper">Showing</span>}
                        {cheapest === r && <span className="label-mono rounded-sm bg-success/10 px-1.5 text-[12px] text-success">Lowest price</span>}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        </>
      )}
      {results.links.length > 0 && (
        <div>
          <p className="label-mono mb-1.5 text-ink-3">Search other shops, then paste the product&apos;s link</p>
          <div className="flex flex-wrap gap-1.5">
            {results.links.map((l) => (
              <a key={l.store} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[13px] text-ink-2 hover:border-ink-3 hover:text-ink">
                {l.name} <ArrowUpRight aria-hidden className="size-3.5" />
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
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
  if (failed) return <p className="rounded-md border border-dashed border-line bg-paper p-4 text-sm text-ink-3">Amazon&apos;s daily chart isn&apos;t available for this product.</p>;
  return (
    <figure className="overflow-hidden rounded-md border border-line bg-white">
      {/* eslint-disable-next-line @next/next/no-img-element -- a chart image served by Keepa for this product. */}
      <img
        src={chart.image}
        alt={`Daily Amazon price chart${title ? ` for ${title}` : ""}`}
        className="h-auto w-full"
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
      <figcaption className="border-t border-line bg-paper px-3 py-1.5 text-[12px] text-ink-3">
        Amazon&apos;s price, every day, charted by{" "}
        <a href={chart.page} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">Keepa</a>. The time range follows the buttons above.
      </figcaption>
    </figure>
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
  return (
    <section aria-labelledby="compare-title" className="rounded-lg border border-line bg-surface p-4">
      <h3 id="compare-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Store aria-hidden className="size-5 text-ink-2" />Compare prices at other shops</h3>
      {compare.loading ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-ink-3"><Loader2 aria-hidden className="size-4 animate-spin" /> Looking for this product on other shops…</p>
      ) : compare.items.length === 0 ? (
        <>
          <p className="mt-1.5 text-sm text-ink-2">We didn&apos;t find this exact product with a price on other shops in your country. The shop links under “Sold in your country” search them for you.</p>
          <Variants items={compare.variants} userCurrency={userCurrency} fx={fx} onPick={onPick} />
        </>
      ) : (
        <>
        <ul className="mt-3 grid grid-cols-1 gap-2">
          {rows.map((r) => {
            const mine = r.url === product.canonical_url;
            const approx = converted(r.price, r.currency, userCurrency, fx);
            const diff = current && !mine ? value(r) - (convert(current, product.currency, userCurrency, fx) ?? current) : 0;
            return (
              <li key={r.url} className={cn("flex items-center gap-3 rounded-md border bg-paper p-2", mine ? "border-ink-3" : "border-line")}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{r.title}</span>
                  <span className="block text-[12px] text-ink-3">
                    {r.store_name}
                    {mine && " · this one"}
                    {r === best && rows.length > 1 && <span className="text-success"> · lowest</span>}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-[14px] font-semibold text-ink">{formatMoney(r.price, r.currency)}</span>
                  {approx && <span className="block text-[12px] text-ink-3">{approx}</span>}
                  {!mine && Math.abs(diff) >= 1 && (
                    <span className={cn("block text-[12px]", diff < 0 ? "text-success" : "text-ink-3")}>
                      {diff < 0 ? "−" : "+"}{formatMoney(Math.abs(diff), userCurrency ?? product.currency)}
                    </span>
                  )}
                </span>
                {!mine && (
                  <button type="button" onClick={() => onPick(r.url)} className="inline-flex h-8 shrink-0 items-center rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink">
                    History
                  </button>
                )}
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
    <div className="mt-3">
      <p className="label-mono mb-1.5 text-ink-3">Other versions (different storage or size)</p>
      <ul className="grid grid-cols-1 gap-1.5">
        {items.map((r) => (
          <li key={r.url} className="flex items-center gap-3 rounded-md border border-line bg-paper px-2.5 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{r.title}</span>
            <span className="shrink-0 text-[13px] font-medium text-ink">
              {formatMoney(r.price, r.currency)}
              {converted(r.price, r.currency, userCurrency, fx) ? <span className="ml-1 text-[12px] font-normal text-ink-3">{converted(r.price, r.currency, userCurrency, fx)}</span> : null}
            </span>
            <button type="button" onClick={() => onPick(r.url)} className="inline-flex h-7 shrink-0 items-center rounded-md border border-line bg-surface px-2 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink">
              History
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
