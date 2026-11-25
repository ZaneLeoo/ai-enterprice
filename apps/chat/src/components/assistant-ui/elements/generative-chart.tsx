"use client";

import { RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";

type ChartDataPoint = {
  label?: string | undefined;
  value: number;
};

type ChartSeriesInput = {
  label?: string | undefined;
  color?: string | undefined;
  data: ChartDataPoint[];
};

export type GenerativeChartProps = {
  variant: "area" | "line" | "bar" | "sparkline" | "pie";
  data?: ChartDataPoint[] | undefined;
  series?: ChartSeriesInput[] | undefined;
  stacked?: boolean | undefined;
  showAxis?: boolean | undefined;
  showLegend?: boolean | undefined;
  color?: string | undefined;
};

type NormalizedSeries = {
  label: string | undefined;
  color: string | undefined;
  values: number[];
  labels: (string | undefined)[];
};

type Scale = {
  min: number;
  max: number;
};

const CHART_HEIGHT = 40;
const NICE_MULTIPLES = [1, 2, 5];
const TICK_COUNT = 5;

const clampValue = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const yFor = (value: number, scale: Scale): number => {
  const span = scale.max - scale.min;
  return span > 0 ? CHART_HEIGHT - ((value - scale.min) / span) * CHART_HEIGHT : CHART_HEIGHT;
};

const xFor = (index: number, count: number): number =>
  count <= 1 ? 50 : (index / (count - 1)) * 100;

function normalizeSeries(
  seriesProp: ChartSeriesInput[] | undefined,
  dataProp: ChartDataPoint[] | undefined,
): { count: number; series: NormalizedSeries[] } {
  const rawSeries =
    Array.isArray(seriesProp) && seriesProp.length > 0
      ? seriesProp
      : [{ data: Array.isArray(dataProp) ? dataProp : [] }];
  const count = rawSeries.reduce((max, s) => {
    const len = Array.isArray(s?.data) ? s.data.length : 0;
    return Math.max(max, len);
  }, 0);
  return {
    count,
    series: rawSeries.map((s) => {
      const points = Array.isArray(s?.data) ? s.data : [];
      const values: number[] = [];
      const labels: (string | undefined)[] = [];
      for (let i = 0; i < count; i++) {
        const point = points[i];
        values.push(clampValue(point?.value));
        labels.push(typeof point?.label === "string" ? point.label : undefined);
      }
      return {
        label: typeof s?.label === "string" ? s.label : undefined,
        color: typeof s?.color === "string" ? s.color : undefined,
        values,
        labels,
      };
    }),
  };
}

function valueScale(values: number[]): Scale {
  let min = 0;
  let max = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return { min, max };
}

function computeScale(series: NormalizedSeries[], count: number, stacked: boolean): Scale {
  if (stacked) {
    let min = 0;
    let max = 0;
    for (let i = 0; i < count; i++) {
      let negative = 0;
      let positive = 0;
      for (const s of series) {
        const value = s.values[i] ?? 0;
        if (value < 0) negative += value;
        else positive += value;
      }
      min = Math.min(min, negative);
      max = Math.max(max, positive);
    }
    return { min, max };
  }
  return valueScale(series.flatMap((s) => s.values));
}

function niceMax(max: number): number {
  if (max <= 0) return 0;
  const exponent = Math.floor(Math.log10(max));
  for (const multiple of NICE_MULTIPLES) {
    const candidate = multiple * 10 ** exponent;
    if (candidate >= max) return candidate;
  }
  return 10 ** (exponent + 1);
}

function axisScale(scale: Scale): Scale {
  if (scale.min === 0) return { min: 0, max: niceMax(scale.max) };
  if (scale.max === 0) return { min: -niceMax(-scale.min), max: 0 };
  const step = niceMax(Math.max(-scale.min, scale.max) / 2);
  return { min: -2 * step, max: 2 * step };
}

function tickValues(scale: Scale): number[] {
  const ticks: number[] = [];
  if (scale.min === 0) {
    for (let i = 0; i < TICK_COUNT; i++) ticks.push((scale.max * (4 - i)) / 4);
    return ticks;
  }
  for (let i = 0; i < TICK_COUNT; i++) {
    ticks.push(scale.min + ((scale.max - scale.min) * (4 - i)) / 4);
  }
  return ticks;
}

function formatTick(value: number): string {
  return (Math.round(value * 100) / 100).toLocaleString("en-US");
}

const tooltipText = (
  seriesLabel: string | undefined,
  pointLabel: string | undefined,
  index: number,
  value: number,
): string =>
  `${seriesLabel ? `${seriesLabel}, ` : ""}${pointLabel || index + 1}: ${formatTick(value)}`;

const seriesColor = (
  series: NormalizedSeries,
  seriesCount: number,
  color: string | undefined,
): string | undefined =>
  series.color ?? (seriesCount === 1 && typeof color === "string" ? color : undefined);

function barGeometry(value: number, start: number, scale: Scale): { y: number; height: number } {
  const end = start + value;
  if (scale.min === 0 && start >= 0 && end >= 0) {
    const height = scale.max > 0 ? (value / scale.max) * CHART_HEIGHT : 0;
    return {
      y: CHART_HEIGHT - (scale.max > 0 ? (start / scale.max) * CHART_HEIGHT : 0) - height,
      height,
    };
  }
  const startY = yFor(start, scale);
  const endY = yFor(end, scale);
  return {
    y: Math.min(startY, endY),
    height: Math.abs(endY - startY),
  };
}

function pointTargets(
  series: NormalizedSeries,
  positions: number[],
  totalCount: number,
  visibleCount: number,
  scale: Scale,
) {
  const shownCount = Math.min(visibleCount, series.values.length);
  return series.values.slice(0, shownCount).map((value, i) => {
    const cx = xFor(i, totalCount);
    const cy = yFor(positions[i] ?? 0, scale);
    const isLast = i === shownCount - 1;
    return (
      <g key={i}>
        {isLast && (
          <circle data-aui="chart-active-dot" cx={cx} cy={cy} r={1.35} fill="currentColor" />
        )}
        <circle data-aui="chart-point" cx={cx} cy={cy} r={3.5} fill="transparent">
          <title>{tooltipText(series.label, series.labels[i], i, value)}</title>
        </circle>
      </g>
    );
  });
}

function renderSeriesMarks(
  variant: GenerativeChartProps["variant"],
  series: NormalizedSeries[],
  totalCount: number,
  visibleCount: number,
  scale: Scale,
  stacked: boolean,
  color: string | undefined,
) {
  const seriesCount = series.length;
  const shownCount = Math.min(visibleCount, totalCount);

  if (variant === "bar") {
    const slot = totalCount > 0 ? 100 / totalCount : 0;
    const gap = slot * 0.24;
    const groupWidth = slot - gap;
    const perSeriesWidth = stacked || seriesCount <= 1 ? groupWidth : groupWidth / seriesCount;
    const negatives = new Array<number>(totalCount).fill(0);
    const positives = new Array<number>(totalCount).fill(0);

    return series.map((s, seriesIndex) => {
      const marks = s.values.slice(0, shownCount).map((value, i) => {
        const start = stacked ? (value < 0 ? (negatives[i] ?? 0) : (positives[i] ?? 0)) : 0;
        const { y, height } = barGeometry(value, start, scale);
        const x =
          stacked || seriesCount <= 1
            ? i * slot + gap / 2
            : i * slot + gap / 2 + seriesIndex * perSeriesWidth;
        const isLeadingBar = seriesCount === 1 && i === shownCount - 1 && shownCount < totalCount;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={perSeriesWidth}
            height={Math.max(0.6, height)}
            rx={0.8}
            fill="currentColor"
            fillOpacity={isLeadingBar ? 1 : 0.88}
            data-aui="chart-bar"
          >
            <title>{tooltipText(s.label, s.labels[i], i, value)}</title>
          </rect>
        );
      });
      if (stacked) {
        for (let i = 0; i < shownCount; i++) {
          const value = s.values[i] ?? 0;
          if (value < 0) negatives[i] = (negatives[i] ?? 0) + value;
          else positives[i] = (positives[i] ?? 0) + value;
        }
      }
      return (
        <g
          key={seriesIndex}
          data-aui="chart-series"
          data-aui-series={seriesIndex % 5}
          data-aui-color={seriesColor(s, seriesCount, color)}
        >
          {marks}
        </g>
      );
    });
  }

  if (variant === "area") {
    const negatives = new Array<number>(totalCount).fill(0);
    const positives = new Array<number>(totalCount).fill(0);
    return series.map((s, seriesIndex) => {
      const bottoms = s.values.map((value, i) =>
        stacked ? (value < 0 ? (negatives[i] ?? 0) : (positives[i] ?? 0)) : 0,
      );
      const tops = s.values.map((value, i) => (stacked ? (bottoms[i] ?? 0) + value : value));
      if (stacked) {
        for (let i = 0; i < totalCount; i++) {
          const value = s.values[i] ?? 0;
          if (value < 0) negatives[i] = (negatives[i] ?? 0) + value;
          else positives[i] = (positives[i] ?? 0) + value;
        }
      }
      if (shownCount === 0) {
        return (
          <g
            key={seriesIndex}
            data-aui="chart-series"
            data-aui-series={seriesIndex % 5}
            data-aui-color={seriesColor(s, seriesCount, color)}
          />
        );
      }
      if (shownCount === 1) {
        const cx = xFor(0, totalCount);
        const cy = yFor(tops[0] ?? 0, scale);
        return (
          <g
            key={seriesIndex}
            data-aui="chart-series"
            data-aui-series={seriesIndex % 5}
            data-aui-color={seriesColor(s, seriesCount, color)}
          >
            <circle cx={cx} cy={cy} r={1.5} fill="currentColor" />
            {pointTargets(s, tops, totalCount, shownCount, scale)}
          </g>
        );
      }
      const topPoints = tops
        .slice(0, shownCount)
        .map((v, i) => `${xFor(i, totalCount)},${yFor(v, scale)}`);
      const bottomPoints = bottoms
        .slice(0, shownCount)
        .map((v, i) => `${xFor(i, totalCount)},${yFor(v, scale)}`)
        .reverse();
      return (
        <g
          key={seriesIndex}
          data-aui="chart-series"
          data-aui-series={seriesIndex % 5}
          data-aui-color={seriesColor(s, seriesCount, color)}
        >
          <polygon
            points={[...topPoints, ...bottomPoints].join(" ")}
            fill="currentColor"
            fillOpacity="0.16"
          />
          <polyline
            points={topPoints.join(" ")}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {pointTargets(s, tops, totalCount, shownCount, scale)}
        </g>
      );
    });
  }

  return series.map((s, seriesIndex) => {
    const shownValues = s.values.slice(0, shownCount);
    return (
      <g
        key={seriesIndex}
        data-aui="chart-series"
        data-aui-series={seriesIndex % 5}
        data-aui-color={seriesColor(s, series.length, color)}
      >
        {shownCount === 1 ? (
          <circle
            cx={xFor(0, totalCount)}
            cy={yFor(shownValues[0] ?? 0, scale)}
            r={1.5}
            fill="currentColor"
          />
        ) : shownCount > 1 ? (
          <polyline
            points={shownValues.map((v, i) => `${xFor(i, totalCount)},${yFor(v, scale)}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {variant === "line" ? pointTargets(s, s.values, totalCount, shownCount, scale) : null}
      </g>
    );
  });
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const PIE_CENTER = 60;
const PIE_OUTER_R = 48;
const PIE_INNER_R = 29;

function donutArcPath(startAngle: number, endAngle: number): string {
  const x1 = PIE_CENTER + PIE_OUTER_R * Math.cos(startAngle);
  const y1 = PIE_CENTER + PIE_OUTER_R * Math.sin(startAngle);
  const x2 = PIE_CENTER + PIE_OUTER_R * Math.cos(endAngle);
  const y2 = PIE_CENTER + PIE_OUTER_R * Math.sin(endAngle);
  const x3 = PIE_CENTER + PIE_INNER_R * Math.cos(endAngle);
  const y3 = PIE_CENTER + PIE_INNER_R * Math.sin(endAngle);
  const x4 = PIE_CENTER + PIE_INNER_R * Math.cos(startAngle);
  const y4 = PIE_CENTER + PIE_INNER_R * Math.sin(startAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return [
    `M ${x1.toFixed(3)} ${y1.toFixed(3)}`,
    `A ${PIE_OUTER_R} ${PIE_OUTER_R} 0 ${largeArc} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`,
    `L ${x3.toFixed(3)} ${y3.toFixed(3)}`,
    `A ${PIE_INNER_R} ${PIE_INNER_R} 0 ${largeArc} 0 ${x4.toFixed(3)} ${y4.toFixed(3)}`,
    "Z",
  ].join(" ");
}

function formatPercent(value: number, total: number): string {
  if (total <= 0) return "0%";
  const pct = (value / total) * 100;
  return `${pct >= 10 || Number.isInteger(pct) ? pct.toFixed(1).replace(/\.0$/, "") : pct.toFixed(1)}%`;
}

function buildPieGeometries(
  positiveSlices: Array<{ index: number; label: string; value: number }>,
  total: number,
) {
  let cursor = -Math.PI / 2;
  return positiveSlices.map((slice) => {
    const angle = total > 0 ? (slice.value / total) * Math.PI * 2 : 0;
    const startAngle = cursor;
    const endAngle = cursor + angle;
    cursor = endAngle;
    return {
      ...slice,
      startAngle,
      endAngle,
      isFullCircle: positiveSlices.length === 1 || angle >= Math.PI * 2 - 1e-4,
    };
  });
}

function PieChartView({
  points,
  showLegend,
}: {
  points: ChartDataPoint[];
  showLegend: boolean | undefined;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const slices = points.map((point, index) => ({
    index,
    label:
      typeof point.label === "string" && point.label.trim() ? point.label : `项目 ${index + 1}`,
    value: Math.max(0, clampValue(point.value)),
  }));
  const total = slices.reduce((sum, item) => sum + item.value, 0);
  const positiveSlices = slices.filter((item) => item.value > 0);
  const geometries = buildPieGeometries(positiveSlices, total);

  const activeSlice =
    activeIndex !== null ? (slices.find((item) => item.index === activeIndex) ?? null) : null;
  const centerValue = activeSlice ? formatPercent(activeSlice.value, total) : formatTick(total);
  const centerCaption = activeSlice
    ? activeSlice.label.length > 7
      ? `${activeSlice.label.slice(0, 6)}…`
      : activeSlice.label
    : "总计";

  return (
    <div data-aui="chart-pie-frame">
      <div data-aui="chart-pie-canvas">
        <svg
          data-aui="chart"
          data-aui-variant="pie"
          role="img"
          aria-label={`pie chart with ${slices.length} slices`}
          viewBox="0 0 120 120"
        >
          {geometries.map((slice) => {
            const isActive = activeIndex === slice.index;
            const isDimmed = activeIndex !== null && !isActive;
            const pct = formatPercent(slice.value, total);
            return (
              <g
                key={slice.index}
                data-aui="chart-pie-slice"
                data-aui-series={slice.index % 8}
                data-active={isActive ? "true" : undefined}
                data-dimmed={isDimmed ? "true" : undefined}
                tabIndex={0}
                role="graphics-symbol"
                aria-label={`${slice.label}: ${formatTick(slice.value)} (${pct})`}
                onMouseEnter={() => setActiveIndex(slice.index)}
                onMouseLeave={() => setActiveIndex((prev) => (prev === slice.index ? null : prev))}
                onFocus={() => setActiveIndex(slice.index)}
                onBlur={() => setActiveIndex((prev) => (prev === slice.index ? null : prev))}
              >
                {slice.isFullCircle ? (
                  <circle
                    cx={PIE_CENTER}
                    cy={PIE_CENTER}
                    r={(PIE_OUTER_R + PIE_INNER_R) / 2}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={PIE_OUTER_R - PIE_INNER_R}
                  />
                ) : (
                  <path
                    d={donutArcPath(slice.startAngle, slice.endAngle)}
                    fill="currentColor"
                    stroke="var(--card)"
                    strokeWidth={1.5}
                    strokeLinejoin="round"
                  />
                )}
                <title>{`${slice.label}: ${formatTick(slice.value)} (${pct})`}</title>
              </g>
            );
          })}
          <text
            x={PIE_CENTER}
            y={PIE_CENTER - 2}
            textAnchor="middle"
            dominantBaseline="central"
            data-aui="chart-pie-center-value"
          >
            {centerValue}
          </text>
          <text
            x={PIE_CENTER}
            y={PIE_CENTER + 12}
            textAnchor="middle"
            dominantBaseline="central"
            data-aui="chart-pie-center-label"
          >
            {centerCaption}
          </text>
        </svg>
      </div>
      {showLegend !== false ? (
        <div data-aui="chart-pie-legend" role="list">
          {slices.map((slice) => {
            const isActive = activeIndex === slice.index;
            const pct = formatPercent(slice.value, total);
            return (
              <div
                key={slice.index}
                role="listitem"
                data-aui="chart-pie-legend-row"
                data-aui-series={slice.index % 8}
                data-active={isActive ? "true" : undefined}
                onMouseEnter={() => setActiveIndex(slice.index)}
                onMouseLeave={() => setActiveIndex((prev) => (prev === slice.index ? null : prev))}
              >
                <span data-aui="chart-legend-swatch" />
                <span data-aui="chart-pie-legend-label" title={slice.label}>
                  {slice.label}
                </span>
                <span data-aui="chart-pie-legend-value">{formatTick(slice.value)}</span>
                <span data-aui="chart-pie-legend-pct">{pct}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function GenerativeChart({
  variant,
  data,
  series,
  stacked,
  showAxis,
  showLegend,
  color,
}: GenerativeChartProps) {
  const { count, series: normalized } = normalizeSeries(series, data);
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    count > 1 && !prefersReducedMotion() ? 1 : count,
  );
  const [replaySeed, setReplaySeed] = useState(0);

  useEffect(() => {
    if (variant === "pie" || count <= 1 || prefersReducedMotion()) {
      return;
    }
    const stepMs = Math.max(22, Math.min(48, Math.round(520 / count)));
    const timer = window.setInterval(() => {
      setVisibleCount((prev) => {
        if (prev >= count) {
          window.clearInterval(timer);
          return count;
        }
        return prev + 1;
      });
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [variant, count, replaySeed]);

  if (variant === "pie") {
    const piePoints =
      Array.isArray(data) && data.length > 0
        ? data
        : Array.isArray(series?.[0]?.data)
          ? series[0].data
          : [];
    return <PieChartView points={piePoints} showLegend={showLegend} />;
  }

  const effectiveVisible = Math.min(Math.max(visibleCount, count > 0 ? 1 : 0), count);
  const stackedScale = Boolean(stacked) && (variant === "bar" || variant === "area");
  const rawScale = computeScale(normalized, count, stackedScale);
  const scale = showAxis ? axisScale(rawScale) : rawScale;
  const marks = renderSeriesMarks(
    variant,
    normalized,
    count,
    effectiveVisible,
    scale,
    stackedScale,
    color,
  );
  const crossesZero = rawScale.min < 0 && rawScale.max > 0;
  const ticks = showAxis ? tickValues(scale) : [];

  const svg = (
    <svg
      data-aui="chart"
      data-aui-variant={variant}
      data-aui-color={color}
      role="img"
      aria-label={`${variant} chart with ${count} data points`}
      viewBox={`0 0 100 ${CHART_HEIGHT}`}
      preserveAspectRatio="none"
    >
      {showAxis &&
        ticks.map((_, idx) => {
          const y = (idx / Math.max(1, ticks.length - 1)) * CHART_HEIGHT;
          return (
            <line
              key={idx}
              data-aui="chart-gridline"
              x1={0}
              x2={100}
              y1={y}
              y2={y}
              stroke="currentColor"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      {crossesZero ? (
        <line
          data-aui="chart-zero"
          x1={0}
          x2={100}
          y1={yFor(0, scale)}
          y2={yFor(0, scale)}
          stroke="currentColor"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {marks}
    </svg>
  );

  if (!showAxis && !showLegend) {
    return svg;
  }

  return (
    <div data-aui="chart-frame" className="group/chart relative">
      {count > 1 && (
        <button
          type="button"
          data-aui="chart-replay"
          aria-label="重播图表动画"
          title="重播图表动画"
          onClick={() => {
            setVisibleCount(prefersReducedMotion() ? count : 1);
            setReplaySeed((s) => s + 1);
          }}
        >
          <RotateCcwIcon className="size-3" />
        </button>
      )}
      {showAxis ? (
        <div data-aui="chart-ticks">
          {ticks.map((tick, i) => (
            <div key={i}>{formatTick(tick)}</div>
          ))}
        </div>
      ) : null}
      {svg}
      {showAxis ? (
        <div data-aui="chart-xlabels">
          {(normalized[0]?.labels ?? []).map((label, i) => (
            <div key={i}>{label ?? ""}</div>
          ))}
        </div>
      ) : null}
      {showLegend ? (
        <div data-aui="chart-legend">
          {normalized.map((s, i) => (
            <span
              key={i}
              data-aui="chart-legend-item"
              data-aui-series={i % 5}
              data-aui-color={seriesColor(s, normalized.length, color)}
            >
              <span data-aui="chart-legend-swatch" />
              {s.label ?? `Series ${i + 1}`}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
