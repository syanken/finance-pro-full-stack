"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  IChartApi,
  IPaneApi,
  CandlestickData,
  HistogramData,
  Time,
  LogicalRangeChangeEventHandler,
} from "lightweight-charts";
import {
  DEFAULT_INDICATOR_CONFIG,
  type IndicatorType,
  type IndicatorConfig,
} from "../lib/indicators";
import {
  renderIndicators,
  updateIndicatorsLatest,
  type CandleInput,
} from "../lib/indicator-registry";

// ==================== 类型导出 ====================

export interface KlineData {
  type: string;
  symbol: string;
  name?: string;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  is_closed?: boolean;
  interval?: string; // WS 推送的 K线周期（如 "1s", "1m"）
}

export interface HistoryCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface AggregatedCandle {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface PriceInfo {
  price: number;
  change: number;
  percent: number;
  volume: number;
}

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

// ==================== 图表设置 ====================

export interface ChartSettings {
  upColor: string;
  downColor: string;
  borderUpColor: string;
  borderDownColor: string;
  wickUpColor: string;
  wickDownColor: string;
  gridVisible: boolean;
  gridColorVert: string;
  gridColorHorz: string;
  crosshairMode: number;
  tickMarkDensity: number;
  ticksVisible: boolean;
  scaleMarginTop: number;
  scaleMarginBottom: number;
  timeVisible: boolean;
  secondsVisible: boolean;
  volumeVisible: boolean;
}

export const DEFAULT_CHART_SETTINGS: ChartSettings = {
  upColor: "#26a69a",
  downColor: "#ef5350",
  borderUpColor: "#26a69a",
  borderDownColor: "#ef5350",
  wickUpColor: "#26a69a",
  wickDownColor: "#ef5350",
  gridVisible: true,
  gridColorVert: "#1e222d",
  gridColorHorz: "#1e222d",
  crosshairMode: 0,
  tickMarkDensity: 5,
  ticksVisible: true,
  scaleMarginTop: 0.1,
  scaleMarginBottom: 0.1,
  timeVisible: true,
  secondsVisible: false,
  volumeVisible: true,
};

// ==================== 常量 ====================

export const INTERVALS = [
  { value: "1m", label: "1分" },
  { value: "3m", label: "3分" },
  { value: "5m", label: "5分" },
  { value: "15m", label: "15分" },
  { value: "30m", label: "30分" },
  { value: "1h", label: "1时" },
  { value: "2h", label: "2时" },
  { value: "4h", label: "4时" },
  { value: "1d", label: "日线" },
  { value: "1w", label: "周线" },
] as const;

export type Interval = (typeof INTERVALS)[number]["value"];

// ==================== 辅助函数 ====================

function intervalToMs(interval: string): number {
  const map: Record<string, number> = {
    "1s": 1000,
    "1m": 60 * 1000,
    "3m": 3 * 60 * 1000,
    "5m": 5 * 60 * 1000,
    "15m": 15 * 60 * 1000,
    "30m": 30 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "2h": 2 * 60 * 60 * 1000,
    "4h": 4 * 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "8h": 8 * 60 * 60 * 1000,
    "12h": 12 * 60 * 60 * 1000,
    "1d": 24 * 60 * 60 * 1000,
    "3d": 3 * 24 * 60 * 60 * 1000,
    "1w": 7 * 24 * 60 * 60 * 1000,
    "1M": 30 * 24 * 60 * 60 * 1000,
  };
  return map[interval] || 60 * 1000;
}

function toCandleTimestamp(msTime: number, interval: string): Time {
  const ms = intervalToMs(interval);
  const truncated = Math.floor(msTime / ms) * ms;
  return Math.floor(truncated / 1000) as Time;
}

function getBaseUrl(): string {
  if (process.env.NODE_ENV === "production") return window.location.origin;
  return process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
}

// ==================== 组件 Props ====================

export interface KlineChartProps {
  symbol: string;
  interval?: Interval;
  market?: string;
  settings?: ChartSettings;
  showSettings?: boolean;
  onSettingsChange?: (settings: ChartSettings) => void;
  onPriceUpdate?: (info: PriceInfo) => void;
  onConnectionChange?: (status: ConnectionStatus) => void;
  indicators?: IndicatorType[];
  indicatorConfig?: IndicatorConfig;
  className?: string;
}

// ==================== 主组件 ====================

export default function KlineChart({
  symbol,
  interval = "1m",
  market = "spot",
  settings = DEFAULT_CHART_SETTINGS,
  showSettings = false,
  onSettingsChange,
  onPriceUpdate,
  onConnectionChange,
  indicators = ["MA"],
  indicatorConfig = DEFAULT_INDICATOR_CONFIG,
  className = "",
}: KlineChartProps) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const candleSeriesRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const volumeSeriesRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const mountedRef = useRef(true);
  const currentCandleRef = useRef<AggregatedCandle | null>(null);
  const intervalRef = useRef<Interval>(interval);
  const activeSymbolRef = useRef<string>(symbol);
  const marketRef = useRef<string>(market);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // 滚动加载状态
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // 指标相关 refs
  const allCandlesRef = useRef<{ time: Time; open: number; high: number; low: number; close: number; volume: number }[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const indicatorSeriesRef = useRef<Map<string, any>>(new Map());
  const indicatorPaneRef = useRef<IPaneApi<Time>[]>([]);
  const lastIndicatorUpdateRef = useRef(0);

  // Keep intervalRef in sync
  useEffect(() => {
    intervalRef.current = interval;
  }, [interval]);

  // Keep activeSymbolRef in sync
  useEffect(() => {
    activeSymbolRef.current = symbol;
  }, [symbol]);

  // 应用图表设置到图表实例
  const applySettings = useCallback((s: ChartSettings) => {
    if (!chartRef.current || !candleSeriesRef.current || !volumeSeriesRef.current) return;

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;

    candleSeries.applyOptions({
      upColor: s.upColor,
      downColor: s.downColor,
      borderUpColor: s.borderUpColor,
      borderDownColor: s.borderDownColor,
      wickUpColor: s.wickUpColor,
      wickDownColor: s.wickDownColor,
    });

    chart.applyOptions({
      grid: {
        vertLines: { color: s.gridVisible ? s.gridColorVert : "transparent" },
        horzLines: { color: s.gridVisible ? s.gridColorHorz : "transparent" },
      },
      crosshair: { mode: s.crosshairMode },
      timeScale: {
        timeVisible: s.timeVisible,
        secondsVisible: s.secondsVisible,
        visible: true,
        borderColor: "#2a2e39",
      },
    });

    candleSeries.priceScale().applyOptions({
      ticksVisible: s.ticksVisible,
      tickMarkDensity: s.tickMarkDensity,
      scaleMargins: { top: s.scaleMarginTop, bottom: s.scaleMarginBottom },
    });
    volumeSeries.priceScale().applyOptions({
      ticksVisible: s.ticksVisible,
      tickMarkDensity: s.tickMarkDensity,
      scaleMargins: { top: s.scaleMarginTop / 2, bottom: s.scaleMarginBottom / 2 },
    });
  }, []);

  // ==================== 指标计算与渲染 ====================

  const getAllCandles = useCallback((): { time: Time; open: number; high: number; low: number; close: number; volume: number }[] => {
    const historical = allCandlesRef.current;
    const current = currentCandleRef.current;
    let all: { time: Time; open: number; high: number; low: number; close: number; volume: number }[];
    if (current) {
      all = [...historical, { time: current.time, open: current.open, high: current.high, low: current.low, close: current.close, volume: current.volume }];
    } else {
      all = [...historical];
    }
    // 去重：同一时间戳只保留最后一条，确保 time 严格递增
    const seen = new Set<number>();
    for (let i = all.length - 1; i >= 0; i--) {
      const t = Number(all[i].time);
      if (seen.has(t)) {
        all.splice(i, 1);
      } else {
        seen.add(t);
      }
    }
    return all;
  }, []);

  // 完整重建指标系列 (历史加载/指标切换时调用)
  const updateIndicators = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const candles: CandleInput[] = getAllCandles();
    renderIndicators(
      chart,
      candles,
      indicators,
      indicatorConfig,
      indicatorSeriesRef.current,
      indicatorPaneRef.current
    );
  }, [indicators, indicatorConfig, getAllCandles]);

  // 轻量更新: WS 推送时仅更新最新数据点 (节流 1s)
  const updateIndicatorLatest = useCallback(() => {
    const candles: CandleInput[] = getAllCandles();
    updateIndicatorsLatest(
      candles,
      indicators,
      indicatorConfig,
      indicatorSeriesRef.current
    );
  }, [indicators, indicatorConfig, getAllCandles]);

  // 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const s = settings;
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
        vertLines: { color: s.gridVisible ? s.gridColorVert : "transparent" },
        horzLines: { color: s.gridVisible ? s.gridColorHorz : "transparent" },
      },
      width: chartContainerRef.current.clientWidth,
      height: chartContainerRef.current.clientHeight || 700,
      timeScale: {
        timeVisible: s.timeVisible,
        secondsVisible: s.secondsVisible,
        borderColor: "#2a2e39",
        visible: true,
      },
      crosshair: { mode: s.crosshairMode },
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

    // Pane 0: K线系列
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: s.upColor,
      downColor: s.downColor,
      borderUpColor: s.borderUpColor,
      borderDownColor: s.borderDownColor,
      wickUpColor: s.wickUpColor,
      wickDownColor: s.wickDownColor,
    }, 0);

    candleSeries.priceScale().applyOptions({
      ticksVisible: s.ticksVisible,
      tickMarkDensity: s.tickMarkDensity,
      scaleMargins: { top: s.scaleMarginTop, bottom: s.scaleMarginBottom },
    });
    candleSeriesRef.current = candleSeries;

    // Pane 1: 成交量
    chart.addPane();
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
    }, 1);

    volumeSeries.priceScale().applyOptions({
      ticksVisible: s.ticksVisible,
      tickMarkDensity: s.tickMarkDensity,
      scaleMargins: { top: s.scaleMarginTop / 2, bottom: s.scaleMarginBottom / 2 },
    });
    volumeSeriesRef.current = volumeSeries;

    candleSeries.setData([]);
    volumeSeries.setData([]);
    chart.timeScale().fitContent();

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
      chart.remove();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 获取历史K线
  const fetchHistoryKlines = async (sym: string, iv: Interval, endMs?: number): Promise<HistoryCandle[] | null> => {
    const basePath = marketRef.current === "futures" ? "/futures/klines/history" : "/klines/history";
    let url = `${getBaseUrl()}${basePath}/${sym}?interval=${iv}&limit=500`;
    if (endMs !== undefined) {
      url += `&end=${endMs}`;
    }
    try {
      const response = await fetch(url);
      const result = await response.json();
      if (result.success && result.data) {
        return result.data as HistoryCandle[];
      }
      return null;
    } catch (error) {
      console.error("请求失败:", error);
      return null;
    }
  };

  // K线聚合与更新
  // Binance WS 推送规则：
  //   - kline_1s（现货）：每秒推送1秒K线快照，volume 是该1秒的成交量（增量）
  //   - kline_1m（合约）：每2秒推送1分钟K线快照，volume 是从该分钟起始到当前的累计成交量
  // 聚合策略：
  //   - 推送周期 == 显示周期 → 直接替换（Binance 快照已包含正确数据）
  //   - 推送周期 < 显示周期 → 聚合：open 取首根、close 取最新、high 取 max、low 取 min、volume 累加
  const aggregateAndUpdate = (data: KlineData) => {
    if (!candleSeriesRef.current || !chartRef.current || !volumeSeriesRef.current) return;

    const candleTime = toCandleTimestamp(data.time, intervalRef.current);
    // 判断推送周期是否小于显示周期（需要聚合）
    const wsIntervalMs = intervalToMs(data.interval || (marketRef.current === "futures" ? "1m" : "1s"));
    const displayIntervalMs = intervalToMs(intervalRef.current);
    const needsAggregation = wsIntervalMs < displayIntervalMs;

    if (!currentCandleRef.current || Number(currentCandleRef.current.time) !== Number(candleTime)) {
      // 时间不同 → 新K线柱
      if (currentCandleRef.current) {
        // 先把旧柱推入历史数据
        allCandlesRef.current.push({
          time: currentCandleRef.current.time,
          open: currentCandleRef.current.open,
          high: currentCandleRef.current.high,
          low: currentCandleRef.current.low,
          close: currentCandleRef.current.close,
          volume: currentCandleRef.current.volume,
        });
      }
      currentCandleRef.current = {
        time: candleTime,
        open: data.open,
        high: data.high,
        low: data.low,
        close: data.close,
        volume: data.volume,
      };
    } else if (needsAggregation) {
      // 时间相同 + 推送周期 < 显示周期 → 聚合相加
      const candle = currentCandleRef.current;
      // open 保留第一根的值（不更新）
      candle.high = Math.max(candle.high, data.high);
      candle.low = Math.min(candle.low, data.low);
      candle.close = data.close;
      candle.volume += data.volume; // 小周期增量 volume 累加
    } else {
      // 时间相同 + 推送周期 == 显示周期 → 直接替换（Binance 快照数据）
      const candle = currentCandleRef.current;
      candle.high = data.high;
      candle.low = data.low;
      candle.close = data.close;
      candle.volume = data.volume;
    }

    candleSeriesRef.current.update(currentCandleRef.current);
    volumeSeriesRef.current.update({
      time: currentCandleRef.current.time,
      value: currentCandleRef.current.volume,
      color: currentCandleRef.current.close >= currentCandleRef.current.open
        ? "rgba(38, 166, 154, 0.95)"
        : "rgba(239, 80, 80, 0.95)",
    });

    // 回调价格更新
    if (onPriceUpdate) {
      const candle = currentCandleRef.current;
      const priceChange = candle.close - candle.open;
      const priceChangePercent = (priceChange / candle.open) * 100;
      onPriceUpdate({
        price: candle.close,
        change: priceChange,
        percent: priceChangePercent,
        volume: candle.volume,
      });
    }

    // 节流更新指标 (至少间隔 1s)
    const now = Date.now();
    if (now - lastIndicatorUpdateRef.current > 1000) {
      lastIndicatorUpdateRef.current = now;
      updateIndicatorLatest();
    }
  };

  // 连接 WebSocket
  const connectWebSocket = (sym: string) => {
    onConnectionChange?.("connecting");

    // 关闭旧连接
    if (wsRef.current) {
      const oldWs = wsRef.current;
      wsRef.current = null; // 立即清除引用，防止旧 WS 回调干扰
      if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
        oldWs.close();
      }
    }

    const devWsHost = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/^http/, "ws");
    const wsPath = marketRef.current === "futures" ? `/ws/futures/kline/${sym}` : `/ws/kline/${sym}`;
    const wsUrl = process.env.NODE_ENV === "production"
      ? `${window.location.origin.replace(/^http/, "ws")}${wsPath}`
      : `${devWsHost}${wsPath}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      onConnectionChange?.("connected");
    };

    ws.onmessage = (event) => {
      // 如果已经不是当前 WS，忽略
      if (wsRef.current !== ws) return;
      try {
        const data: KlineData = JSON.parse(event.data);
        if (data.type === "switched") return;
        if (data.type !== "kline") return;
        // 只处理当前品种的数据
        if (data.symbol !== activeSymbolRef.current) return;
        aggregateAndUpdate(data);
      } catch (error) {
        console.error("解析错误:", error);
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      onConnectionChange?.("disconnected");
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      onConnectionChange?.("disconnected");
      setTimeout(() => {
        // 只在组件仍然挂载且仍然是当前 WS 时才重连
        if (!mountedRef.current) return;
        if (wsRef.current === ws) {
          connectWebSocket(activeSymbolRef.current);
        }
      }, 3000);
    };
  };

  // 加载历史数据并连接 WebSocket
  const loadHistoryAndConnect = async (sym: string) => {
    currentCandleRef.current = null;
    onConnectionChange?.("disconnected");
    onPriceUpdate?.({ price: 0, change: 0, percent: 0, volume: 0 });

    if (!candleSeriesRef.current || !volumeSeriesRef.current) return;
    candleSeriesRef.current.setData([]);
    volumeSeriesRef.current.setData([]);

    // 清除指标系列
    if (chartRef.current) {
      for (const [, series] of indicatorSeriesRef.current) {
        try { chartRef.current.removeSeries(series); } catch { /* ignore */ }
      }
      // 显式移除所有指标 pane (index > 1)
      const allPanes = chartRef.current.panes();
      for (let i = allPanes.length - 1; i > 1; i--) {
        try { chartRef.current.removePane(allPanes[i].paneIndex()); } catch { /* ignore */ }
      }
    }
    indicatorSeriesRef.current.clear();
    indicatorPaneRef.current = [];
    allCandlesRef.current = [];

    setLoadingHistory(true);
    try {
      const historyData = await fetchHistoryKlines(sym, intervalRef.current);
      if (historyData && historyData.length > 0) {
        const candles: CandlestickData<Time>[] = historyData.map((item) => ({
          time: Math.floor(item.time / 1000) as Time,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
        }));
        const volumes: HistogramData<Time>[] = historyData.map((item) => ({
          time: Math.floor(item.time / 1000) as Time,
          value: item.volume,
          color: item.close >= item.open
            ? "rgba(38, 166, 154, 0.7)"
            : "rgba(239, 80, 80, 0.7)",
        }));
        candleSeriesRef.current.setData(candles);
        volumeSeriesRef.current.setData(volumes);

        // 填充 allCandlesRef
        allCandlesRef.current = historyData.map((item) => ({
          time: Math.floor(item.time / 1000) as Time,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
          volume: item.volume,
        }));

        // 用历史最后一根K线初始化 currentCandleRef
        // 这样 WS 数据进来时可以正确判断是聚合还是新建
        const lastHistory = historyData[historyData.length - 1];
        const lastCandleTime = toCandleTimestamp(lastHistory.time, intervalRef.current);
        currentCandleRef.current = {
          time: lastCandleTime,
          open: lastHistory.open,
          high: lastHistory.high,
          low: lastHistory.low,
          close: lastHistory.close,
          volume: lastHistory.volume,
        };

        const lastCandle = candles[candles.length - 1];
        const lastVolume = volumes[volumes.length - 1].value;
        const priceChange = lastCandle.close - lastCandle.open;
        const priceChangePercent = (priceChange / lastCandle.open) * 100;
        onPriceUpdate?.({
          price: lastCandle.close,
          change: priceChange,
          percent: priceChangePercent,
          volume: lastVolume,
        });

        // 更新指标
        updateIndicators();
      }
    } catch (error) {
      console.error("获取历史K线失败:", error);
    }
    setLoadingHistory(false);

    connectWebSocket(sym);
  };

  // 加载更早的历史数据（滚动到边界时触发）
  const loadMoreHistoricalData = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;
    if (allCandlesRef.current.length === 0) return;

    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const earliest = allCandlesRef.current[0];
      // earliest.time 是秒级 Unix 时间戳, 转为毫秒给后端
      const earliestMs = (typeof earliest.time === "number" ? earliest.time : Number(earliest.time)) * 1000;

      const historyData = await fetchHistoryKlines(
        activeSymbolRef.current,
        intervalRef.current,
        earliestMs
      );

      if (!historyData || historyData.length === 0) {
        hasMoreRef.current = false;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        return;
      }

      const existingTimes = new Set(allCandlesRef.current.map((c) => Number(c.time)));

      const newCandles: CandlestickData<Time>[] = [];
      const newVolumes: HistogramData<Time>[] = [];
      const newAllCandles: { time: Time; open: number; high: number; low: number; close: number; volume: number }[] = [];

      for (const item of historyData) {
        const t = Math.floor(item.time / 1000) as Time;
        // 去重
        if (existingTimes.has(Number(t))) continue;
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
          color: item.close >= item.open
            ? "rgba(38, 166, 154, 0.7)"
            : "rgba(239, 80, 80, 0.7)",
        });
        newAllCandles.push({
          time: t,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
          volume: item.volume,
        });
      }

      if (newCandles.length === 0) {
        hasMoreRef.current = false;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        return;
      }

      const visibleRange = chartRef.current?.timeScale().getVisibleLogicalRange();

      // 合并: 新数据在前, 旧数据在后
      const mergedCandles = [...newCandles, ...(candleSeriesRef.current?.data() as CandlestickData<Time>[] || [])]
        .sort((a, b) => (a.time as number) - (b.time as number));
      const mergedVolumes = [...newVolumes, ...(volumeSeriesRef.current?.data() as HistogramData<Time>[] || [])]
        .sort((a, b) => (a.time as number) - (b.time as number));
      const mergedAllCandles = [...newAllCandles, ...allCandlesRef.current]
        .sort((a, b) => (a.time as number) - (b.time as number));

      allCandlesRef.current = mergedAllCandles;
      candleSeriesRef.current?.setData(mergedCandles);
      volumeSeriesRef.current?.setData(mergedVolumes);

      // 重新计算指标
      updateIndicators();

      // 保持用户当前视图位置
      if (visibleRange && chartRef.current) {
        chartRef.current.timeScale().setVisibleLogicalRange({
          from: visibleRange.from + newCandles.length,
          to: visibleRange.to + newCandles.length,
        });
      }

      if (historyData.length < 500) {
        hasMoreRef.current = false;
      }
    } catch {
      // 静默
    }

    loadingMoreRef.current = false;
    setLoadingMore(false);
  }, [updateIndicators]);

  // 切换币种、周期或市场
  useEffect(() => {
    mountedRef.current = true;
    marketRef.current = market;
    hasMoreRef.current = true;
    loadingMoreRef.current = false;
    loadHistoryAndConnect(symbol);
    return () => {
      mountedRef.current = false;
      // 先清引用，阻止 onclose 重连；再关闭连接
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [symbol, interval, market]); // eslint-disable-line react-hooks/exhaustive-deps

  // 滚动加载：订阅可见范围变化，滑动到左边界时加载更多历史数据
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const handler: LogicalRangeChangeEventHandler = (logicalRange) => {
      if (!logicalRange) return;
      // 用户滚动到接近最左侧（from < 5）时触发加载
      if (logicalRange.from < 5 && !loadingMoreRef.current && hasMoreRef.current) {
        loadMoreHistoricalData();
      }
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(handler);
    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handler);
    };
  }, [symbol, interval, market, loadMoreHistoricalData]);

  // 设置变更时应用
  useEffect(() => {
    applySettings(settings);
  }, [settings, applySettings]);

  // 指标变更时重新计算
  useEffect(() => {
    updateIndicators();
  }, [indicators, indicatorConfig, updateIndicators]);

  return (
    <div className={`relative ${className}`}>
      <div ref={chartContainerRef} className="w-full h-full" />
      {loadingHistory && (
        <div className="absolute top-2 left-2 flex items-center gap-1.5 text-yellow-400 text-xs animate-pulse bg-black/30 px-2 py-1 rounded">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          加载中...
        </div>
      )}
      {loadingMore && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 flex items-center gap-1.5 text-yellow-400 text-xs animate-pulse bg-black/30 px-2 py-1 rounded z-10">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          加载更多历史数据...
        </div>
      )}
    </div>
  );
}

// ==================== 设置面板辅助组件 ====================

export function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-gray-400 w-14 shrink-0">{label}</span>
      <div className="flex items-center gap-2 flex-1">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-8 h-7 rounded cursor-pointer bg-transparent border border-gray-600"
        />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 px-2 py-1 text-xs text-gray-300 bg-[#131722] border border-gray-700 rounded focus:border-[#26a69a] focus:outline-none font-mono"
        />
      </div>
    </div>
  );
}

export function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs text-gray-400">{label}</span>
      <button
        onClick={() => onChange(!checked)}
        className={`relative w-10 h-5 rounded-full transition-colors ${checked ? "bg-[#26a69a]" : "bg-gray-600"}`}
      >
        <span
          className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${checked ? "left-5" : "left-0.5"}`}
        />
      </button>
    </div>
  );
}

export function SliderRow({ label, value, min, max, step, onChange }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-400">{label}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-[#26a69a]"
      />
    </div>
  );
}

export function SelectRow({ label, value, options, onChange }: {
  label: string; value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-gray-400">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="flex-1 px-2 py-1 text-xs text-gray-300 bg-[#131722] border border-gray-700 rounded focus:border-[#26a69a] focus:outline-none cursor-pointer"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
    </div>
  );
}

// ==================== 设置面板组件 ====================

export interface ChartSettingsPanelProps {
  settings: ChartSettings;
  onUpdate: <K extends keyof ChartSettings>(key: K, value: ChartSettings[K]) => void;
  onReset: () => void;
  onClose: () => void;
}

export function ChartSettingsPanel({ settings, onUpdate, onReset, onClose }: ChartSettingsPanelProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" />
      <div
        className="relative w-full max-w-4xl max-h-[85vh] overflow-y-auto
                   bg-[#1a1e29]/[0.97] backdrop-blur-md rounded-xl border border-gray-600 shadow-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-700/50">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <svg className="w-5 h-5 text-[#26a69a]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            图表设置
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={onReset}
              className="px-3 py-1 text-xs text-gray-400 hover:text-[#26a69a] border border-gray-600 rounded-md hover:border-[#26a69a] transition-colors"
            >
              重置默认
            </button>
            <button
              onClick={onClose}
              className="w-7 h-7 flex items-center justify-center rounded-md text-gray-400 hover:text-white hover:bg-red-500/20 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-5">
          {/* K线颜色 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-[#26a69a] rounded" />
              K线颜色
            </h4>
            <ColorRow label="上涨" value={settings.upColor} onChange={(v) => onUpdate("upColor", v)} />
            <ColorRow label="下跌" value={settings.downColor} onChange={(v) => onUpdate("downColor", v)} />
            <ColorRow label="涨边框" value={settings.borderUpColor} onChange={(v) => onUpdate("borderUpColor", v)} />
            <ColorRow label="跌边框" value={settings.borderDownColor} onChange={(v) => onUpdate("borderDownColor", v)} />
            <ColorRow label="涨影线" value={settings.wickUpColor} onChange={(v) => onUpdate("wickUpColor", v)} />
            <ColorRow label="跌影线" value={settings.wickDownColor} onChange={(v) => onUpdate("wickDownColor", v)} />
          </div>

          {/* 网格设置 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-blue-500 rounded" />
              网格线
            </h4>
            <ToggleRow label="显示网格" checked={settings.gridVisible} onChange={(v) => onUpdate("gridVisible", v)} />
            {settings.gridVisible && (
              <>
                <ColorRow label="竖线" value={settings.gridColorVert} onChange={(v) => onUpdate("gridColorVert", v)} />
                <ColorRow label="横线" value={settings.gridColorHorz} onChange={(v) => onUpdate("gridColorHorz", v)} />
              </>
            )}
          </div>

          {/* 十字光标 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-yellow-500 rounded" />
              十字光标
            </h4>
            <SelectRow
              label="模式"
              value={String(settings.crosshairMode)}
              options={[
                { value: "0", label: "Normal (自由移动)" },
                { value: "1", label: "Magnet (吸附价格)" },
                { value: "2", label: "Hidden (隐藏)" },
                { value: "3", label: "Magnet OHLC" },
              ]}
              onChange={(v) => onUpdate("crosshairMode", Number(v))}
            />
          </div>

          {/* Y轴设置 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-purple-500 rounded" />
              价格轴 (Y轴)
            </h4>
            <ToggleRow label="刻度短线" checked={settings.ticksVisible} onChange={(v) => onUpdate("ticksVisible", v)} />
            <SliderRow
              label={`刻度密度 (${settings.tickMarkDensity})`}
              value={settings.tickMarkDensity}
              min={2} max={10} step={0.5}
              onChange={(v) => onUpdate("tickMarkDensity", v)}
            />
            <SliderRow
              label={`上留白 (${Math.round(settings.scaleMarginTop * 100)}%)`}
              value={settings.scaleMarginTop}
              min={0} max={0.4} step={0.05}
              onChange={(v) => onUpdate("scaleMarginTop", v)}
            />
            <SliderRow
              label={`下留白 (${Math.round(settings.scaleMarginBottom * 100)}%)`}
              value={settings.scaleMarginBottom}
              min={0} max={0.4} step={0.05}
              onChange={(v) => onUpdate("scaleMarginBottom", v)}
            />
          </div>

          {/* 时间轴设置 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-cyan-500 rounded" />
              时间轴 (X轴)
            </h4>
            <ToggleRow label="显示时间" checked={settings.timeVisible} onChange={(v) => onUpdate("timeVisible", v)} />
            <ToggleRow label="显示秒" checked={settings.secondsVisible} onChange={(v) => onUpdate("secondsVisible", v)} />
          </div>

          {/* 成交量 */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-gray-300 flex items-center gap-2">
              <span className="w-1.5 h-4 bg-orange-500 rounded" />
              其他
            </h4>
            <ToggleRow label="显示成交量窗格" checked={settings.volumeVisible} onChange={(v) => onUpdate("volumeVisible", v)} />
          </div>
        </div>
      </div>
    </div>
  );
}