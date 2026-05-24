"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  IChartApi,
  CandlestickData,
  HistogramData,
  LineData,
  Time,
} from "lightweight-charts";

// ==================== 类型定义 ====================

interface IntradayPoint {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  timestamp: number;
}

export interface IntradayChartProps {
  code: string;
  date?: string;
  className?: string;
}

function getBaseUrl(): string {
  if (process.env.NODE_ENV === "production") return window.location.origin;
  return process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
}

// ==================== 主组件 ====================

export default function IntradayChart({ code, date, className = "" }: IntradayChartProps) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const candleSeriesRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const volumeSeriesRef = useRef<any>(null);
  const [loading, setLoading] = useState(false);
  const [noData, setNoData] = useState(false);
  const prevCloseRef = useRef<number>(0);

  // 加载分时数据
  const loadIntradayData = useCallback(async () => {
    if (!chartContainerRef.current) return;

    setLoading(true);
    setNoData(false);

    try {
      const res = await fetch(`${getBaseUrl()}/astock/intraday?code=${code}${date ? `&date=${date}` : ""}`);
      const result = await res.json();

      if (!result.success || !result.data || result.data.length === 0) {
        setNoData(true);
        if (candleSeriesRef.current) candleSeriesRef.current.setData([]);
        if (volumeSeriesRef.current) volumeSeriesRef.current.setData([]);
        setLoading(false);
        return;
      }

      const data: IntradayPoint[] = result.data;
      const prevClose: number = result.prevClose || data[0]?.open || 0;
      prevCloseRef.current = prevClose;

      const candleData: CandlestickData<Time>[] = [];
      const volumeData: HistogramData<Time>[] = [];
      const baseLineData: LineData<Time>[] = [];
      const firstOpen = data[0]?.open ?? 0;

      let highPrice = -Infinity;
      let lowPrice = Infinity;

      for (const item of data) {
        const t = item.timestamp as Time;
        candleData.push({
          time: t,
          open: item.open,
          high: item.high,
          low: item.low,
          close: item.close,
        });
        volumeData.push({
          time: t,
          value: item.volume,
          color: item.close >= firstOpen
            ? "rgba(239, 83, 80, 0.5)"
            : "rgba(38, 166, 154, 0.5)",
        });
        if (item.high > highPrice) highPrice = item.high;
        if (item.low < lowPrice) lowPrice = item.low;
      }

      // 昨收基准线
      if (prevClose > 0 && candleData.length > 0) {
        baseLineData.push({ time: candleData[0].time, value: prevClose });
        baseLineData.push({ time: candleData[candleData.length - 1].time, value: prevClose });
      }

      if (candleSeriesRef.current) candleSeriesRef.current.setData(candleData);
      if (volumeSeriesRef.current) volumeSeriesRef.current.setData(volumeData);

      // 基准线
      const chartApi = chartRef.current as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (chartApi._baseLineSeries) {
        chartApi._baseLineSeries.setData(baseLineData);
      }

      // ===== 锁定时间轴（禁止拖动） =====
      if (chartRef.current) {
        const ts = chartRef.current.timeScale();
        ts.fitContent();
        const lockedRange = ts.getVisibleRange();
        if (lockedRange) {
          ts.setVisibleRange(lockedRange);
        }
        // 通过订阅强制锁定，任何试图改变可见范围的操作都会被重置
        ts.subscribeVisibleLogicalRangeChange(() => {
          if (lockedRange) {
            ts.setVisibleRange(lockedRange);
          }
        });
      }

      // ===== 锁定价格范围，使昨收线居中 =====
      if (prevClose > 0 && candleSeriesRef.current) {
        const range = Math.max(Math.abs(highPrice - prevClose), Math.abs(lowPrice - prevClose));
        if (range > 0) {
          const ps = candleSeriesRef.current.priceScale();
          const padding = range * 0.1;
          const from = prevClose - range - padding;
          const to = prevClose + range + padding;
          ps.setAutoScale(false);
          ps.setVisibleRange({ from, to });
        }
      }

    } catch {
      setNoData(true);
    }
    setLoading(false);
  }, [code, date]);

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
        timeVisible: true,
        secondsVisible: false,
        borderColor: "#2a2e39",
        visible: true,
        rightOffset: 0,
        barSpacing: 6,
        minBarSpacing: 2,
        // 禁止时间轴拖动
        fixLeftEdge: true,
        fixRightEdge: true,
        lockVisibleTimeRangeOnResize: true,
      },
      crosshair: { mode: 0 },
      rightPriceScale: {
        borderColor: "#2a2e39",
        autoScale: true,
      },
      localization: {
        locale: "zh-CN",
        timeFormatter: (time: number) => {
          const d = new Date(time * 1000);
          const h = String(d.getHours()).padStart(2, "0");
          const m = String(d.getMinutes()).padStart(2, "0");
          return `${h}:${m}`;
        },
      },
    });
    chartRef.current = chart;

    // Pane 0: K线
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#ef5350",
      downColor: "#26a69a",
      borderUpColor: "#ef5350",
      borderDownColor: "#26a69a",
      wickUpColor: "#ef5350",
      wickDownColor: "#26a69a",
    }, 0);

    candleSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.05, bottom: 0.05 },
    });
    candleSeriesRef.current = candleSeries;

    // Pane 0: 昨收基准线
    const baseLineSeries = chart.addSeries(LineSeries, {
      color: "#888888",
      lineWidth: 1,
      lineStyle: 2, // dashed
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      pointMarkersVisible: false,
    }, 0);

    baseLineSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.05, bottom: 0.05 },
    });

    // 保存到 chart 实例上方便后续访问
    (chart as any)._baseLineSeries = baseLineSeries; // eslint-disable-line @typescript-eslint/no-explicit-any

    // Pane 1: 成交量
    chart.addPane();
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
    }, 1);

    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.1, bottom: 0.1 },
    });
    volumeSeriesRef.current = volumeSeries;

    candleSeries.setData([]);
    volumeSeries.setData([]);
    baseLineSeries.setData([]);

    // ===== 禁止鼠标滚轮缩放时间轴 =====
    const container = chartContainerRef.current;
    container.addEventListener("wheel", (e: WheelEvent) => {
      e.preventDefault();
    }, { passive: false });

    // ===== 禁止价格轴拖动缩放 =====
    // lightweight-charts 的 handleScale 选项可控制价格轴缩放
    chart.applyOptions({
      handleScale: {
        axisPressedMouseMove: false,
        mouseWheel: false,
        pinch: false,
      },
      handleScroll: {
        mouseWheel: false,
        pressedMouseMove: false,
        horzTouchDrag: false,
        vertTouchDrag: false,
      },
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
      chart.remove();
    };
  }, []);

  // 加载数据
  useEffect(() => {
    loadIntradayData();
  }, [loadIntradayData]);

  return (
    <div className={`relative ${className}`}>
      <div ref={chartContainerRef} className="w-full h-full" />

      {loading && (
        <div className="absolute top-2 left-2 flex items-center gap-1.5 text-yellow-400 text-xs animate-pulse bg-black/30 px-2 py-1 rounded">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          加载分时数据...
        </div>
      )}
      {noData && !loading && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="text-gray-500 text-sm">暂无分时数据</div>
        </div>
      )}
    </div>
  );
}
