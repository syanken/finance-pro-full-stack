"use client";

import { useEffect, useRef, useState, useCallback } from "react";

// ==================== 类型 ====================

interface DepthLevel {
  price: string;
  qty: string;
}

interface DepthData {
  type: string;
  symbol: string;
  lastUpdateId: number;
  bids: DepthLevel[];
  asks: DepthLevel[];
}

interface OrderBookProps {
  symbol: string;
  onPriceClick?: (price: string) => void;
}

// ==================== 组件 ====================

export default function OrderBook({ symbol, onPriceClick }: OrderBookProps) {
  const [bids, setBids] = useState<DepthLevel[]>([]);
  const [asks, setAsks] = useState<DepthLevel[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const mountedRef = useRef(true);
  const [connected, setConnected] = useState(false);

  const connectWs = useCallback((sym: string) => {
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) wsRef.current.close();
      wsRef.current = null;
    }

    const devWsHost = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/^http/, "ws");
    const wsUrl = process.env.NODE_ENV === "production"
      ? `${window.location.origin.replace(/^http/, "ws")}/ws/depth/${sym}`
      : `${devWsHost}/ws/depth/${sym}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => setConnected(true);

    ws.onmessage = (event) => {
      try {
        const data: DepthData = JSON.parse(event.data);
        if (data.type === "switched") return;
        if (data.type === "depth") {
          setBids(data.bids || []);
          setAsks(data.asks || []);
        }
      } catch {}
    };

    ws.onerror = () => setConnected(false);

    ws.onclose = () => {
      setConnected(false);
      setTimeout(() => {
        // 只在组件仍然挂载时才重连
        if (!mountedRef.current) return;
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connectWs(sym);
        }
      }, 3000);
    };
  }, []);

  // 切换交易对
  useEffect(() => {
    mountedRef.current = true;
    setBids([]);
    setAsks([]);
    connectWs(symbol);
    return () => {
      mountedRef.current = false;
      // 先清引用，阻止 onclose 重连；再关闭连接
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  // 计算最大挂单量（用于背景条宽度）
  const maxBidQty = Math.max(...bids.map((b) => parseFloat(b.qty)), 0.001);
  const maxAskQty = Math.max(...asks.map((a) => parseFloat(a.qty)), 0.001);

  // 计算中间价
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const spread = bestBid && bestAsk ? (parseFloat(bestAsk) - parseFloat(bestBid)).toPrecision(4) : null;
  const spreadPercent =
    bestBid && bestAsk ? ((parseFloat(bestAsk) - parseFloat(bestBid)) / parseFloat(bestAsk) * 100).toFixed(3) : null;

  const formatPrice = (p: string) => {
    const n = parseFloat(p);
    if (n >= 1000) return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (n >= 1) return n.toFixed(4);
    return n.toFixed(6);
  };

  const formatQty = (q: string) => {
    const n = parseFloat(q);
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
    if (n >= 1) return n.toFixed(4);
    return n.toFixed(6);
  };

  // 累计量
  const bidCumQty: number[] = [];
  let cumBid = 0;
  for (const b of bids) {
    cumBid += parseFloat(b.qty);
    bidCumQty.push(cumBid);
  }
  const askCumQty: number[] = [];
  let cumAsk = 0;
  for (const a of asks) {
    cumAsk += parseFloat(a.qty);
    askCumQty.push(cumAsk);
  }
  const totalBid = cumBid;
  const totalAsk = cumAsk;

  return (
    <div className="flex flex-col h-full text-xs select-none">
      {/* 标题栏 */}
      <div className="flex items-center justify-between px-2 py-1.5 border-b border-gray-700/50 bg-[#1e222d]/50 shrink-0">
        <span className="text-gray-300 font-medium">订单簿</span>
        <div className="flex items-center gap-1.5">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              connected ? "bg-green-500 animate-pulse" : "bg-red-500"
            }`}
          />
          <span className="text-gray-500 text-[10px]">{connected ? "已连接" : "未连接"}</span>
        </div>
      </div>

      {/* 表头 */}
      <div className="grid grid-cols-3 px-2 py-1 border-b border-gray-800/50 text-gray-500 text-[10px] shrink-0">
        <span>价格</span>
        <span className="text-right">数量</span>
        <span className="text-right">累计</span>
      </div>

      {/* 卖盘（asks）- 从低到高排列，显示时倒序（最低卖价在底部靠近中间价） */}
      <div className="flex-[5] min-h-0 overflow-hidden flex flex-col justify-end">
        {[...asks].reverse().map((ask, i) => {
          const realIdx = asks.length - 1 - i;
          const pct = (parseFloat(ask.qty) / maxAskQty) * 100;
          return (
            <div
              key={`ask-${realIdx}`}
              className="grid grid-cols-3 px-2 py-[1px] cursor-pointer hover:bg-[#f6465d]/10 relative"
              onClick={() => onPriceClick?.(ask.price)}
            >
              {/* 背景条 */}
              <div
                className="absolute right-0 top-0 bottom-0 bg-[#f6465d]/8"
                style={{ width: `${pct}%` }}
              />
              <span className="relative text-[#f6465d] font-mono">{formatPrice(ask.price)}</span>
              <span className="relative text-right text-gray-300 font-mono">{formatQty(ask.qty)}</span>
              <span className="relative text-right text-gray-500 font-mono">{formatQty(String(askCumQty[realIdx]))}</span>
            </div>
          );
        })}
      </div>

      {/* 中间价/价差 */}
      <div className="px-2 py-1.5 border-y border-gray-700/50 bg-[#1e222d]/30 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-white font-mono font-bold">
            {bestAsk ? formatPrice(bestAsk) : "--"}
          </span>
          {spread && (
            <span className="text-gray-500 text-[10px]">
              价差 {spread} ({spreadPercent}%)
            </span>
          )}
        </div>
      </div>

      {/* 买盘（bids）- 最高买价在顶部靠近中间价 */}
      <div className="flex-[5] min-h-0 overflow-hidden">
        {bids.map((bid, i) => {
          const pct = (parseFloat(bid.qty) / maxBidQty) * 100;
          return (
            <div
              key={`bid-${i}`}
              className="grid grid-cols-3 px-2 py-[1px] cursor-pointer hover:bg-[#0ecb81]/10 relative"
              onClick={() => onPriceClick?.(bid.price)}
            >
              {/* 背景条 */}
              <div
                className="absolute right-0 top-0 bottom-0 bg-[#0ecb81]/8"
                style={{ width: `${pct}%` }}
              />
              <span className="relative text-[#0ecb81] font-mono">{formatPrice(bid.price)}</span>
              <span className="relative text-right text-gray-300 font-mono">{formatQty(bid.qty)}</span>
              <span className="relative text-right text-gray-500 font-mono">{formatQty(String(bidCumQty[i]))}</span>
            </div>
          );
        })}
      </div>

      {/* 汇总 */}
      <div className="grid grid-cols-2 px-2 py-1 border-t border-gray-700/50 bg-[#1e222d]/30 shrink-0">
        <div className="flex justify-between">
          <span className="text-gray-500">买量</span>
          <span className="text-[#0ecb81] font-mono">{formatQty(String(totalBid))}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-500">卖量</span>
          <span className="text-[#f6465d] font-mono">{formatQty(String(totalAsk))}</span>
        </div>
      </div>
    </div>
  );
}
