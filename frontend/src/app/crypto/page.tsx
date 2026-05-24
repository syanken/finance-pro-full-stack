"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import KlineChart, {
  ChartSettingsPanel,
  DEFAULT_CHART_SETTINGS,
  INTERVALS,
  type ChartSettings,
  type Interval,
  type PriceInfo,
  type ConnectionStatus,
} from "../../components/KlineChart";
import {
  INDICATOR_OPTIONS,
  type IndicatorType,
  type IndicatorConfig,
} from "../../lib/indicators";
import INDICATOR_REGISTRY from "../../lib/indicator-registry";
import { loadIndicatorConfig, saveIndicatorConfig, clearIndicatorConfig, isConfigModified } from "../../lib/indicator-persist";


// 支持的交易对配置
const SYMBOLS: Record<string, { name: string; color: string }> = {
  BTCUSDT: { name: "Bitcoin", color: "#F7931A" },
  ETHUSDT: { name: "Ethereum", color: "#627EEA" },
  BNBUSDT: { name: "BNB", color: "#F3BA2F" },
  XRPUSDT: { name: "Ripple", color: "#23292F" },
  ADAUSDT: { name: "Cardano", color: "#0033AD" },
  DOGEUSDT: { name: "Dogecoin", color: "#C2A633" },
  SOLUSDT: { name: "Solana", color: "#9945FF" },
  MATICUSDT: { name: "Polygon", color: "#8247E5" },
  LTCUSDT: { name: "Litecoin", color: "#BFBBBB" },
  DOTUSDT: { name: "Polkadot", color: "#E6007A" },
};

export default function CryptoPage() {
  const router = useRouter();
  const [currentSymbol, setCurrentSymbol] = useState<string>("BTCUSDT");
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [currentPrice, setCurrentPrice] = useState<PriceInfo | null>(null);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [settings, setSettings] = useState<ChartSettings>(DEFAULT_CHART_SETTINGS);
  const [interval, setIntervalState] = useState<Interval>("1m");
  const [wsNetwork, setWsNetwork] = useState<string>("testnet");
  const [indicators, setIndicators] = useState<IndicatorType[]>(["MA"]);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => loadIndicatorConfig("crypto"));
  const [showIndicatorPanel, setShowIndicatorPanel] = useState<boolean>(false);
  const [market, setMarket] = useState<string>("spot");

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

  const switchSymbol = (symbol: string) => {
    if (symbol === currentSymbol) return;
    setCurrentSymbol(symbol);
  };

  const updateSetting = <K extends keyof ChartSettings>(key: K, value: ChartSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const resetSettings = () => {
    setSettings(DEFAULT_CHART_SETTINGS);
  };

  const currentInfo = SYMBOLS[currentSymbol];

  const formatVolume = (vol: number): string => {
    if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`;
    if (vol >= 1e6) return `${(vol / 1e6).toFixed(2)}M`;
    if (vol >= 1e3) return `${(vol / 1e3).toFixed(2)}K`;
    return vol.toFixed(2);
  };

  return (
    <div className="h-screen bg-[#131722] p-6 flex flex-col overflow-hidden">
      {/* 头部 */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-4">
          <button
            onClick={() => router.push("/")}
            className="text-gray-400 hover:text-white transition-colors mr-2"
            title="返回主页"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-2xl font-bold text-white">
            CoinBot - <span style={{ color: currentInfo?.color }}>{currentInfo?.name || ""}</span>
          </h1>
          <span className="text-gray-400 text-lg">/ USDT</span>
        </div>

        <div className="flex items-center gap-4">
          {currentPrice && currentPrice.price > 0 && (
            <div className="flex items-center gap-4 mr-4">
              <div className="flex flex-col items-end">
                <span className="text-xl font-bold text-white">
                  ${currentPrice.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <span className={`text-sm font-medium ${currentPrice.change >= 0 ? "text-green-500" : "text-red-500"}`}>
                  {currentPrice.change >= 0 ? "+" : ""}{currentPrice.change.toFixed(2)} ({currentPrice.percent >= 0 ? "+" : ""}{currentPrice.percent.toFixed(2)}%)
                </span>
              </div>

              <div className="px-3 py-1.5 rounded-md bg-[#1e222d] flex flex-col items-end">
                <span className="text-xs text-gray-500">VOL</span>
                <span className="text-sm font-medium text-white">{formatVolume(currentPrice.volume)}</span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#1e222d]">
            <span
              className={`w-2 h-2 rounded-full ${
                connectionStatus === "connected"
                  ? "bg-green-500 animate-pulse"
                  : connectionStatus === "connecting"
                  ? "bg-yellow-500 animate-pulse"
                  : "bg-red-500"
              }`}
            />
            <span className="text-sm text-gray-400">
              {connectionStatus === "connected" ? "已连接" : connectionStatus === "connecting" ? "连接中..." : "未连接"}
            </span>
          </div>

          {/* 交易按钮 */}
          <button
            onClick={() => router.push("/trade")}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#1e222d] text-gray-400 hover:text-white hover:bg-[#0ecb81]/20 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
            </svg>
            交易
          </button>

          {/* 账户按钮 */}
          <button
            onClick={() => router.push("/account")}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#1e222d] text-gray-400 hover:text-white hover:bg-[#26a69a]/20 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
            </svg>
            账户
          </button>

          {/* 设置按钮 */}
          <button
            onClick={() => setShowSettings(!showSettings)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-colors ${
              showSettings ? "bg-[#26a69a] text-white" : "bg-[#1e222d] text-gray-400 hover:text-white"
            }`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            设置
          </button>

          {/* WSS 网络切换按钮 */}
          <button
            onClick={toggleWsNetwork}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              wsNetwork === "mainnet"
                ? "bg-orange-500/20 text-orange-400 border border-orange-500/30 hover:bg-orange-500/30"
                : "bg-green-500/20 text-green-400 border border-green-500/30 hover:bg-green-500/30"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${wsNetwork === "mainnet" ? "bg-orange-400" : "bg-green-400"}`} />
            {wsNetwork === "mainnet" ? "Mainnet" : "Testnet"}
          </button>
        </div>
      </div>

      {/* 货币切换下拉框 */}
      <div className="flex items-center gap-3 mb-4">
        <label className="text-gray-400 text-sm">选择交易对:</label>
        <select
          value={currentSymbol}
          onChange={(e) => switchSymbol(e.target.value)}
          className="px-4 py-2.5 rounded-lg bg-[#1e222d] text-white border border-gray-700 focus:border-[#26a69a] focus:outline-none cursor-pointer min-w-[200px]"
        >
          <optgroup label="主流加密货币">
            {Object.entries(SYMBOLS).map(([sym, info]) => (
              <option key={sym} value={sym}>
                {info.name} ({sym.replace("USDT", "")})
              </option>
            ))}
          </optgroup>
        </select>

        {/* 周期选择 */}
        <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
          {INTERVALS.map((iv) => (
            <button
              key={iv.value}
              onClick={() => setIntervalState(iv.value)}
              className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
                interval === iv.value
                  ? "bg-[#26a69a] text-white"
                  : "text-gray-400 hover:text-white hover:bg-gray-700"
              }`}
            >
              {iv.label}
            </button>
          ))}
        </div>

        {/* 合约/现货切换 */}
        <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
          <button
            onClick={() => setMarket("spot")}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
              market === "spot"
                ? "bg-[#26a69a] text-white"
                : "text-gray-400 hover:text-white hover:bg-gray-700"
            }`}
          >
            现货
          </button>
          <button
            onClick={() => setMarket("futures")}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
              market === "futures"
                ? "bg-[#e67e22] text-white"
                : "text-gray-400 hover:text-white hover:bg-gray-700"
            }`}
          >
            合约
          </button>
        </div>

        {/* 指标选择 */}
        <div className="relative">
          <button
            onClick={() => setShowIndicatorPanel(!showIndicatorPanel)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              indicators.length > 0
                ? "bg-[#26a69a]/20 text-[#26a69a] border border-[#26a69a]/30"
                : "bg-[#1e222d] text-gray-400 hover:text-white"
            }`}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
            </svg>
            指标{indicators.length > 0 && `(${indicators.length})`}
          </button>

          {showIndicatorPanel && (
            <div className="absolute left-0 top-full mt-1 bg-[#1e222d] border border-gray-700 rounded-lg shadow-xl z-50 p-2 max-h-[80vh] overflow-y-auto" style={{ minWidth: 420 }}>
              <div className="text-xs text-gray-500 mb-1.5 px-1">技术指标</div>
              {INDICATOR_OPTIONS.map((opt) => {
                const active = indicators.includes(opt.value);
                const def = INDICATOR_REGISTRY[opt.value];
                return (
                  <div key={opt.value}>
                    <div
                      onClick={() => toggleIndicator(opt.value)}
                      className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                        active
                          ? "bg-[#26a69a]/20 text-[#26a69a]"
                          : "text-gray-400 hover:text-white hover:bg-gray-700/50"
                      }`}
                    >
                      <span className="font-medium">{opt.label}</span>
                      <span className="text-gray-500">{opt.desc}</span>
                    </div>
                    {/* 已激活指标的参数输入 */}
                    {active && def && (
                      <div className="flex items-center gap-2 px-2 py-1 ml-4 text-xs text-gray-400 flex-wrap">
                        {def.configSchema.map((field) => (
                          <div key={field.key} className="flex items-center gap-1">
                            <span className="text-gray-500">{field.label}</span>
                            {field.type === "periods" ? (
                              <div className="flex items-center gap-0.5 flex-wrap">
                                {(indicatorConfig[opt.value] as any)[field.key as string].map((p: number, idx: number) => (
                                  <span key={idx} className="flex items-center gap-0.5">
                                    <input
                                      type="number"
                                      min={1}
                                      max={500}
                                      value={p}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        const arr = [...(indicatorConfig[opt.value] as any)[field.key as string]];
                                        arr[idx] = Number(e.target.value);
                                        const sorted = arr.sort((a, b) => a - b);
                                        setIndicatorConfig((prev) => ({
                                          ...prev,
                                          [opt.value]: { ...prev[opt.value], [field.key]: sorted },
                                        }));
                                      }}
                                      className="w-10 px-1 py-0.5 text-xs text-gray-300 bg-[#131722] border border-gray-600 rounded focus:border-[#26a69a] focus:outline-none text-center"
                                    />
                                    {idx < ((indicatorConfig[opt.value] as any)[field.key as string].length - 1) && (
                                      <span className="text-gray-600">,</span>
                                    )}
                                  </span>
                                ))}
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const arr = (indicatorConfig[opt.value] as any)[field.key as string];
                                    if (arr.length < 6) {
                                      const sorted = [...arr, 100].sort((a, b) => a - b);
                                      setIndicatorConfig((prev) => ({
                                        ...prev,
                                        [opt.value]: { ...prev[opt.value], [field.key]: sorted },
                                      }));
                                    }
                                  }}
                                  className="w-4 h-4 flex items-center justify-center rounded text-gray-500 hover:text-[#26a69a] border border-gray-700 hover:border-[#26a69a] transition-colors"
                                >+</button>
                                {(indicatorConfig[opt.value] as any)[field.key as string].length > 1 && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const arr = (indicatorConfig[opt.value] as any)[field.key as string];
                                      setIndicatorConfig((prev) => ({
                                        ...prev,
                                        [opt.value]: { ...prev[opt.value], [field.key]: arr.slice(0, -1) },
                                      }));
                                    }}
                                    className="w-4 h-4 flex items-center justify-center rounded text-gray-500 hover:text-red-400 border border-gray-700 hover:border-red-400 transition-colors"
                                  >-</button>
                                )}
                              </div>
                            ) : (
                              <input
                                type="number"
                                min={field.min}
                                max={field.max}
                                value={(indicatorConfig[opt.value] as any)[field.key as string]}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  setIndicatorConfig((prev) => ({
                                    ...prev,
                                    [opt.value]: { ...prev[opt.value], [field.key]: Number(e.target.value) },
                                  }));
                                }}
                                className="w-12 px-1 py-0.5 text-xs text-gray-300 bg-[#131722] border border-gray-600 rounded focus:border-[#26a69a] focus:outline-none text-center"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {isConfigModified(indicatorConfig) && (
                <div className="flex items-center gap-2 mt-1 pt-1.5 border-t border-gray-700/50 px-1">
                  <span className="text-[10px] text-yellow-400/80">已修改</span>
                  <button
                    onClick={() => saveIndicatorConfig("crypto", indicatorConfig)}
                    className="px-2 py-0.5 text-[10px] font-medium text-white bg-[#26a69a] hover:bg-[#2bbd9e] rounded transition-colors"
                  >保存</button>
                  <button
                    onClick={() => {
                      clearIndicatorConfig("crypto");
                      const defaults: IndicatorConfig = {} as IndicatorConfig;
                      for (const [t, d] of Object.entries(INDICATOR_REGISTRY)) {
                        const cfg: Record<string, number | number[]> = {};
                        for (const f of d.configSchema) cfg[f.key] = f.defaultValue;
                        (defaults as any)[t] = cfg;
                      }
                      setIndicatorConfig(defaults);
                    }}
                    className="px-2 py-0.5 text-[10px] text-gray-400 hover:text-red-400 border border-gray-700 hover:border-red-400/50 rounded transition-colors"
                  >恢复默认</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 图表容器 + 设置浮层 */}
      <div className="relative rounded-lg overflow-hidden shadow-xl border border-gray-800 flex-1 min-h-0">
        <KlineChart
          symbol={currentSymbol}
          interval={interval}
          market={market}
          settings={settings}
          indicators={indicators}
          indicatorConfig={indicatorConfig}
          onPriceUpdate={setCurrentPrice}
          onConnectionChange={setConnectionStatus}
          className="w-full h-full"
        />

        {showSettings && (
          <ChartSettingsPanel
            settings={settings}
            onUpdate={updateSetting}
            onReset={resetSettings}
            onClose={() => setShowSettings(false)}
          />
        )}
      </div>

    </div>
  );
}
