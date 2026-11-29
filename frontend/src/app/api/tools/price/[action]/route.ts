import type { NextRequest } from "next/server";
import { apiError, getJson, postJson } from "@/lib/backend";

/**
 * Price history & buy-time checker (backend/app/api/v1/endpoints/price.py). Small JSON both ways.
 *
 * GET  /api/tools/price/capabilities       countries, shops, shared-history flag
 * GET  /api/tools/price/fx?base=USD        exchange rates
 * GET  /api/tools/price/country            the visitor's country, from the host's edge (no lookup service)
 * POST /api/tools/price/lookup             {"url", "country"} → product, today's price, reach, known history
 * POST /api/tools/price/search             {"query", "country"} → products on shops in that country
 * POST /api/tools/price/archive-index      {"url"} → archived copies to read past prices from
 * POST /api/tools/price/archive-prices     {"url", "snapshots", ...} → prices from up to 6 copies
 */

export const maxDuration = 60;

export async function GET(req: NextRequest, ctx: RouteContext<"/api/tools/price/[action]">) {
  const { action } = await ctx.params;
  if (action === "capabilities") return getJson("price/capabilities", "Couldn't load the shop list.");
  if (action === "fx") {
    const base = (new URL(req.url).searchParams.get("base") ?? "USD").toUpperCase();
    if (!/^[A-Z]{3}$/.test(base)) return apiError(400, "Give a 3-letter currency code.");
    return getJson(`price/fx?base=${base}`, "Exchange rates aren't available right now.");
  }
  if (action === "country") {
    const cc = req.headers.get("x-vercel-ip-country") ?? req.headers.get("cf-ipcountry");
    return Response.json({ country: cc && /^[A-Z]{2}$/.test(cc) ? cc : null }, { headers: { "Cache-Control": "private, no-store" } });
  }
  return apiError(404, "Unknown action.");
}

const POSTS: Record<string, { path: string; maxBytes: number; timeoutMs: number; failed: string }> = {
  lookup: { path: "price/lookup", maxBytes: 4_000, timeoutMs: 55_000, failed: "We couldn't read that product." },
  search: { path: "price/search", maxBytes: 1_000, timeoutMs: 45_000, failed: "We couldn't search the shops just now." },
  "archive-index": { path: "price/archive/index", maxBytes: 4_000, timeoutMs: 58_000, failed: "We couldn't reach the Internet Archive." },
  "archive-prices": { path: "price/archive/prices", maxBytes: 24_000, timeoutMs: 58_000, failed: "We couldn't read the archived prices." },
};

export async function POST(req: NextRequest, ctx: RouteContext<"/api/tools/price/[action]">) {
  const { action } = await ctx.params;
  const route = POSTS[action];
  if (!route) return apiError(404, "Unknown action.");
  return postJson(req, route.path, route);
}
