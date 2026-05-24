"use client";

import React, { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";

// ==================== 类型定义 ====================

interface Balance {
  asset: string;
  free: string;
  locked: string;
}

interface AccountInfo {
  makerCommission: number;
  takerCommission: number;
  buyerCommission: number;
  sellerCommission: number;
  commissionRates: {
    maker: string;
    taker: string;
    buyer: string;
    seller: string;
  };
  canTrade: boolean;
  canWithdraw: boolean;
  canDeposit: boolean;
  accountType: string;
  permissions: string[];
  uid: number;
  updateTime: number;
  balances: Balance[];
  totalAssets: number;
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

interface MyTrade {
  id: number;
  orderId: number;
  price: string;
  qty: string;
  quoteQty: string;
  commission: string;
  commissionAsset: string;
  time: number;
  isBuyer: boolean;
  isMaker: boolean;
  symbol: string;
}

interface RateLimitItem {
  rateLimitType: string;
  interval: string;
  intervalNum: number;
  limit: number;
  count: number;
}

interface CommissionData {
  symbol: string;
  standardCommission: { maker: string; taker: string; buyer: string; seller: string };
  specialCommission?: { maker: string; taker: string; buyer: string; seller: string };
  taxCommission?: { maker: string; taker: string; buyer: string; seller: string };
  discount?: { enabledForAccount: boolean; enabledForSymbol: boolean; discountAsset: string; discount: string };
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

// ==================== 错误分类工具 ====================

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

// ==================== 组件 ====================

type TabKey = "account" | "orders" | "trades" | "commission";

function Badge({ children, color }: { children: React.ReactNode; color: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${color}`}>
      {children}
    </span>
  );
}

export default function AccountPage() {
  const router = useRouter();
  const pathname = usePathname();

  const [activeTab, setActiveTab] = useState<TabKey>("account");
  const [loading, setLoading] = useState<string | null>(null);
  const [lastError, setLastError] = useState<ApiResult | null>(null);
  const [wsNetwork, setWsNetwork] = useState<string>("testnet");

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

  // 账户信息
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);
  // 挂单
  const [openOrders, setOpenOrders] = useState<OpenOrder[]>([]);
  // 查询订单的symbol
  const [orderSymbol, setOrderSymbol] = useState<string>("BTCUSDT");
  // 全部订单
  const [allOrders, setAllOrders] = useState<OpenOrder[]>([]);
  // 交易记录
  const [trades, setTrades] = useState<MyTrade[]>([]);
  const [tradeSymbol, setTradeSymbol] = useState<string>("BTCUSDT");
  // 手续费率
  const [commissionSymbol, setCommissionSymbol] = useState("BTCUSDT");
  const [commissionData, setCommissionData] = useState<CommissionData | null>(null);
  // 订单限额
  const [rateLimits, setRateLimits] = useState<RateLimitItem[]>([]);

  const fetchAccount = async () => {
    setLoading("account");
    setLastError(null);
    const res = await apiGet<AccountInfo>("/account/info?omitZeroBalances=true");
    if (res.success && res.data) setAccountInfo(res.data);
    else { console.error("[账户] 获取失败:", res.error); setLastError(res); }
    setLoading(null);
  };

  const fetchOpenOrders = async (symbol?: string) => {
    setLoading("orders");
    setLastError(null);
    const query = symbol ? `?symbol=${symbol}` : "";
    const res = await apiGet<OpenOrder[]>(`/account/openOrders${query}`);
    if (res.success && res.data) setOpenOrders(res.data);
    else { setOpenOrders([]); if (!res.success) setLastError(res); }
    setLoading(null);
  };

  const fetchAllOrders = async (sym: string) => {
    setLoading("orders");
    setLastError(null);
    const res = await apiGet<OpenOrder[]>(`/account/allOrders?symbol=${sym}&limit=50`);
    if (res.success && res.data) setAllOrders(res.data);
    else { setAllOrders([]); if (!res.success) setLastError(res); }
    setLoading(null);
  };

  const fetchTrades = async (sym: string) => {
    setLoading("trades");
    setLastError(null);
    const res = await apiGet<MyTrade[]>(`/account/myTrades?symbol=${sym}&limit=100`);
    if (res.success && res.data) setTrades(res.data);
    else { setTrades([]); if (!res.success) setLastError(res); }
    setLoading(null);
  };

  const fetchCommission = async (sym: string) => {
    setLoading("commission");
    setLastError(null);
    const res = await apiGet<CommissionData>(`/account/commission?symbol=${sym}`);
    if (res.success && res.data) setCommissionData(res.data);
    else { setCommissionData(null); if (!res.success) setLastError(res); }
    setLoading(null);
  };

  const fetchRateLimits = async () => {
    setLoading("rateLimit");
    setLastError(null);
    const res = await apiGet<RateLimitItem[]>("/account/rateLimit/order");
    if (res.success && res.data) setRateLimits(res.data);
    else { setRateLimits([]); if (!res.success) setLastError(res); }
    setLoading(null);
  };

  // 切换tab时自动加载数据
  useEffect(() => {
    if (activeTab === "account") fetchAccount();
    if (activeTab === "orders") { fetchOpenOrders(); fetchAllOrders(orderSymbol); }
    if (activeTab === "trades") fetchTrades(tradeSymbol);
    if (activeTab === "commission") { fetchCommission(commissionSymbol); fetchRateLimits(); }
  }, [activeTab]);

  const tabs: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    {
      key: "account",
      label: "账户概览",
      icon: (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
        </svg>
      ),
    },
    {
      key: "orders",
      label: "订单管理",
      icon: (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
      ),
    },
    {
      key: "trades",
      label: "交易记录",
      icon: (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
        </svg>
      ),
    },
    {
      key: "commission",
      label: "手续费 & 限流",
      icon: (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      ),
    },
  ];

  const formatTime = (ts: number) => new Date(ts).toLocaleString("zh-CN");

  return (
    <div className="h-screen bg-[#131722] flex flex-col overflow-hidden">
      {/* 头部 */}
      <header className="flex items-center justify-between border-b border-gray-800 px-6 py-3 shrink-0">
        <div className="flex items-center gap-4">
          <button
            onClick={() => router.push("/")}
            className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            返回图表
          </button>
          <h1 className="text-xl font-bold text-white">Binance {wsNetwork === "mainnet" ? "Mainnet" : "Testnet"} 账户</h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => router.push("/trade")}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#1e222d] text-gray-400 hover:text-white hover:bg-[#0ecb81]/20 transition-colors text-sm"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
            </svg>
            交易
          </button>

          <Badge
            color={wsNetwork === "mainnet" ? "bg-orange-500/20 text-orange-400 border border-orange-500/30 cursor-pointer" : "bg-green-500/20 text-green-400 border border-green-500/30 cursor-pointer"}
          >
            <span onClick={toggleWsNetwork}>{wsNetwork === "mainnet" ? "Mainnet" : "Testnet"} 环境</span>
          </Badge>
        </div>
      </header>

      {/* Tab 导航 */}
      <nav className="flex items-center gap-1 px-6 pt-3 pb-0 shrink-0 border-b border-gray-800">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium rounded-t-lg transition-colors relative ${
              activeTab === tab.key
                ? "text-white bg-[#1e222d]"
                : "text-gray-500 hover:text-gray-300 hover:bg-[#1e222d]/50"
            }`}
          >
            {tab.icon}
            {tab.label}
            {activeTab === tab.key && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#26a69a]" />
            )}
          </button>
        ))}
      </nav>

      {/* 内容区域 */}
      <main className="flex-1 overflow-y-auto p-6 min-h-0">
        {/* ===== Tab: 账户概览 ===== */}
        {activeTab === "account" && (
          <div className="space-y-5">
            {loading === "account" ? (
              <div className="flex items-center justify-center h-48">
                <div className="animate-spin w-8 h-8 border-2 border-[#26a69a] border-t-transparent rounded-full" />
              </div>
            ) : accountInfo ? (
              <>
                {/* 账户状态卡片 */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <StatCard title="账户UID" value={`#${accountInfo.uid}`} />
                  <StatCard title="账户类型" value={accountInfo.accountType} />
                  <StatCard title="权限" value={accountInfo.permissions.join(", ")} />
                  <StatCard title="资产数量" value={`${accountInfo.totalAssets} 种`} />

                  <StatCard
                    title="交易权限"
                    value={accountInfo.canTrade ? "允许" : "禁止"}
                    valueColor={accountInfo.canTrade ? "text-green-400" : "text-red-400"}
                  />
                  <StatCard
                    title="提币权限"
                    value={accountInfo.canWithdraw ? "允许" : "禁止"}
                    valueColor={accountInfo.canWithdraw ? "text-green-400" : "text-red-400"}
                  />
                  <StatCard
                    title="充值权限"
                    value={accountInfo.canDeposit ? "允许" : "禁止"}
                    valueColor={accountInfo.canDeposit ? "text-green-400" : "text-red-400"}
                  />
                  <StatCard
                    title="最后更新"
                    value={formatTime(accountInfo.updateTime)}
                    valueColor="text-gray-400 text-xs"
                  />
                </div>

                {/* 手续费率 */}
                {accountInfo.commissionRates && (
                  <div className="bg-[#1e222d] rounded-lg p-4 border border-gray-800">
                    <h3 className="text-sm font-medium text-gray-300 mb-3">当前手续费率</h3>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      {[
                        { label: "Maker", val: accountInfo.commissionRates.maker },
                        { label: "Taker", val: accountInfo.commissionRates.taker },
                        { label: "Buyer", val: accountInfo.commissionRates.buyer },
                        { label: "Seller", val: accountInfo.commissionRates.seller },
                      ].map((item) => (
                        <div key={item.label} className="bg-[#131722] rounded-lg p-3 text-center">
                          <div className="text-xs text-gray-500 mb-1">{item.label}</div>
                          <div className="text-base font-mono font-bold text-[#26a69a]">{(parseFloat(item.val) * 100).toFixed(3)}%</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 资产余额表格 */}
                <div className="bg-[#1e222d] rounded-lg border border-gray-800 overflow-hidden">
                  <div className="px-4 py-3 border-b border-gray-700 flex items-center justify-between">
                    <h3 className="text-sm font-medium text-gray-300">资产余额</h3>
                    <button onClick={fetchAccount} className="text-xs text-[#26a69a] hover:underline">
                      刷新
                    </button>
                  </div>
                  {accountInfo.balances.length === 0 ? (
                    <div className="p-8 text-center text-gray-500 text-sm">暂无资产</div>
                  ) : (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-gray-700/50 text-left text-xs text-gray-500 uppercase">
                          <th className="px-4 py-3">资产</th>
                          <th className="px-4 py-3 text-right">可用</th>
                          <th className="px-4 py-3 text-right">冻结</th>
                          <th className="px-4 py-3 text-right">总计</th>
                          <th className="px-4 py-3 text-right">估值 (USDT)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {accountInfo.balances.map((b) => {
                          const free = parseFloat(b.free) || 0;
                          const locked = parseFloat(b.locked) || 0;
                          const total = free + locked;
                          return (
                            <tr key={b.asset} className="border-b border-gray-700/30 hover:bg-[#131722]/50 transition-colors">
                              <td className="px-4 py-2.5 font-medium text-white">{b.asset}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-gray-300">{free.toFixed(8)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-yellow-400">{locked.toFixed(8)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-white">{total.toFixed(8)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-gray-500">-</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            ) : (
              <div className="p-8 text-center">
                <div className="text-red-400 mb-2">加载失败</div>
                {lastError && lastError.error && (
                  <div className="text-xs text-red-300 break-all">{lastError.error}</div>
                )}
                {lastError && lastError.error_code === -2014 && (
                  <div className="text-xs text-purple-300/80 mt-2">请检查 .env 中 BINANCE_API_KEY 配置</div>
                )}
                {lastError && lastError.error_code === -1022 && (
                  <div className="text-xs text-purple-300/80 mt-2">请检查 .env 中 BINANCE_SECRET_KEY 配置</div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ===== Tab: 订单管理 ===== */}
        {activeTab === "orders" && (
          <div className="space-y-5">
            <div className="flex items-center gap-3 flex-wrap">
              <label className="text-sm text-gray-400">交易对:</label>
              <select
                value={orderSymbol}
                onChange={(e) => { setOrderSymbol(e.target.value); fetchAllOrders(e.target.value); }}
                className="px-3 py-1.5 rounded bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
              >
                {["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <button onClick={() => fetchOpenOrders(orderSymbol)} className="ml-auto px-4 py-1.5 rounded bg-[#26a69a] text-white text-sm hover:bg-[#26a69a]/80 transition-colors">
                刷新
              </button>
            </div>

            {/* 当前挂单 */}
            <div className="bg-[#1e222d] rounded-lg border border-gray-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-700">
                <h3 className="text-sm font-medium text-gray-300">当前挂单 ({openOrders.length})</h3>
              </div>
              {openOrders.length === 0 ? (
                <div className="p-6 text-center text-gray-500 text-sm">{loading === "orders" ? "加载中..." : "暂无挂单"}</div>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700/50 text-left text-xs text-gray-500 uppercase">
                      <th className="px-4 py-2">交易对</th>
                      <th className="px-4 py-2">方向</th>
                      <th className="px-4 py-2">类型</th>
                      <th className="px-4 py-2 text-right">价格</th>
                      <th className="px-4 py-2 text-right">数量</th>
                      <th className="px-4 py-2 text-right">已成交</th>
                      <th className="px-4 py-2 text-right">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openOrders.map((o) => (
                      <tr key={o.orderId} className="border-b border-gray-700/30 hover:bg-[#131722]/50">
                        <td className="px-4 py-2 font-medium text-white">{o.symbol}</td>
                        <td className="px-4 py-2">
                          <Badge color={o.side === "BUY" ? "bg-green-500/20 text-green-400 border border-green-500/30" : "bg-red-500/20 text-red-400 border border-red-500/30"}>
                            {o.side}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-gray-300">{o.type}</td>
                        <td className="px-4 py-2 text-right font-mono">{o.price}</td>
                        <td className="px-4 py-2 text-right font-mono">{o.origQty}</td>
                        <td className="px-4 py-2 text-right font-mono text-yellow-400">{o.executedQty}</td>
                        <td className="px-4 py-2 text-right text-gray-500 text-xs">{formatTime(o.time)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* 历史订单 */}
            <div className="bg-[#1e222d] rounded-lg border border-gray-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-700">
                <h3 className="text-sm font-medium text-gray-300">历史订单 (最近50条)</h3>
              </div>
              {allOrders.length === 0 ? (
                <div className="p-6 text-center text-gray-500 text-sm">{loading === "orders" ? "加载中..." : "暂无历史订单"}</div>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700/50 text-left text-xs text-gray-500 uppercase">
                      <th className="px-4 py-2">交易对</th>
                      <th className="px-4 py-2">方向</th>
                      <th className="px-4 py-2">类型</th>
                      <th className="px-4 py-2">状态</th>
                      <th className="px-4 py-2 text-right">价格</th>
                      <th className="px-4 py-2 text-right">数量</th>
                      <th className="px-4 py-2 text-right">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allOrders.map((o) => (
                      <tr key={`${o.orderId}-${o.time}`} className="border-b border-gray-700/30 hover:bg-[#131722]/50">
                        <td className="px-4 py-2 font-medium text-white">{o.symbol}</td>
                        <td className="px-4 py-2">
                          <Badge color={o.side === "BUY" ? "bg-green-500/20 text-green-400 border border-green-500/30" : "bg-red-500/20 text-red-400 border border-red-500/30"}>
                            {o.side}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-gray-300">{o.type}</td>
                        <td className="px-4 py-2">
                          <Badge
                            color={
                              o.status === "FILLED" ? "bg-blue-500/20 text-blue-400 border border-blue-500/30" :
                              o.status === "CANCELED" ? "bg-gray-500/20 text-gray-400 border border-gray-500/30" :
                              o.status === "NEW" ? "bg-green-500/20 text-green-400 border border-green-500/30" :
                              "bg-yellow-500/20 text-yellow-400 border border-yellow-500/30"
                            }
                          >
                            {o.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-right font-mono">{o.price}</td>
                        <td className="px-4 py-2 text-right font-mono">{o.origQty}</td>
                        <td className="px-4 py-2 text-right text-gray-500 text-xs">{formatTime(o.time)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* ===== Tab: 交易记录 ===== */}
        {activeTab === "trades" && (
          <div className="space-y-5">
            <div className="flex items-center gap-3 flex-wrap">
              <label className="text-sm text-gray-400">交易对:</label>
              <select
                value={tradeSymbol}
                onChange={(e) => { setTradeSymbol(e.target.value); fetchTrades(e.target.value); }}
                className="px-3 py-1.5 rounded bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
              >
                {["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            <div className="bg-[#1e222d] rounded-lg border border-gray-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-700">
                <h3 className="text-sm font-medium text-gray-300">交易记录 - {tradeSymbol} ({trades.length} 条)</h3>
              </div>
              {trades.length === 0 ? (
                <div className="p-6 text-center text-gray-500 text-sm">{loading === "trades" ? "加载中..." : "暂无交易记录"}</div>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700/50 text-left text-xs text-gray-500 uppercase">
                      <th className="px-4 py-2">方向</th>
                      <th className="px-4 py-2 text-right">价格</th>
                      <th className="px-4 py-2 text-right">数量</th>
                      <th className="px-4 py-2 text-right">成交额</th>
                      <th className="px-4 py-2 text-right">手续费</th>
                      <th className="px-4 py-2">角色</th>
                      <th className="px-4 py-2 text-right text-gray-500">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((t) => (
                      <tr key={t.id} className="border-b border-gray-700/30 hover:bg-[#131722]/50">
                        <td className="px-4 py-2">
                          <Badge color={t.isBuyer ? "bg-green-500/20 text-green-400 border border-green-500/30" : "bg-red-500/20 text-red-400 border border-red-500/30"}>
                            {t.isBuyer ? "BUY" : "SELL"}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-right font-mono">{t.price}</td>
                        <td className="px-4 py-2 text-right font-mono">{t.qty}</td>
                        <td className="px-4 py-2 text-right font-mono text-white">{t.quoteQty}</td>
                        <td className="px-4 py-2 text-right font-mono text-yellow-400">
                          {t.commission} <span className="text-gray-500">{t.commissionAsset}</span>
                        </td>
                        <td className="px-4 py-2">
                          <Badge color={t.isMaker ? "bg-purple-500/20 text-purple-400 border border-purple-500/30" : "bg-cyan-500/20 text-cyan-400 border border-cyan-500/30"}>
                            {t.isMaker ? "Maker" : "Taker"}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-right text-gray-500 text-xs">{formatTime(t.time)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* ===== Tab: 手续费 & 限流 ===== */}
        {activeTab === "commission" && (
          <div className="space-y-5">
            {/* 手续费查询 */}
            <div className="flex items-center gap-3 flex-wrap">
              <label className="text-sm text-gray-400">交易对:</label>
              <select
                value={commissionSymbol}
                onChange={(e) => { setCommissionSymbol(e.target.value); fetchCommission(e.target.value); }}
                className="px-3 py-1.5 rounded bg-[#1e222d] text-white border border-gray-700 text-sm focus:border-[#26a69a] outline-none"
              >
                {["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            {commissionData && (
              <div className="bg-[#1e222d] rounded-lg border border-gray-800 p-5">
                <h3 className="text-sm font-medium text-gray-300 mb-4">手续费率 - {commissionData.symbol}</h3>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  {/* 标准费率 */}
                  <div className="space-y-3">
                    <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">标准手续费</h4>
                    <FeeRow label="Maker" rate={commissionData.standardCommission.maker} />
                    <FeeRow label="Taker" rate={commissionData.standardCommission.taker} />
                    <FeeRow label="Buyer" rate={commissionData.standardCommission.buyer} />
                    <FeeRow label="Seller" rate={commissionData.standardCommission.seller} />
                  </div>

                  {/* 特殊费率 (如有) */}
                  {commissionData.specialCommission && (
                    <div className="space-y-3">
                      <h4 className="text-xs font-semibold text-orange-400/60 uppercase tracking-wider">特殊手续费</h4>
                      <FeeRow label="Maker" rate={commissionData.specialCommission.maker} />
                      <FeeRow label="Taker" rate={commissionData.specialCommission.taker} />
                      <FeeRow label="Buyer" rate={commissionData.specialCommission.buyer} />
                      <FeeRow label="Seller" rate={commissionData.specialCommission.seller} />
                    </div>
                  )}

                  {/* BNB折扣 */}
                  {commissionData.discount && (
                    <div className="space-y-3 lg:col-span-2">
                      <h4 className="text-xs font-semibold text-[#F3BA2F]/60 uppercase tracking-wider">BNB 折扣</h4>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div className="bg-[#131722] rounded p-3 text-center">
                          <div className="text-xs text-gray-500">折扣率</div>
                          <div className="text-lg font-bold text-[#F3BA2F]">{(parseFloat(commissionData.discount.discount) * 100).toFixed(1)}%</div>
                        </div>
                        <div className="bg-[#131722] rounded p-3 text-center">
                          <div className="text-xs text-gray-500">折扣资产</div>
                          <div className="text-lg font-bold text-[#F3BA2F]">{commissionData.discount.discountAsset}</div>
                        </div>
                        <div className="bg-[#131722] rounded p-3 text-center">
                          <div className="text-xs text-gray-500">账户可用</div>
                          <div className="text-lg font-bold text-green-400">{commissionData.discount.enabledForAccount ? "是" : "否"}</div>
                        </div>
                        <div className="bg-[#131722] rounded p-3 text-center">
                          <div className="text-xs text-gray-500">交易对可用</div>
                          <div className="text-lg font-bold text-green-400">{commissionData.discount.enabledForSymbol ? "是" : "否"}</div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 订单限流 */}
            <div className="bg-[#1e222d] rounded-lg border border-gray-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-700 flex items-center justify-between">
                <h3 className="text-sm font-medium text-gray-300">未成交订单计数</h3>
                <button onClick={fetchRateLimits} className="text-xs text-[#26a69a] hover:underline">刷新</button>
              </div>
              {rateLimits.length > 0 ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700/50 text-left text-xs text-gray-500 uppercase">
                      <th className="px-4 py-3">类型</th>
                      <th className="px-4 py-3">间隔</th>
                      <th className="px-4 py-3 text-right">上限</th>
                      <th className="px-4 py-3 text-right">当前</th>
                      <th className="px-4 py-3">使用率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rateLimits.map((r, i) => {
                      const pct = r.limit > 0 ? (r.count / r.limit) * 100 : 0;
                      return (
                        <tr key={i} className="border-b border-gray-700/30">
                          <td className="px-4 py-2 font-medium text-white">{r.rateLimitType}</td>
                          <td className="px-4 py-2 text-gray-300">{r.interval}{r.intervalNum > 1 ? ` (${r.intervalNum})` : ""}</td>
                          <td className="px-4 py-2 text-right font-mono text-white">{r.limit.toLocaleString()}</td>
                          <td className="px-4 py-2 text-right font-mono text-yellow-400">{r.count.toLocaleString()}</td>
                          <td className="px-4 py-2">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 max-w-[120px] h-2 bg-[#131722] rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    pct > 90 ? "bg-red-500" : pct > 70 ? "bg-yellow-500" : "bg-[#26a69a]"
                                  }`}
                                  style={{ width: `${Math.min(pct, 100)}%` }}
                                />
                              </div>
                              <span className="text-xs font-mono text-gray-400">{pct.toFixed(1)}%</span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="p-6 text-center text-gray-500 text-sm">{loading === "rateLimit" ? "加载中..." : "无数据"}</div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

// ==================== 辅助组件 ====================

function StatCard({ title, value, valueColor }: { title: string; value: string; valueColor?: string }) {
  return (
    <div className="bg-[#1e222d] rounded-lg p-4 border border-gray-800">
      <div className="text-xs text-gray-500 mb-1">{title}</div>
      <div className={`text-base font-semibold ${valueColor || "text-white"}`}>{value}</div>
    </div>
  );
}

function FeeRow({ label, rate }: { label: string; rate: string }) {
  const pct = parseFloat(rate) * 100;
  return (
    <div className="flex items-center justify-between bg-[#131722] rounded px-3 py-2">
      <span className="text-xs text-gray-400">{label}</span>
      <span className="font-mono text-sm text-[#26a69a]">{pct >= 0.01 ? `${pct.toFixed(4)}%` : rate}</span>
    </div>
  );
}
