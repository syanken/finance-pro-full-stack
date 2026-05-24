"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  HistogramSeries,
  IChartApi,
  IPaneApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  CandlestickData,
  HistogramData,
  Time,
  LogicalRangeChangeEventHandler,
  MouseEventParams,
  SeriesMarker,
} from "lightweight-charts";
import {
  DEFAULT_INDICATOR_CONFIG,
  type IndicatorType,
  type IndicatorConfig
} from "../lib/indicators";
import {
  renderIndicators,
  type CandleInput,
} from "../lib/indicator-registry";
import { calcWUpRatioMA } from "../lib/indicators";

// ==================== 信号计算 ====================

interface StoredCandle {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface StoredVolume {
  time: Time;
  value: number;
  color: string;
}

/**
 * 计算买入信号标记
 * 信号条件：加权涨跌比MA快线上升
 */
function calculateSignalMarkers(
  candles: StoredCandle[],
  volumes: StoredVolume[],
  fastPeriod: number = 10,
  maPeriod: number = 10
): SeriesMarker<Time>[] {
  if (candles.length < fastPeriod + maPeriod) return [];

  const closes = candles.map((c) => c.close);
  const opens = candles.map((c) => c.open);
  const volValues = volumes.map((v) => v.value);
  const times = candles.map((c) => c.time);

  const fastLine = calcWUpRatioMA(closes, opens, volValues, fastPeriod, maPeriod);

  const markers: SeriesMarker<Time>[] = [];

  for (let i = 1; i < candles.length; i++) {
    const fCurr = fastLine[i];
    const fPrev = fastLine[i - 1];

    if (fCurr === null || fPrev === null) continue;

    // 信号条件：快线上升
    if (fCurr > fPrev) {
      markers.push({
        time: times[i],
        position: "belowBar",
        color: "#f1c40f",
        shape: "arrowUp",
        text: "S",
      });
    }
  }

  return markers;
}

// ==================== 类型定义 ====================

export interface AStockCandle {
  time: number;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
  date: string;
  turnover_rate?: number;
  turnover_amount?: number;
}

export interface AStockPriceInfo {
  price: number;
  change: number;
  percent: number;
  volume: number;
  name: string;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  outerVol?: number;
  innerVol?: number;
  turnoverRate?: number;
  turnoverAmount?: number;
  amplitude?: number;
  peRatio?: number;
  pbRatio?: number;
  circMarketCap?: number;
  totalMarketCap?: number;
}

export const ASTOCK_INTERVALS = [
  { value: "m1", label: "1分" },
  { value: "m5", label: "5分" },
  { value: "m15", label: "15分" },
  { value: "m30", label: "30分" },
  { value: "m60", label: "60分" },
  { value: "day", label: "日线" },
  { value: "week", label: "周线" },
  { value: "month", label: "月线" },
] as const;

export type AStockInterval = (typeof ASTOCK_INTERVALS)[number]["value"];

// 指标类型 — 从 indicators.ts 导入并重新导出以保持向后兼容
export type { IndicatorType, IndicatorConfig } from "../lib/indicators";
export { DEFAULT_INDICATOR_CONFIG } from "../lib/indicators";

// ==================== 辅助函数 ====================

function getBaseUrl(): string {
  if (process.env.NODE_ENV === "production") return window.location.origin;
  return process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
}

function formatTooltipVol(vol: number): string {
  if (vol >= 1e8) return `${(vol / 1e8).toFixed(2)}亿`;
  if (vol >= 1e4) return `${(vol / 1e4).toFixed(2)}万`;
  return vol.toFixed(0);
}

function formatTooltipAmt(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2)}亿`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(2)}亿`;
  return `${val.toFixed(2)}万`;
}

/**
 * 解析A股数据的时间戳
 * - 数据库数据源返回 YYYYMMDDHHMMSS 格式（如 20240517000000）
 * - 网络数据源返回毫秒时间戳（如 1715894400000）
 */
function parseAStockTime(item: AStockCandle): number {
  const t = item.time;
  // 如果是14位数字（YYYYMMDDHHMMSS格式），转换为秒级时间戳
  if (t > 10000000000000) {
    const dateStr = String(t).slice(0, 8);
    return Math.floor(new Date(`${dateStr.slice(0,4)}-${dateStr.slice(4,6)}-${dateStr.slice(6,8)}`).getTime() / 1000);
  }
  // 否则假设是毫秒时间戳
  return Math.floor(t / 1000);
}

// ==================== 组件 Props ====================

export interface CandleClickData {
  time: number;
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
}

export type AStockDataSource = "network" | "database" | "sector";

export interface OverlayStock {
  code: string;
  name: string;
  color: string;
}

export interface AStockChartProps {
  code: string;
  interval?: AStockInterval;
  adjust?: string;
  indicators?: IndicatorType[];
  indicatorConfig?: IndicatorConfig;
  onPriceUpdate?: (info: AStockPriceInfo) => void;
  onCandleClick?: (data: CandleClickData, point: { x: number; y: number }) => void;
  className?: string;
  dataSource?: AStockDataSource;
  overlayStocks?: OverlayStock[];
  markers?: SeriesMarker<Time>[];
}

// ==================== 主组件 ====================

export default function AStockChart({
  code,
  interval = "day",
  adjust = "qfq",
  indicators = ["MA"],
  indicatorConfig = DEFAULT_INDICATOR_CONFIG,
  onPriceUpdate,
  onCandleClick,
  className = "",
  dataSource = "network",
  overlayStocks = [],
  markers = [],
}: AStockChartProps) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 叠加K线系列引用: code -> series
  const overlaySeriesRef = useRef<Map<string, ISeriesApi<"Candlestick">>>(new Map());
  // 叠加K线数据缓存: code -> StoredCandle[]
  const overlayCandlesRef = useRef<Map<string, StoredCandle[]>>(new Map());

  // 滚动加载状态
  const allCandlesRef = useRef<StoredCandle[]>([]);
  const allVolumesRef = useRef<StoredVolume[]>([]);
  const allCandlesRawRef = useRef<AStockCandle[]>([]);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // 指标线系列引用
  const indicatorSeriesRef = useRef<Map<string, ISeriesApi<"Line" | "Histogram">>>(new Map());
  // 指标窗格引用
  const indicatorPaneRef = useRef<IPaneApi<Time>[]>([]);

  // 用于判断是否支持滚动加载
  const isDayType = ["day", "week", "month"].includes(interval);

  // ===== Tooltip 状态 =====
  const tooltipRef = useRef<HTMLDivElement>(null);

  // 用 ref 保存 onCandleClick 回调，避免 subscribeClick 闭包捕获旧值
  const onCandleClickRef = useRef(onCandleClick);
  onCandleClickRef.current = onCandleClick;

  // 用 ref 保存 updateIndicators，避免 useCallback 闭包捕获旧 indicators
  const updateIndicatorsRef = useRef<(candles: StoredCandle[]) => void>(() => {});
  const markersRef = useRef<SeriesMarker<Time>[]>([]);
  // 声明在前，稍后赋值

  const [tooltipData, setTooltipData] = useState<{
    time: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    change: number;
    changePct: number;
    turnoverRate?: number;
    turnoverAmount?: number;
  } | null>(null);

  // 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      layout: {
        background: { color: "#131722" },
        textColor: "#d1d4dc",
        panes: {
          enableResize: true,
          separatorColor: "#2a2e39",
          separatorHoverColor: "rgba(38, 166, 154, 0.2)",
        },
      },
      grid: {
        vertLines: { color: "#1e222d" },
        horzLines: { color: "#1e222d" },
      },
      width: chartContainerRef.current.clientWidth,
      height: chartContainerRef.current.clientHeight || 700,
      timeScale: {
        timeVisible: !isDayType,
        secondsVisible: false,
        borderColor: "#2a2e39",
        visible: true,
      },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: "#2a2e39" },
      localization: {
        locale: "zh-CN",
        dateFormat: "yyyy/MM/dd",
        timeFormatter: (time: number) => {
          const d = new Date(time * 1000);
          const M = String(d.getMonth() + 1).padStart(2, "0");
          const D = String(d.getDate()).padStart(2, "0");
          const h = String(d.getHours()).padStart(2, "0");
          const m = String(d.getMinutes()).padStart(2, "0");
          return `${M}/${D} ${h}:${m}`;
        },
      },
    });
    chartRef.current = chart;

    // Pane 0: K线
    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: "#ef5350",
        downColor: "#26a69a",
        borderUpColor: "#ef5350",
        borderDownColor: "#26a69a",
        wickUpColor: "#ef5350",
        wickDownColor: "#26a69a",
      },
      0
    );

    candleSeries.priceScale().applyOptions({
      ticksVisible: true,
      scaleMargins: { top: 0.1, bottom: 0.1 },
    });
    candleSeriesRef.current = candleSeries;
    markersPluginRef.current = createSeriesMarkers(candleSeries, []);

    // Pane 1: 成交量
    chart.addPane();
    const volumeSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: "volume" },
      },
      1
    );

    volumeSeries.priceScale().applyOptions({
      ticksVisible: true,
      scaleMargins: { top: 0.1, bottom: 0.1 },
    });
    volumeSeriesRef.current = volumeSeries;

    candleSeries.setData([]);
    volumeSeries.setData([]);
    chart.timeScale().fitContent();

    // ===== 十字光标Tooltip =====
    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (
        !param.time ||
        !param.point ||
        param.point.x < 0 ||
        param.point.y < 0
      ) {
        setTooltipData(null);
        return;
      }

      const candleData = param.seriesData.get(candleSeries) as CandlestickData<Time> | undefined;
      const volumeData = param.seriesData.get(volumeSeries) as HistogramData<Time> | undefined;

      if (!candleData) {
        setTooltipData(null);
        return;
      }

      // 在allCandlesRef中查找换手率等额外数据
      const t = candleData.time as number;
      const idx = allCandlesRef.current.findIndex((c) => c.time === t);
      const extra = idx >= 0 ? allCandlesRawRef.current[idx] : undefined;

      // 计算涨跌
      const prevCandle = idx > 0 ? allCandlesRef.current[idx - 1] : null;
      const prevClose = prevCandle ? prevCandle.close : candleData.open;
      const chg = candleData.close - prevClose;
      const chgPct = prevClose !== 0 ? (chg / prevClose) * 100 : 0;

      // 格式化时间
      const d = new Date(t * 1000);
      const timeStr = isDayType
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
        : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

      setTooltipData({
        time: timeStr,
        open: candleData.open,
        high: candleData.high,
        low: candleData.low,
        close: candleData.close,
        volume: volumeData?.value ?? 0,
        change: chg,
        changePct: chgPct,
        turnoverRate: extra?.turnover_rate,
        turnoverAmount: extra?.turnover_amount,
      });

      // 定位tooltip
      if (tooltipRef.current && chartContainerRef.current) {
        const containerRect = chartContainerRef.current.getBoundingClientRect();
        const x = param.point.x;
        const y = param.point.y;
        const tooltipEl = tooltipRef.current;
        const tooltipW = tooltipEl.offsetWidth;
        const tooltipH = tooltipEl.offsetHeight;

        // 默认在光标右上角，超出右边则放左边
        let left = x + 15;
        if (left + tooltipW > containerRect.width) {
          left = x - tooltipW - 15;
        }
        let top = y + 15;
        if (top + tooltipH > containerRect.height) {
          top = y - tooltipH - 15;
        }

        tooltipEl.style.left = `${Math.max(0, left)}px`;
        tooltipEl.style.top = `${Math.max(0, top)}px`;
      }
    });

    // ===== 点击K线弹出分时图 =====
    chart.subscribeClick((param: MouseEventParams) => {
      if (!param.time || !param.point) return;

      const candleData = param.seriesData.get(candleSeries) as CandlestickData<Time> | undefined;
      if (!candleData) return;

      const t = candleData.time as number;
      const idx = allCandlesRef.current.findIndex((c) => c.time === t);
      const extra = idx >= 0 ? allCandlesRawRef.current[idx] : undefined;
      const volData = param.seriesData.get(volumeSeries) as HistogramData<Time> | undefined;

      // 格式化日期
      const d = new Date(t * 1000);
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

      if (onCandleClickRef.current) {
        onCandleClickRef.current(
          {
            time: t,
            date: dateStr,
            open: candleData.open,
            close: candleData.close,
            high: candleData.high,
            low: candleData.low,
            volume: volData?.value ?? (extra?.volume ?? 0),
          },
          { x: param.point.x, y: param.point.y }
        );
      }
    });

    const handleResize = () => {
      if (chartContainerRef.current && chart) {
        chart.applyOptions({
          width: chartContainerRef.current.clientWidth,
          height: chartContainerRef.current.clientHeight || 700,
        });
      }
    };

    const resizeObserver = new ResizeObserver(handleResize);
    if (chartContainerRef.current) {
      resizeObserver.observe(chartContainerRef.current);
    }
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      resizeObserver.disconnect();
      indicatorSeriesRef.current.clear();
      indicatorPaneRef.current = [];
      overlaySeriesRef.current.clear();
      overlayCandlesRef.current.clear();
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 更新指标系列 — 清除旧的，创建新的，重新计算数据
  const updateIndicators = useCallback(
    (candles: StoredCandle[]) => {
      const chart = chartRef.current;
      if (!chart) return;

      // 将 StoredCandle[] 转为 CandleInput[]
      const candleInputs: CandleInput[] = candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: allVolumesRef.current.length === candles.length
          ? allVolumesRef.current[candles.indexOf(c)]?.value ?? 0
          : 0,
      }));

      renderIndicators(
        chart,
        candleInputs,
        indicators,
        indicatorConfig,
        indicatorSeriesRef.current,
        indicatorPaneRef.current
      );

      // 如果有 W_UP_RATIO_MA 指标，计算信号标记
      if (markersPluginRef.current) {
        if (indicators.includes("W_UP_RATIO_MA")) {
          const wUpConfig = indicatorConfig.W_UP_RATIO_MA;
          const signalMarkers = calculateSignalMarkers(
            candles,
            allVolumesRef.current,
            wUpConfig.period,
            wUpConfig.maPeriod
          );
          markersPluginRef.current.setMarkers(signalMarkers);
        } else {
          markersPluginRef.current.setMarkers([]);
        }
      }
    },
    [indicators, indicatorConfig]
  );
  updateIndicatorsRef.current = updateIndicators;

  // 滚动加载：订阅可见范围变化
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const handler: LogicalRangeChangeEventHandler = (logicalRange) => {
      if (!logicalRange || !isDayType) return;
      if (logicalRange.from < 5 && !loadingMoreRef.current && hasMoreRef.current) {
        loadMoreHistoricalData();
      }
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(handler);
    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, interval, adjust, isDayType]);

  // 加载更早的历史数据
  const loadMoreHistoricalData = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;
    if (allCandlesRef.current.length === 0) return;

    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const earliest = allCandlesRef.current[0];
      const earliestTime = typeof earliest.time === "number" ? earliest.time : Number(earliest.time);
      const earliestDate = new Date(earliestTime * 1000);
      let endStr = "";
      if (isDayType) {
        const y = earliestDate.getFullYear();
        const m = String(earliestDate.getMonth() + 1).padStart(2, "0");
        const d = String(earliestDate.getDate()).padStart(2, "0");
        endStr = `${y}-${m}-${d}`;
      }

      let url: string;
      if (dataSource === "sector") {
        url = `${getBaseUrl()}/astock/sector/kline?sector_code=${code}&type=${interval}&length=500&end=${encodeURIComponent(endStr)}`;
      } else if (dataSource === "database") {
        url = `${getBaseUrl()}/astock/kline/db?code=${code}&type=${interval}&length=500&end=${encodeURIComponent(endStr)}`;
      } else {
        url = `${getBaseUrl()}/astock/kline?code=${code}&type=${interval}&adjust=${adjust}&length=500&end=${encodeURIComponent(endStr)}`;
      }
      const response = await fetch(url);
      const result = await response.json();

      if (!result.success || !result.data || result.data.length === 0) {
        hasMoreRef.current = false;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        return;
      }

      const newCandles: StoredCandle[] = [];
      const newVolumes: StoredVolume[] = [];
      const existingTimes = new Set(allCandlesRef.current.map((c) => c.time));

      for (const item of result.data as AStockCandle[]) {
        const t = parseAStockTime(item) as Time;
        if (existingTimes.has(t)) continue;
        newCandles.push({
          time: t,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
        });
        newVolumes.push({
          time: t,
          value: item.volume,
          color:
            item.close >= item.open
              ? "rgba(239, 83, 80, 0.7)"
              : "rgba(38, 166, 154, 0.7)",
        });
      }

      if (newCandles.length === 0) {
        hasMoreRef.current = false;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        return;
      }

      const visibleRange = chartRef.current?.timeScale().getVisibleLogicalRange();

      const mergedCandles = [...newCandles, ...allCandlesRef.current].sort(
        (a, b) => (a.time as number) - (b.time as number)
      );
      const mergedVolumes = [...newVolumes, ...allVolumesRef.current].sort(
        (a, b) => (a.time as number) - (b.time as number)
      );

      allCandlesRef.current = mergedCandles;
      allVolumesRef.current = mergedVolumes;
      allCandlesRawRef.current = [...result.data as AStockCandle[], ...allCandlesRawRef.current]
        .filter((item, i, arr) => arr.findIndex(x => x.time === item.time) === i)
        .sort((a, b) => a.time - b.time);

      candleSeriesRef.current?.setData(mergedCandles as CandlestickData<Time>[]);
      volumeSeriesRef.current?.setData(mergedVolumes as HistogramData<Time>[]);

      // 重新应用标记
      if (markersRef.current.length > 0) {
        markersPluginRef.current?.setMarkers(markersRef.current);
      }

      // 重新计算指标
      updateIndicatorsRef.current(mergedCandles);

      if (visibleRange && chartRef.current) {
        chartRef.current.timeScale().setVisibleLogicalRange({
          from: visibleRange.from + newCandles.length,
          to: visibleRange.to + newCandles.length,
        });
      }

      if (result.data.length < 500) {
        hasMoreRef.current = false;
      }
    } catch {
      // 静默
    }

    loadingMoreRef.current = false;
    setLoadingMore(false);
  }, [code, interval, adjust, isDayType, dataSource]);

  // 首次加载数据
  const loadData = useCallback(
    async (stockCode: string, iv: AStockInterval, adj: string) => {
      if (!candleSeriesRef.current || !volumeSeriesRef.current) return;

      setLoading(true);
      setError(null);
      hasMoreRef.current = true;
      loadingMoreRef.current = false;
      allCandlesRef.current = [];
      allVolumesRef.current = [];
      allCandlesRawRef.current = [];
      candleSeriesRef.current.setData([]);
      volumeSeriesRef.current.setData([]);

      try {
        let baseUrl: string;
        if (dataSource === "sector") {
          baseUrl = `${getBaseUrl()}/astock/sector/kline?sector_code=${stockCode}&type=${iv}&length=500`;
        } else if (dataSource === "database") {
          baseUrl = `${getBaseUrl()}/astock/kline/db?code=${stockCode}&type=${iv}&length=500`;
        } else {
          baseUrl = `${getBaseUrl()}/astock/kline?code=${stockCode}&type=${iv}&adjust=${adj}&length=500`;
        }
        const response = await fetch(baseUrl);
        const result = await response.json();

        if (!result.success || !result.data || result.data.length === 0) {
          setError(result.error || "未获取到数据");
          setLoading(false);
          return;
        }

        const candles: StoredCandle[] = result.data.map((item: AStockCandle) => ({
          time: parseAStockTime(item) as Time,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
        }));

        const volumes: StoredVolume[] = result.data.map((item: AStockCandle) => ({
          time: parseAStockTime(item) as Time,
          value: item.volume,
          color:
            item.close >= item.open
              ? "rgba(239, 83, 80, 0.7)"
              : "rgba(38, 166, 154, 0.7)",
        }));

        allCandlesRef.current = candles;
        allVolumesRef.current = volumes;
        allCandlesRawRef.current = result.data as AStockCandle[];

        candleSeriesRef.current.setData(candles as CandlestickData<Time>[]);
        volumeSeriesRef.current.setData(volumes as HistogramData<Time>[]);
        chartRef.current?.timeScale().fitContent();

        // 应用标记
        if (markersRef.current.length > 0) {
          markersPluginRef.current?.setMarkers(markersRef.current);
        }

        // 更新指标
        updateIndicatorsRef.current(candles);

        // 更新价格信息 — 优先使用qt实时行情数据
        if (candles.length > 0 && onPriceUpdate) {
          const lastCandle = candles[candles.length - 1];
          const lastVolume = volumes[volumes.length - 1].value;
          const quote = result.quote as Record<string, unknown> | undefined;

          if (quote && Object.keys(quote).length > 0) {
            // 有qt实时行情数据，使用更准确的值
            const q = quote as Record<string, number | string>;
            onPriceUpdate({
              price: Number(q.price) || lastCandle.close,
              change: Number(q.change) || 0,
              percent: Number(q.change_pct) || 0,
              volume: Number(q.volume) || lastVolume,
              name: String(q.name || result.name || stockCode),
              prevClose: Number(q.prev_close) || undefined,
              open: Number(q.open) || undefined,
              high: Number(q.high) || undefined,
              low: Number(q.low) || undefined,
              outerVol: Number(q.outer_vol) || undefined,
              innerVol: Number(q.inner_vol) || undefined,
              turnoverRate: Number(q.turnover_rate) || undefined,
              turnoverAmount: Number(q.turnover_amount) || undefined,
              amplitude: Number(q.amplitude) || undefined,
              peRatio: Number(q.pe_ratio) || undefined,
              pbRatio: Number(q.pb_ratio) || undefined,
              circMarketCap: Number(q.circ_market_cap) || undefined,
              totalMarketCap: Number(q.total_market_cap) || undefined,
            });
          } else {
            // 无qt数据，回退到K线计算
            const prevClose = candles.length >= 2 ? candles[candles.length - 2].close : lastCandle.open;
            const priceChange = lastCandle.close - prevClose;
            const priceChangePercent = prevClose !== 0 ? (priceChange / prevClose) * 100 : 0;
            onPriceUpdate({
              price: lastCandle.close,
              change: priceChange,
              percent: priceChangePercent,
              volume: lastVolume,
              name: result.name || stockCode,
            });
          }
        }
      } catch (e) {
        setError(`请求失败: ${e}`);
      }

      setLoading(false);
    },
    [onPriceUpdate, dataSource]
  );

  // ===== 叠加品种K线加载 =====
  const loadOverlayStock = useCallback(
    async (stockCode: string, stockColor: string) => {
      const chart = chartRef.current;
      if (!chart) return;

      // 如果已经存在，先移除
      const existing = overlaySeriesRef.current.get(stockCode);
      if (existing) {
        chart.removeSeries(existing);
        overlaySeriesRef.current.delete(stockCode);
        overlayCandlesRef.current.delete(stockCode);
      }

      try {
        const baseUrl = dataSource === "database"
          ? `${getBaseUrl()}/astock/kline/db?code=${stockCode}&type=${interval}&length=500`
          : `${getBaseUrl()}/astock/kline?code=${stockCode}&type=${interval}&adjust=${adjust}&length=500`;
        const response = await fetch(baseUrl);
        const result = await response.json();

        if (!result.success || !result.data || result.data.length === 0) return;

        const candles: StoredCandle[] = result.data.map((item: AStockCandle) => ({
          time: Math.floor(item.time / 1000) as Time,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
        }));

        overlayCandlesRef.current.set(stockCode, candles);

        // 为每个叠加品种创建独立的priceScale
        const priceScaleId = `overlay_${stockCode}`;

        // 使用半透明颜色区分叠加K线
        const upHex = stockColor;
        const downHex = stockColor + "80"; // 加透明度

        const series = chart.addSeries(CandlestickSeries, {
          upColor: upHex,
          downColor: downHex,
          borderUpColor: upHex,
          borderDownColor: downHex,
          wickUpColor: upHex,
          wickDownColor: downHex,
          priceLineVisible: false,
          lastValueVisible: true,
          title: result.name || stockCode,
          priceScaleId,
        }, 0);

        // 配置独立的Y轴（右侧），显示在右边，缩小一些避免遮挡主Y轴
        series.priceScale().applyOptions({
          visible: true,
          autoScale: true,
          mode: 1, // 0=Normal, 1=Percentage, 2=IndexedTo100
          ticksVisible: true,
          scaleMargins: { top: 0.1, bottom: 0.2 },
          borderColor: "transparent",
          entireTextOnly: true,
        });

        series.setData(candles as CandlestickData<Time>[]);
        overlaySeriesRef.current.set(stockCode, series);
      } catch {
        // 静默
      }
    },
    [interval, adjust, dataSource]
  );

  // 移除叠加品种
  const removeOverlayStock = useCallback((stockCode: string) => {
    const chart = chartRef.current;
    if (!chart) return;
    const series = overlaySeriesRef.current.get(stockCode);
    if (series) {
      chart.removeSeries(series);
      overlaySeriesRef.current.delete(stockCode);
      overlayCandlesRef.current.delete(stockCode);
    }
  }, []);

  // 当 overlayStocks 变化时，加载/移除叠加品种
  useEffect(() => {
    const currentOverlayCodes = new Set(overlayStocks.map((s) => s.code));
    // 移除不再需要的叠加
    for (const code of overlaySeriesRef.current.keys()) {
      if (!currentOverlayCodes.has(code)) {
        removeOverlayStock(code);
      }
    }
    // 加载新的叠加
    for (const stock of overlayStocks) {
      if (!overlaySeriesRef.current.has(stock.code)) {
        loadOverlayStock(stock.code, stock.color);
      }
    }
  }, [overlayStocks, loadOverlayStock, removeOverlayStock]);

  // 切换股票代码或周期时重新加载
  useEffect(() => {
    loadData(code, interval, adjust);
  }, [code, interval, adjust, loadData]);

  // 标记变化时更新
  useEffect(() => {
    markersRef.current = markers;
    if (markersPluginRef.current) {
      // 如果有信号标记，合并外部标记；否则清空
      const hasSignalMarkers = indicators.includes("W_UP_RATIO_MA");
      if (markers.length > 0) {
        markersPluginRef.current.setMarkers(markers);
      } else if (!hasSignalMarkers) {
        markersPluginRef.current.setMarkers([]);
      }
      // 如果有信号标记，updateIndicators 会处理，不需要这里处理
    }
  }, [markers, code, indicators]);

  // 指标变化时重新计算
  useEffect(() => {
    if (allCandlesRef.current.length > 0) {
      updateIndicators(allCandlesRef.current);
    }
  }, [indicators, indicatorConfig, updateIndicators]);

  // 更新timeVisible设置
  useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.applyOptions({
      timeScale: {
        timeVisible: !isDayType,
        secondsVisible: false,
      },
    });
  }, [isDayType]);

  return (
    <div className={`relative ${className}`}>
      <div ref={chartContainerRef} className="w-full h-full" />
      {/* 十字光标Tooltip */}
      {tooltipData && (
        <div
          ref={tooltipRef}
          className="absolute z-50 pointer-events-none bg-[#1e222d]/95 border border-gray-700 rounded-lg px-3 py-2 shadow-xl backdrop-blur-sm min-w-[180px]"
        >
          <div className="text-[11px] text-gray-400 mb-1.5 font-medium">{tooltipData.time}</div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
            <div className="flex justify-between">
              <span className="text-gray-500">开盘</span>
              <span className={tooltipData.open >= tooltipData.close ? "text-green-400" : "text-red-400"}>
                {tooltipData.open.toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">收盘</span>
              <span className={tooltipData.close >= tooltipData.open ? "text-red-400" : "text-green-400"}>
                {tooltipData.close.toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">最高</span>
              <span className="text-red-400">{tooltipData.high.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">最低</span>
              <span className="text-green-400">{tooltipData.low.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">涨跌</span>
              <span className={tooltipData.change > 0 ? "text-red-400" : tooltipData.change < 0 ? "text-green-400" : "text-gray-300"}>
                {tooltipData.change > 0 ? "+" : ""}{tooltipData.change.toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">幅度</span>
              <span className={tooltipData.changePct > 0 ? "text-red-400" : tooltipData.changePct < 0 ? "text-green-400" : "text-gray-300"}>
                {tooltipData.changePct > 0 ? "+" : ""}{tooltipData.changePct.toFixed(2)}%
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">成交量</span>
              <span className="text-gray-300">{formatTooltipVol(tooltipData.volume)}</span>
            </div>
            {tooltipData.turnoverAmount !== undefined && (
              <div className="flex justify-between">
                <span className="text-gray-500">成交额</span>
                <span className="text-gray-300">{formatTooltipAmt(tooltipData.turnoverAmount)}</span>
              </div>
            )}
            {tooltipData.turnoverRate !== undefined && (
              <div className="flex justify-between">
                <span className="text-gray-500">换手率</span>
                <span className="text-yellow-400">{tooltipData.turnoverRate.toFixed(2)}%</span>
              </div>
            )}
          </div>
        </div>
      )}
      {loading && (
        <div className="absolute top-2 left-2 flex items-center gap-1.5 text-yellow-400 text-xs animate-pulse bg-black/30 px-2 py-1 rounded">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          加载中...
        </div>
      )}
      {error && (
        <div className="absolute top-2 left-2 text-red-400 text-xs bg-black/50 px-3 py-1.5 rounded">
          {error}
        </div>
      )}
      {loadingMore && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 flex items-center gap-1.5 text-yellow-400 text-xs animate-pulse bg-black/30 px-2 py-1 rounded">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          加载更多历史数据...
        </div>
      )}
    </div>
  );
}
