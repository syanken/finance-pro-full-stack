"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import KlineChart, {
  DEFAULT_CHART_SETTINGS,
  type ChartSettings,
  type PriceInfo,
  type ConnectionStatus,
  INTERVALS,
  type Interval,
} from "../../components/KlineChart";
import OrderBook from "../../components/OrderBook";
import {
  INDICATOR_OPTIONS,
  type IndicatorType,
  type IndicatorConfig,
} from "../../lib/indicators";
import { loadIndicatorConfig } from "../../lib/indicator-persist";
import { getDefaultIndicatorConfig } from "../../lib/indicator-registry";

/** 去除数字字符串尾随零: "67000.00000000" → "67000", "0.00100000" → "0.001" */
function fmt(val: string | number | undefined | null): string {
  if (val === null || val === undefined) return "-";
  const n = parseFloat(String(val));
  if (isNaN(n)) return String(val);
  const s = n.toFixed(10).replace(/\.?0+$/, "");
  return s === "" ? "0" : s;
}

// ==================== 类型定义 ====================

interface Balance {
  asset: string;
  free: string;
  locked: string;
}

interface OpenOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  price: string;
  origQty: string;
  executedQty: string;
  status: string;
  side: string;
  type: string;
  timeInForce: string;
  time: number;
  updateTime: number;
}

interface OrderResult {
  symbol: string;
  orderId: number;
  orderListId: number;
  clientOrderId: string;
  transactTime: number;
  price?: string;
  origQty?: string;
  executedQty?: string;
  cummulativeQuoteQty?: string;
  status?: string;
  timeInForce?: string;
  type?: string;
  side?: string;
  fills?: Array<{
    price: string;
    qty: string;
    commission: string;
    commissionAsset: string;
    tradeId: number;
  }>;
}

type OrderType = "LIMIT" | "MARKET" | "STOP_LOSS" | "STOP_LOSS_LIMIT" | "TAKE_PROFIT" | "TAKE_PROFIT_LIMIT" | "LIMIT_MAKER";
type OrderSide = "BUY" | "SELL";

interface MyTrade {
  id: number;
  orderId: number;
  symbol: string;
  side: string;
  price: string;
  qty: string;
  quoteQty: string;
  commission: string;
  commissionAsset: string;
  time: number;
  isBuyer: boolean;
  isMaker: boolean;
  isBestMatch: boolean;
}

// ==================== API 调用 ====================

const getBaseUrl = (): string => {
  if (typeof window !== "undefined") return window.location.origin;
  return process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
};

interface ApiResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  error_code?: number;
  error_raw?: string;
  is_server_error?: boolean;
}

async function apiGet<T>(path: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${getBaseUrl()}${path}`);
    const json = await res.json();
    return json as ApiResult<T>;
  } catch (e) {
    return { success: false, error: String(e) };
  }
}

async function apiPost<T>(path: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${getBaseUrl()}${path}`, { method: "POST" });
    const json = await res.json();
    return json as ApiResult<T>;
  } catch (e) {
    return { success: false, error: String(e) };
  }
}

async function apiDelete<T>(path: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${getBaseUrl()}${path}`, { method: "DELETE" });
    const json = await res.json();
    return json as ApiResult<T>;
  } catch (e) {
    return { success: false, error: String(e) };
  }
}

// ==================== 错误分类 ====================

type ErrorCategory = "auth" | "rate_limit" | "param" | "order" | "server" | "network" | "unknown";

function categorizeError(result: ApiResult): ErrorCategory {
  const code = result.error_code;
  if (!code) {
    if (result.is_server_error) return "server";
    if (result.error?.includes("连接") || result.error?.includes("超时")) return "network";
    return "unknown";
  }
  if ([-1002, -1022, -2014, -2015].includes(code)) return "auth";
  if ([-1003, -1015, -1034].includes(code)) return "rate_limit";
  if (code >= -1199 && code <= -1100) return "param";
  if (code >= -2099 && code <= -2000) return "order";
  if (code >= -1099 && code <= -1000) return "server";
  return "unknown";
}

const ERROR_CATEGORY_CONFIG: Record<ErrorCategory, { label: string; color: string; icon: string }> = {
  auth: { label: "认证错误", color: "border-purple-500/40 bg-purple-500/10", icon: "🔑" },
  rate_limit: { label: "频率限制", color: "border-yellow-500/40 bg-yellow-500/10", icon: "⏳" },
  param: { label: "参数错误", color: "border-orange-500/40 bg-orange-500/10", icon: "📝" },
  order: { label: "订单错误", color: "border-red-500/40 bg-red-500/10", icon: "📊" },
  server: { label: "服务端错误", color: "border-gray-500/40 bg-gray-500/10", icon: "⚠️" },
  network: { label: "网络错误", color: "border-blue-500/40 bg-blue-500/10", icon: "🌐" },
  unknown: { label: "未知错误", color: "border-red-500/40 bg-red-500/10", icon: "❌" },
};

// ==================== 常量 ====================

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "MATICUSDT", "LTCUSDT", "DOTUSDT"];

const ORDER_TYPES: { value: OrderType; label: string; desc: string }[] = [
  { value: "LIMIT", label: "限价单 (LIMIT)", desc: "指定价格和数量" },
  { value: "MARKET", label: "市价单 (MARKET)", desc: "按市场价立即成交" },
  { value: "STOP_LOSS", label: "止损单 (STOP_LOSS)", desc: "触发价后市价卖出" },
  { value: "STOP_LOSS_LIMIT", label: "限价止损 (STOP_LOSS_LIMIT)", desc: "触发价后限价卖出" },
  { value: "TAKE_PROFIT", label: "止盈单 (TAKE_PROFIT)", desc: "触发价后市价卖出" },
  { value: "TAKE_PROFIT_LIMIT", label: "限价止盈 (TAKE_PROFIT_LIMIT)", desc: "触发价后限价卖出" },
  { value: "LIMIT_MAKER", label: "只做 Maker (LIMIT_MAKER)", desc: "不立即成交的限价单" },
];

const TIME_IN_FORCE_OPTIONS = [
  { value: "GTC", label: "GTC - 成交为止" },
  { value: "IOC", label: "IOC - 立即成交或取消" },
  { value: "FOK", label: "FOK - 全部成交或取消" },
];

// ==================== 主组件 ====================

export default function TradePage() {
  const router = useRouter();

  // 表单状态
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [side, setSide] = useState<OrderSide>("BUY");
  const [orderType, setOrderType] = useState<OrderType>("LIMIT");
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [timeInForce, setTimeInForce] = useState("GTC");

  // 数据状态
  const [openOrders, setOpenOrders] = useState<OpenOrder[]>([]);
  const [myTrades, setMyTrades] = useState<MyTrade[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<OrderResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorResult, setErrorResult] = useState<ApiResult | null>(null);
  const [currentPrice, setCurrentPrice] = useState<string | null>(null);
  const [loadingPrice, setLoadingPrice] = useState(false);
  const [priceInfo, setPriceInfo] = useState<PriceInfo | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [chartSettings] = useState<ChartSettings>(DEFAULT_CHART_SETTINGS);
  const [interval, setIntervalState] = useState<Interval>("1m");
  const [wsNetwork, setWsNetwork] = useState<string>("testnet");
  const [indicators, setIndicators] = useState<IndicatorType[]>(["MA"]);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => loadIndicatorConfig("trade"));

  const toggleIndicator = (type: IndicatorType) => {
    setIndicators((prev) => {
      if (prev.includes(type)) return prev.filter((t) => t !== type);
      return [...prev, type];
    });
  };

  // 获取当前 WSS 网络
  useEffect(() => {
    const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
    fetch(`${apiBase}/config/ws-network`)
      .then((r) => r.json())
      .then((d) => { if (d.success) setWsNetwork(d.network); })
      .catch(() => {});
  }, []);

  const toggleWsNetwork = async () => {
    const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
    const newNetwork = wsNetwork === "testnet" ? "mainnet" : "testnet";
    try {
      const r = await fetch(`${apiBase}/config/ws-network?network=${newNetwork}`, { method: "POST" });
      const d = await r.json();
      if (d.success) window.location.reload();
    } catch {}
  };

  // 获取现价
  const fetchCurrentPrice = async (sym?: string): Promise<string | null> => {
    setLoadingPrice(true);
    const res = await apiGet<{ symbol: string; price: string }>(`/market/ticker/price?symbol=${sym || symbol}`);
    setLoadingPrice(false);
    if (res.success && res.data) {
      setCurrentPrice(res.data.price);
      return res.data.price;
    } else {
      setCurrentPrice(null);
      return null;
    }
  };

  // 填入现价到指定字段
  const fillCurrentPrice = async (field: "price" | "stopPrice") => {
    const p = await fetchCurrentPrice();
    if (p) {
      if (field === "price") setPrice(p);
      else setStopPrice(p);
    }
  };

  // 获取余额
  const fetchBalances = async () => {
    const res = await apiGet<{ balances: Balance[] }>("/account/info?omitZeroBalances=true");
    if (res.success && res.data) setBalances(res.data.balances);
  };

  // 获取挂单
  const fetchOpenOrders = async () => {
    const res = await apiGet<OpenOrder[]>(`/account/openOrders?symbol=${symbol}`);
    if (res.success && res.data) setOpenOrders(res.data);
    else setOpenOrders([]);
  };

  // 获取已成交
  const fetchMyTrades = async () => {
    const res = await apiGet<MyTrade[]>(`/account/myTrades?symbol=${symbol}&limit=50`);
    if (res.success && res.data) setMyTrades(res.data);
    else setMyTrades([]);
  };

  useEffect(() => {
    fetchBalances();
  }, []);

  useEffect(() => {
    fetchOpenOrders();
    fetchMyTrades();
    fetchCurrentPrice(symbol);
  }, [symbol]);

  // 获取当前 base/quote 资产余额
  const baseAsset = symbol.replace("USDT", "");
  const quoteAsset = "USDT";
  const baseBalance = balances.find((b) => b.asset === baseAsset);
  const quoteBalance = balances.find((b) => b.asset === quoteAsset);

  // 判断字段是否必填
  const needPrice = ["LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT", "LIMIT_MAKER"].includes(orderType);
  const needStopPrice = ["STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT"].includes(orderType);
  const needTimeInForce = ["LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT"].includes(orderType);

  // 提交订单
  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    setErrorResult(null);
    setResult(null);

    const params = new URLSearchParams();
    params.set("symbol", symbol);
    params.set("side", side);
    params.set("type", orderType);

    if (needPrice && price) params.set("price", price);
    if (quantity) params.set("quantity", quantity);
    if (needStopPrice && stopPrice) params.set("stopPrice", stopPrice);
    if (needTimeInForce) params.set("timeInForce", timeInForce);

    const res = await apiPost<OrderResult>(`/trade/order?${params.toString()}`);

    if (res.success && res.data) {
      setResult(res.data);
      setPrice("");
      setQuantity("");
      setStopPrice("");
      fetchOpenOrders();
      fetchMyTrades();
      fetchBalances();
    } else {
      setError(res.error || "下单失败");
      setErrorResult(res);
    }

    setSubmitting(false);
  };

  // 取消订单
  const handleCancelOrder = async (orderId: number) => {
    const res = await apiDelete<OpenOrder>(`/trade/order?symbol=${symbol}&orderId=${orderId}`);
    if (res.success) {
      fetchOpenOrders();
      fetchBalances();
    } else {
      setError(res.error || "取消失败");
      setErrorResult(res);
    }
  };

  // 取消所有挂单
  const handleCancelAll = async () => {
    if (!confirm(`确定取消 ${symbol} 的所有挂单？`)) return;
    const res = await apiDelete<OpenOrder[]>(`/trade/openOrders?symbol=${symbol}`);
    if (res.success) {
      fetchOpenOrders();
      fetchBalances();
    } else {
      setError(res.error || "取消失败");
      setErrorResult(res);
    }
  };

  // 测试下单
  const handleTestOrder = async () => {
    setSubmitting(true);
    setError(null);
    setErrorResult(null);
    setResult(null);

    const params = new URLSearchParams();
    params.set("symbol", symbol);
    params.set("side", side);
    params.set("type", orderType);

    if (needPrice && price) params.set("price", price);
    if (quantity) params.set("quantity", quantity);
    if (needStopPrice && stopPrice) params.set("stopPrice", stopPrice);
    if (needTimeInForce) params.set("timeInForce", timeInForce);

    const res = await apiPost<OrderResult>(`/trade/order/test?${params.toString()}`);

    if (res.success) {
      setResult({ symbol, orderId: -1, orderListId: -1, clientOrderId: "TEST", transactTime: Date.now(), status: "TEST_PASSED" });
    } else {
      setError(res.error || "测试失败");
      setErrorResult(res);
    }

    setSubmitting(false);
  };

  const formatTime = (ts: number) => new Date(ts).toLocaleString("zh-CN");

  // 计算预估金额
  const estimatedTotal = price && quantity ? (parseFloat(price) * parseFloat(quantity)).toFixed(2) : "-";

  const formatVolume = (vol: number): string => {
    if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`;
    if (vol >= 1e6) return `${(vol / 1e6).toFixed(2)}M`;
    if (vol >= 1e3) return `${(vol / 1e3).toFixed(2)}K`;
    return vol.toFixed(2);
  };

  return (
    <div className="h-screen bg-[#131722] flex flex-col overflow-hidden">
      {/* 头部 */}
      <header className="flex items-center justify-between border-b border-gray-800 px-4 py-2 shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push("/")}
            className="flex items-center gap-1.5 text-gray-400 hover:text-white transition-colors text-sm"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            返回图表
          </button>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            className="px-2 py-1 rounded bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
          >
            {SYMBOLS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          {/* 周期选择 */}
          <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
            {INTERVALS.map((iv) => (
              <button
                key={iv.value}
                onClick={() => setIntervalState(iv.value)}
                className={`px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  interval === iv.value
                    ? "bg-[#26a69a] text-white"
                    : "text-gray-400 hover:text-white hover:bg-gray-700"
                }`}
              >
                {iv.label}
              </button>
            ))}
          </div>

          {/* 指标选择 */}
          <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
            {INDICATOR_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => toggleIndicator(opt.value)}
                className={`px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  indicators.includes(opt.value)
                    ? "bg-[#26a69a]/30 text-[#26a69a] border border-[#26a69a]/40"
                    : "text-gray-500 hover:text-white"
                }`}
                title={opt.desc}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* 价格信息 */}
          {priceInfo && priceInfo.price > 0 && (
            <div className="flex items-center gap-3">
              <span className="text-sm font-bold font-mono text-white">
                ${priceInfo.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className={`text-xs font-medium ${priceInfo.change >= 0 ? "text-green-500" : "text-red-500"}`}>
                {priceInfo.change >= 0 ? "+" : ""}{priceInfo.percent.toFixed(2)}%
              </span>
              <span className="text-xs text-gray-500">VOL {formatVolume(priceInfo.volume)}</span>
            </div>
          )}

          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#1e222d]">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                connectionStatus === "connected" ? "bg-green-500 animate-pulse"
                  : connectionStatus === "connecting" ? "bg-yellow-500 animate-pulse"
                  : "bg-red-500"
              }`}
            />
            <span className="text-xs text-gray-400">
              {connectionStatus === "connected" ? "已连接" : connectionStatus === "connecting" ? "连接中" : "未连接"}
            </span>
          </div>

          <span
            className={`text-xs px-1.5 py-0.5 rounded cursor-pointer select-none ${
              wsNetwork === "mainnet"
                ? "bg-orange-500/20 text-orange-400 border border-orange-500/30"
                : "bg-green-500/20 text-green-400 border border-green-500/30"
            }`}
            onClick={toggleWsNetwork}
          >
            {wsNetwork === "mainnet" ? "Mainnet" : "Testnet"}
          </span>
        </div>
        <button
          onClick={() => router.push("/account")}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1e222d] text-gray-400 hover:text-white hover:bg-[#26a69a]/20 transition-colors text-sm"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
          </svg>
          账户
        </button>
      </header>

      {/* 主体: 左侧K线+挂单 | 中间订单簿 | 右侧委托面板 */}
      <div className="flex flex-1 min-h-0">
        {/* 左侧 - K线图 + 挂单 */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* K线图 */}
          <div className="flex-[6] min-h-0">
            <KlineChart
              symbol={symbol}
              interval={interval}
              settings={chartSettings}
              indicators={indicators}
              indicatorConfig={indicatorConfig}
              onPriceUpdate={setPriceInfo}
              onConnectionChange={setConnectionStatus}
              className="w-full h-full"
            />
          </div>

          {/* 挂单 + 已成交 */}
          <div className="border-t border-gray-800 overflow-hidden flex-[4] min-h-0 flex">
            {/* 左 - 未成交挂单 */}
            <div className="flex-1 min-w-0 flex flex-col border-r border-gray-800/50">
              <div className="px-3 py-1.5 border-b border-gray-700 flex items-center justify-between shrink-0 bg-[#1e222d]/50">
                <h3 className="text-xs font-medium text-gray-300">
                  未成交 - {symbol} ({openOrders.length})
                </h3>
                <div className="flex items-center gap-2">
                  <button onClick={fetchOpenOrders} className="text-[10px] text-[#26a69a] hover:underline">刷新</button>
                  {openOrders.length > 0 && (
                    <button onClick={handleCancelAll} className="text-[10px] text-red-400 hover:underline">全部取消</button>
                  )}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto">
                {openOrders.length === 0 ? (
                  <div className="p-4 text-center text-gray-500 text-[10px]">暂无挂单</div>
                ) : (
                  <table className="w-full text-[11px]">
                    <thead className="sticky top-0 bg-[#1e222d]">
                      <tr className="border-b border-gray-700/50 text-left text-gray-500 uppercase">
                        <th className="px-2 py-1">时间</th>
                        <th className="px-2 py-1">方向</th>
                        <th className="px-2 py-1">类型</th>
                        <th className="px-2 py-1 text-right">价格</th>
                        <th className="px-2 py-1 text-right">数量</th>
                        <th className="px-2 py-1 text-right">已成交</th>
                        <th className="px-2 py-1 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openOrders.map((o) => (
                        <tr key={o.orderId} className="border-b border-gray-700/30 hover:bg-[#131722]/50">
                          <td className="px-2 py-0.5 text-gray-400">{formatTime(o.time)}</td>
                          <td className="px-2 py-0.5">
                            <span className={`inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium ${
                              o.side === "BUY"
                                ? "bg-green-500/20 text-green-400 border border-green-500/30"
                                : "bg-red-500/20 text-red-400 border border-red-500/30"
                            }`}>
                              {o.side}
                            </span>
                          </td>
                          <td className="px-2 py-0.5 text-gray-300">{o.type}</td>
                          <td className="px-2 py-0.5 text-right font-mono">{fmt(o.price)}</td>
                          <td className="px-2 py-0.5 text-right font-mono">{fmt(o.origQty)}</td>
                          <td className="px-2 py-0.5 text-right font-mono text-yellow-400">{fmt(o.executedQty)}</td>
                          <td className="px-2 py-0.5 text-right">
                            <button
                              onClick={() => handleCancelOrder(o.orderId)}
                              className="text-[10px] text-red-400 hover:text-red-300 hover:underline"
                            >
                              取消
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* 右 - 已成交 */}
            <div className="flex-1 min-w-0 flex flex-col">
              <div className="px-3 py-1.5 border-b border-gray-700 flex items-center justify-between shrink-0 bg-[#1e222d]/50">
                <h3 className="text-xs font-medium text-gray-300">
                  已成交 - {symbol} ({myTrades.length})
                </h3>
                <button onClick={fetchMyTrades} className="text-[10px] text-[#26a69a] hover:underline">刷新</button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {myTrades.length === 0 ? (
                  <div className="p-4 text-center text-gray-500 text-[10px]">暂无成交记录</div>
                ) : (
                  <table className="w-full text-[11px]">
                    <thead className="sticky top-0 bg-[#1e222d]">
                      <tr className="border-b border-gray-700/50 text-left text-gray-500 uppercase">
                        <th className="px-2 py-1">时间</th>
                        <th className="px-2 py-1">方向</th>
                        <th className="px-2 py-1 text-right">价格</th>
                        <th className="px-2 py-1 text-right">数量</th>
                        <th className="px-2 py-1 text-right">金额</th>
                        <th className="px-2 py-1 text-right">手续费</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myTrades.map((t) => (
                        <tr key={t.id} className="border-b border-gray-700/30 hover:bg-[#131722]/50">
                          <td className="px-2 py-0.5 text-gray-400">{formatTime(t.time)}</td>
                          <td className="px-2 py-0.5">
                            <span className={`inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium ${
                              t.isBuyer
                                ? "bg-green-500/20 text-green-400 border border-green-500/30"
                                : "bg-red-500/20 text-red-400 border border-red-500/30"
                            }`}>
                              {t.isBuyer ? "BUY" : "SELL"}
                            </span>
                          </td>
                          <td className="px-2 py-0.5 text-right font-mono">{fmt(t.price)}</td>
                          <td className="px-2 py-0.5 text-right font-mono">{fmt(t.qty)}</td>
                          <td className="px-2 py-0.5 text-right font-mono text-gray-400">{fmt(t.quoteQty)}</td>
                          <td className="px-2 py-0.5 text-right font-mono text-yellow-400">
                            {fmt(t.commission)} {t.commissionAsset}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 中间 - 订单簿 */}
        <div className="w-[220px] shrink-0 border-l border-gray-800">
          <OrderBook
            symbol={symbol}
            onPriceClick={(p) => {
              if (needPrice) setPrice(p);
            }}
          />
        </div>

        {/* 右侧 - 委托面板（占满全高） */}
        <div className="w-[340px] shrink-0 border-l border-gray-800 overflow-y-auto p-3 space-y-3">
          {/* 买卖切换 */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => setSide("BUY")}
              className={`py-2 rounded-lg font-bold text-sm transition-colors ${
                side === "BUY" ? "bg-[#0ecb81] text-white" : "bg-[#1e222d] text-gray-400 hover:text-white"
              }`}
            >
              买入 / Buy
            </button>
            <button
              onClick={() => setSide("SELL")}
              className={`py-2 rounded-lg font-bold text-sm transition-colors ${
                side === "SELL" ? "bg-[#f6465d] text-white" : "bg-[#1e222d] text-gray-400 hover:text-white"
              }`}
            >
              卖出 / Sell
            </button>
          </div>

          {/* 订单类型 */}
          <div>
            <select
              value={orderType}
              onChange={(e) => setOrderType(e.target.value as OrderType)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
            >
              {ORDER_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          {/* 价格 */}
          {needPrice && (
            <div>
              <label className="block text-xs text-gray-500 mb-1">价格 ({quoteAsset})</label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="any"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="0.00"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 text-sm font-mono focus:border-[#26a69a] outline-none placeholder-gray-600"
                />
                <button
                  onClick={() => fillCurrentPrice("price")}
                  disabled={loadingPrice}
                  className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[#26a69a]/20 text-[#26a69a] text-xs font-medium border border-[#26a69a]/30 hover:bg-[#26a69a]/30 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {loadingPrice ? "..." : "现价"}
                </button>
              </div>
            </div>
          )}

          {/* 数量 */}
          <div>
            <label className="block text-xs text-gray-500 mb-1">数量 ({baseAsset})</label>
            <input
              type="number"
              step="any"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="0.00"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 text-sm font-mono focus:border-[#26a69a] outline-none placeholder-gray-600"
            />
            <div className="grid grid-cols-4 gap-1 mt-1.5">
              {[25, 50, 75, 100].map((pct) => {
                const bal = side === "BUY" ? parseFloat(quoteBalance?.free || "0") : parseFloat(baseBalance?.free || "0");
                const p = needPrice && price ? bal * (pct / 100) / parseFloat(price) : bal * (pct / 100);
                return (
                  <button
                    key={pct}
                    onClick={() => setQuantity(p > 0 ? p.toFixed(6) : "")}
                    className="py-0.5 text-xs rounded bg-[#1e222d] text-gray-400 hover:text-white hover:bg-[#26a69a]/20 border border-gray-700 transition-colors"
                  >
                    {pct}%
                  </button>
                );
              })}
            </div>
          </div>

          {/* 止损/止盈触发价 */}
          {needStopPrice && (
            <div>
              <label className="block text-xs text-gray-500 mb-1">触发价 ({quoteAsset})</label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="any"
                  value={stopPrice}
                  onChange={(e) => setStopPrice(e.target.value)}
                  placeholder="0.00"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 text-sm font-mono focus:border-[#26a69a] outline-none placeholder-gray-600"
                />
                <button
                  onClick={() => fillCurrentPrice("stopPrice")}
                  disabled={loadingPrice}
                  className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[#26a69a]/20 text-[#26a69a] text-xs font-medium border border-[#26a69a]/30 hover:bg-[#26a69a]/30 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {loadingPrice ? "..." : "现价"}
                </button>
              </div>
            </div>
          )}

          {/* Time in Force */}
          {needTimeInForce && (
            <div>
              <label className="block text-xs text-gray-500 mb-1">有效方式</label>
              <select
                value={timeInForce}
                onChange={(e) => setTimeInForce(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
              >
                {TIME_IN_FORCE_OPTIONS.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </div>
          )}

          {/* 预估金额 */}
          {needPrice && (
            <div className="bg-[#1e222d] rounded-lg px-2.5 py-2 border border-gray-700/50">
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">预估总额</span>
                <span className="text-white font-mono">{estimatedTotal} {quoteAsset}</span>
              </div>
            </div>
          )}

          {/* 余额信息 */}
          <div className="bg-[#1e222d] rounded-lg px-2.5 py-2 border border-gray-700/50 space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">{baseAsset} 可用</span>
              <span className="text-white font-mono">{parseFloat(baseBalance?.free || "0").toFixed(6)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">{quoteAsset} 可用</span>
              <span className="text-white font-mono">{parseFloat(quoteBalance?.free || "0").toFixed(2)}</span>
            </div>
          </div>

          {/* 操作按钮 */}
          <div className="space-y-1.5">
            <button
              onClick={handleSubmit}
              disabled={submitting}
              className={`w-full py-2.5 rounded-lg font-bold text-sm transition-colors disabled:opacity-50 ${
                side === "BUY"
                  ? "bg-[#0ecb81] hover:bg-[#0ecb81]/80 text-white"
                  : "bg-[#f6465d] hover:bg-[#f6465d]/80 text-white"
              }`}
            >
              {submitting ? "提交中..." : side === "BUY" ? `买入 ${baseAsset}` : `卖出 ${baseAsset}`}
            </button>
            <button
              onClick={handleTestOrder}
              disabled={submitting}
              className="w-full py-1.5 rounded-lg text-xs bg-[#1e222d] text-gray-400 hover:text-white border border-gray-700 transition-colors disabled:opacity-50"
            >
              测试下单
            </button>
          </div>

          {/* 结果/错误 */}
          {error && errorResult && <ErrorAlert result={errorResult} error={error} />}
          {error && !errorResult && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-2">
              <div className="text-xs text-red-300 break-all">{error}</div>
            </div>
          )}
          {result && (
            <div className="bg-green-500/10 border border-green-500/30 rounded-lg p-2 space-y-1">
              <div className="text-xs text-green-400 font-medium">
                {result.status === "TEST_PASSED" ? "测试通过" : "下单成功"}
              </div>
              {result.orderId > 0 && (
                <>
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">订单ID</span>
                    <span className="text-white font-mono">{result.orderId}</span>
                  </div>
                  {result.status && (
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">状态</span>
                      <span className="text-[#0ecb81] font-mono">{result.status}</span>
                    </div>
                  )}
                  {result.price && (
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">价格</span>
                      <span className="text-white font-mono">{fmt(result.price)}</span>
                    </div>
                  )}
                  {result.origQty && (
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">数量</span>
                      <span className="text-white font-mono">{fmt(result.origQty)}</span>
                    </div>
                  )}
                  {result.executedQty && (
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">已成交</span>
                      <span className="text-white font-mono">{fmt(result.executedQty)}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


// ==================== 错误展示组件 ====================

function ErrorAlert({ result, error }: { result: ApiResult; error: string }) {
  const category = categorizeError(result);
  const config = ERROR_CATEGORY_CONFIG[category];

  return (
    <div className={`border rounded-lg p-2 space-y-1.5 ${config.color}`}>
      <div className="flex items-center gap-2">
        <span className="text-sm">{config.icon}</span>
        <span className="text-xs font-medium text-white">{config.label}</span>
        {result.error_code && (
          <span className="text-xs font-mono bg-black/30 px-1.5 py-0.5 rounded text-gray-400">
            {result.error_code}
          </span>
        )}
      </div>
      <div className="text-xs text-gray-200 break-all">{error}</div>
      {result.error_raw && result.error_raw !== error && (
        <div className="text-xs text-gray-500 border-t border-white/10 pt-1.5 mt-1.5">
          <span className="font-medium">原始消息: </span>{result.error_raw}
        </div>
      )}
    </div>
  );
}
