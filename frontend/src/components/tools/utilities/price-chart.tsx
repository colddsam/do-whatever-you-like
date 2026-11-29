"use client";

import { useEffect, useRef, useState } from "react";
import type { ECharts, EChartsCoreOption } from "echarts";
import { formatDay, formatMoney, SOURCE_LABEL, type PricePoint } from "@/lib/price-tracker";

// The site's tokens (globals.css). One series, so the line is ink; accent marks today and the target.
const INK = "#15140F";
const INK2 = "#57544A";
const INK3 = "#8A867A";
const LINE = "#DAD5C8";
const ACCENT = "#EB4A10";
const SUCCESS = "#2F7D4F";
const SURFACE = "#FBFAF6";

/**
 * The price over time: a step line (a price holds until it changes), a crosshair tooltip, dashed
 * reference lines for the usual price and your target, and the lowest point labelled.
 */
export function PriceChart({
  points,
  currency,
  usual,
  target,
  className,
}: {
  points: PricePoint[];
  currency?: string | null;
  usual?: number | null;
  target?: number | null;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const [lib, setLib] = useState<typeof import("echarts") | null>(null);

  useEffect(() => {
    let live = true;
    void import("echarts").then((m) => live && setLib(m));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!lib || !box.current) return;
    const c = lib.init(box.current, undefined, { renderer: "svg" });
    chart.current = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(box.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, [lib]);

  useEffect(() => {
    const c = chart.current;
    if (!c || !points.length) return;
    const money = (v: number) => formatMoney(v, currency);
    const low = points.reduce((a, b) => (b.price < a.price ? b : a));
    const last = points[points.length - 1];
    const narrow = (box.current?.clientWidth ?? 600) < 480;
    const lines: object[] = [];
    if (usual)
      lines.push({ yAxis: usual, lineStyle: { color: INK3, type: [4, 4], width: 1 }, label: { formatter: `Usual ${money(usual)}`, color: INK2, fontSize: 12, position: "insideStartTop" } });
    if (target)
      lines.push({ yAxis: target, lineStyle: { color: ACCENT, type: [6, 4], width: 1.5 }, label: { formatter: `Target ${money(target)}`, color: ACCENT, fontSize: 12, position: "insideEndTop" } });
    const option: EChartsCoreOption = {
      animationDuration: 500,
      grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: INK3, width: 1 } },
        backgroundColor: SURFACE,
        borderColor: LINE,
        textStyle: { color: INK, fontSize: 13 },
        formatter: (items: { data: [number, number, string] }[]) => {
          const d = items[0]?.data;
          if (!d) return "";
          const diff = last.price ? (d[1] - last.price) / last.price : 0;
          const vs = Math.abs(diff) < 0.005 ? "same as today" : `${diff > 0 ? "+" : "−"}${Math.abs(diff * 100).toFixed(0)}% vs today`;
          return `<div style="font-size:12px;color:${INK2}">${formatDay(new Date(d[0]))}</div><div style="font-weight:600;font-size:15px">${money(d[1])}</div><div style="font-size:12px;color:${INK2}">${vs} · ${SOURCE_LABEL[d[2] as PricePoint["source"]] ?? ""}</div>`;
        },
      },
      xAxis: {
        type: "time",
        axisLine: { lineStyle: { color: LINE } },
        axisTick: { show: false },
        axisLabel: { color: INK3, fontSize: 12, hideOverlap: true },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitNumber: narrow ? 3 : 4,
        axisLabel: { color: INK3, fontSize: 12, formatter: (v: number) => formatMoney(v, currency, { compact: true }) },
        splitLine: { lineStyle: { color: LINE, opacity: 0.6 } },
      },
      series: [
        {
          type: "line",
          step: "end",
          data: points.map((p) => [new Date(`${p.date}T00:00:00Z`).getTime(), p.price, p.source]),
          showSymbol: points.length <= 40,
          symbol: "circle",
          symbolSize: 8,
          itemStyle: { color: INK, borderColor: SURFACE, borderWidth: 2 },
          lineStyle: { color: INK, width: 2 },
          areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: "rgba(21,20,15,0.10)" }, { offset: 1, color: "rgba(21,20,15,0)" }] } },
          markLine: lines.length ? { symbol: "none", silent: true, data: lines } : undefined,
          markPoint: {
            symbol: "circle",
            symbolSize: 10,
            data: [
              // When today is the low, "Now" already marks it; a second label would collide.
              ...(low.date === last.date ? [] : [{
                coord: [new Date(`${low.date}T00:00:00Z`).getTime(), low.price],
                itemStyle: { color: SUCCESS, borderColor: SURFACE, borderWidth: 2 },
                label: { show: true, position: "bottom", formatter: `Low ${money(low.price)}`, color: SUCCESS, fontSize: 12, fontWeight: 600 },
              }]),
              {
                coord: [new Date(`${last.date}T00:00:00Z`).getTime(), last.price],
                itemStyle: { color: ACCENT, borderColor: SURFACE, borderWidth: 2 },
                symbolSize: 12,
                // Right-aligned so it never runs off the chart's right edge.
                label: { show: !narrow || low.date !== last.date, position: "top", align: "right", offset: [6, 0], formatter: `Now ${money(last.price)}`, color: INK, fontSize: 12, fontWeight: 600 },
              },
            ],
          },
        },
      ],
    };
    c.setOption(option, true);
  }, [lib, points, currency, usual, target]);

  return (
    <div
      ref={box}
      role="img"
      aria-label={points.length ? `Price history: ${points.length} prices from ${formatDay(points[0].date)} to ${formatDay(points[points.length - 1].date)}` : "Price history"}
      className={className}
    />
  );
}
