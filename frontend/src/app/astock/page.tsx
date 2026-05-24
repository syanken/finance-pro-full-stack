"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import AStockChart, {
  ASTOCK_INTERVALS,
  type AStockDataSource,
  type AStockInterval,
  type AStockPriceInfo,
  type CandleClickData,
  type OverlayStock,
} from "../../components/AStockChart";
import IntradayChart from "../../components/IntradayChart";
import { clearIndicatorConfig, isConfigModified, loadIndicatorConfig, saveIndicatorConfig } from "../../lib/indicator-persist";
import INDICATOR_REGISTRY from "../../lib/indicator-registry";
import {
  INDICATOR_OPTIONS,
  type IndicatorConfig,
  type IndicatorType,
} from "../../lib/indicators";


// ===== 类型定义 =====

interface WatchlistStock {
  code: string;
  name: string;
  color: string;
}

interface WatchlistGroup {
  id: string;
  name: string;
  stocks: WatchlistStock[];
}

interface SearchResult {
  code: string;
  name: string;
  market: string;
}

interface MarketStock {
  code: string;
  name: string;
  price: number | "-";
  percent: number | "-";
  change: number | "-";
  volume: number;
  amount: number;
  turnover?: number | "-";
  pe?: number | "-";
  market_cap?: number | "-";
  pb?: number | "-";
}

interface SectorItem {
  code: string;
  name: string;
  price: number | "-";
  percent: number | "-";
  change: number | "-";
  volume: number;
  amount: number;
  market_cap: number;
  up_count: number;
  down_count: number;
  lead_stock: string;
  lead_code: string;
  lead_is_up: boolean;
  lead_close: string;
  lead_exchange: string;
  lead_exchange_type: number;
  sort_score: number;
  change_speed: number;
}

interface SectorStock {
  code: string;
  name: string;
  price: number | "-";
  percent: number | "-";
  change: number | "-";
  volume: number;
  amount: number;
  turnover?: number | "-";
  pe?: number | "-";
  market_cap?: number | "-";
  pb?: number | "-";
}

function getBaseUrl(): string {
  if (process.env.NODE_ENV === "production") return window.location.origin;
  return process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
}

export default function AStockPage() {
  const router = useRouter();
  const [currentCode, setCurrentCode] = useState<string>("sh600519");
  const [interval, setIntervalState] = useState<AStockInterval>("day");
  const [adjust, setAdjust] = useState<string>("qfq");
  const [dataSource, setDataSourceRaw] = useState<AStockDataSource>("network");
  const setDataSource = (ds: AStockDataSource) => {
    setDataSourceRaw(ds);
    // 切换到数据库时，如果当前是分钟线，自动切换到日线
    if (ds === "database" && ["m1", "m5", "m15", "m30", "m60"].includes(interval)) {
      setIntervalState("day");
    }
  };
  const [priceInfo, setPriceInfo] = useState<AStockPriceInfo | null>(null);
  const [searchKeyword, setSearchKeyword] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const searchTimerRef = useRef<NodeJS.Timeout | null>(null);

  // ===== 左侧面板 Tab =====
  const [leftTab, setLeftTab] = useState<"market" | "sector" | "watchlist" | "signal">("market");

  // ===== 信号 Tab 状态 =====
  const [signalDates, setSignalDates] = useState<string[]>([]);
  const [selectedSignalDate, setSelectedSignalDate] = useState<string | null>(null);
  const [signalStocks, setSignalStocks] = useState<string[]>([]);
  const [signalLoading, setSignalLoading] = useState(false);

  // ===== 全市场列表状态 =====
  const [marketStocks, setMarketStocks] = useState<MarketStock[]>([]);
  const [marketTotal, setMarketTotal] = useState(0);
  const [marketPage, setMarketPage] = useState(1);
  const [marketPageSize] = useState(100);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketSort, setMarketSort] = useState<"percent" | "price" | "change" | "volume" | "amount">("percent");
  const [marketOrder, setMarketOrder] = useState<"desc" | "asc">("desc");
  const [marketKeyword, setMarketKeyword] = useState("");
  const [marketSearchResults, setMarketSearchResults] = useState<SearchResult[]>([]);
  const marketSearchTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isMarketSearch = marketKeyword.trim().length > 0;

  // ===== 条件选股 =====
  const [showFilter, setShowFilter] = useState(false);
  const [filterMarketCapMin, setFilterMarketCapMin] = useState("");
  const [filterMarketCapMax, setFilterMarketCapMax] = useState("");
  const [filterPeMin, setFilterPeMin] = useState("");
  const [filterPeMax, setFilterPeMax] = useState("");
  const [filterTurnoverMin, setFilterTurnoverMin] = useState("");
  const [filterTurnoverMax, setFilterTurnoverMax] = useState("");
  const [filterPbMin, setFilterPbMin] = useState("");
  const [filterPbMax, setFilterPbMax] = useState("");
  const [filterPercentMin, setFilterPercentMin] = useState("");
  const [filterPercentMax, setFilterPercentMax] = useState("");

  const hasFilter = !!(filterMarketCapMin || filterMarketCapMax || filterPeMin || filterPeMax ||
    filterTurnoverMin || filterTurnoverMax || filterPbMin || filterPbMax ||
    filterPercentMin || filterPercentMax);

  // ===== 自选股组状态 =====
  const [groups, setGroups] = useState<WatchlistGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string>("");
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, { price: number | "-"; percent: number | "-"; change: number | "-"; volume: number; amount: number }>>({});

  // ===== UI 状态 =====
  const [indicators, setIndicators] = useState<IndicatorType[]>(["MA"]);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => loadIndicatorConfig("astock"));
  const [showIndicatorPanel, setShowIndicatorPanel] = useState(false);

  // ===== 叠加品种 =====
  const [overlayStocks, setOverlayStocks] = useState<OverlayStock[]>([]);
  const [showOverlaySearch, setShowOverlaySearch] = useState(false);
  const [overlaySearchKeyword, setOverlaySearchKeyword] = useState("");
  const [overlaySearchResults, setOverlaySearchResults] = useState<SearchResult[]>([]);
  const overlaySearchTimerRef = useRef<NodeJS.Timeout | null>(null);

  const OVERLAY_COLORS = ["#3498db", "#9b59b6", "#f39c12", "#1abc9c", "#e74c3c", "#2ecc71", "#e67e22", "#8e44ad"];

  // 分时面板
  const [showIntradayPanel, setShowIntradayPanel] = useState(false);
  const [intradayData, setIntradayData] = useState<{
    code: string;
    date: string;
    candleData: CandleClickData;
  } | null>(null);

  // 新建/重命名组
  const [showNewGroupInput, setShowNewGroupInput] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // 添加股票时选择目标组
  const [showAddToGroupMenu, setShowAddToGroupMenu] = useState<string | null>(null); // stock code

  // ===== 板块状态 =====
  const [sectorType, setSectorType] = useState<"industry" | "concept">("industry");
  const [sectors, setSectors] = useState<SectorItem[]>([]);
  const [sectorsLoading, setSectorsLoading] = useState(false);
  const [activeSector, setActiveSector] = useState<SectorItem | null>(null);
  const [sectorStocks, setSectorStocks] = useState<SectorStock[]>([]);
  const [sectorStocksTotal, setSectorStocksTotal] = useState(0);
  const [sectorStocksPage, setSectorStocksPage] = useState(1);
  const [sectorStocksPageSize] = useState(20);
  const [sectorStocksLoading, setSectorStocksLoading] = useState(false);
  const [sectorStocksSort, setSectorStocksSort] = useState<"percent" | "price" | "change" | "volume" | "amount">("percent");
  const [sectorStocksOrder, setSectorStocksOrder] = useState<"desc" | "asc">("desc");
  const activeGroup = groups.find((g) => g.id === activeGroupId);
  const currentStock = activeGroup?.stocks.find((s) => s.code === currentCode);

  const totalPages = Math.ceil(marketTotal / marketPageSize);

  const formatVolume = (vol: number): string => {
    if (vol >= 1e8) return `${(vol / 1e8).toFixed(2)}亿`;
    if (vol >= 1e4) return `${(vol / 1e4).toFixed(2)}万`;
    return vol.toFixed(0);
  };

  const formatAmount = (val: number | undefined): string => {
    if (val === undefined) return "--";
    if (val >= 1e8) return `${(val / 1e8).toFixed(2)}亿`;
    if (val >= 1e4) return `${(val / 1e4).toFixed(2)}亿`;
    return `${val.toFixed(2)}万`;
  };

  const formatMarketCap = (val: number | undefined): string => {
    if (val === undefined) return "--";
    if (val >= 10000) return `${(val / 10000).toFixed(2)}万亿`;
    return `${val.toFixed(2)}亿`;
  };

  // ===== 信号数据获取（只获取日期列表） =====
  const fetchSignalDates = useCallback(async () => {
    try {
      const res = await fetch(`${getBaseUrl()}/signals/dates`);
      const data = await res.json();
      if (data.success) setSignalDates(data.dates || []);
    } catch {
      setSignalDates([]);
    }
  }, []);

  const fetchSignalStocks = useCallback(async (date: string) => {
    setSignalLoading(true);
    try {
      const res = await fetch(`${getBaseUrl()}/signals?date=${date}`);
      const data = await res.json();
      if (data.success) setSignalStocks(data.codes || []);
    } catch {
      setSignalStocks([]);
    }
    setSignalLoading(false);
  }, []);

  useEffect(() => {
    if (leftTab === "signal") {
      fetchSignalDates();
    }
  }, [leftTab, fetchSignalDates]);

  // 切换到信号tab时自动切换主图指标
  useEffect(() => {
    if (leftTab === "signal") {
      setIndicators(["MA", "W_UP_RATIO_MA"]);
    }
  }, [leftTab]);

  // ===== 全市场列表 API =====
  const fetchMarketList = useCallback(async () => {
    setMarketLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(marketPage),
        page_size: String(marketPageSize),
        sort: marketSort,
        order: marketOrder,
      });
      // 筛选参数
      if (filterMarketCapMin) params.set("market_cap_min", filterMarketCapMin);
      if (filterMarketCapMax) params.set("market_cap_max", filterMarketCapMax);
      if (filterPeMin) params.set("pe_min", filterPeMin);
      if (filterPeMax) params.set("pe_max", filterPeMax);
      if (filterTurnoverMin) params.set("turnover_min", filterTurnoverMin);
      if (filterTurnoverMax) params.set("turnover_max", filterTurnoverMax);
      if (filterPbMin) params.set("pb_min", filterPbMin);
      if (filterPbMax) params.set("pb_max", filterPbMax);
      if (filterPercentMin) params.set("percent_min", filterPercentMin);
      if (filterPercentMax) params.set("percent_max", filterPercentMax);
      const res = await fetch(`${getBaseUrl()}/astock/list?${params}`);
      const data = await res.json();
      if (data.success) {
        setMarketStocks(data.data || []);
        setMarketTotal(data.total || 0);
      }
    } catch {
      // ignore
    }
    setMarketLoading(false);
  }, [marketPage, marketPageSize, marketSort, marketOrder,
    filterMarketCapMin, filterMarketCapMax, filterPeMin, filterPeMax,
    filterTurnoverMin, filterTurnoverMax, filterPbMin, filterPbMax,
    filterPercentMin, filterPercentMax]);

  // ===== 板块列表 API =====
  const fetchSectors = useCallback(async () => {
    setSectorsLoading(true);
    try {
      const res = await fetch(`${getBaseUrl()}/astock/sectors?type=${sectorType}`);
      const data = await res.json();
      if (data.success) {
        setSectors(data.data || []);
      }
    } catch {
      // ignore
    }
    setSectorsLoading(false);
  }, [sectorType]);

  useEffect(() => {
    if (leftTab === "sector") {
      fetchSectors();
    }
  }, [leftTab, fetchSectors]);

  // ===== 板块成分股 API =====
  const fetchSectorStocks = useCallback(async () => {
    if (!activeSector) return;
    setSectorStocksLoading(true);
    try {
      const params = new URLSearchParams({
        sector_code: activeSector.code,
        page: String(sectorStocksPage),
        page_size: String(sectorStocksPageSize),
        sort: sectorStocksSort,
        order: sectorStocksOrder,
      });
      const res = await fetch(`${getBaseUrl()}/astock/sector/stocks?${params}`);
      const data = await res.json();
      if (data.success) {
        setSectorStocks(data.data || []);
        setSectorStocksTotal(data.total || 0);
      }
    } catch {
      // ignore
    }
    setSectorStocksLoading(false);
  }, [activeSector, sectorStocksPage, sectorStocksPageSize, sectorStocksSort, sectorStocksOrder]);

  useEffect(() => {
    if (activeSector) {
      fetchSectorStocks();
    }
  }, [fetchSectorStocks]);

  useEffect(() => {
    fetchMarketList();
  }, [fetchMarketList]);

  // ===== 全市场搜索 =====
  useEffect(() => {
    if (!marketKeyword.trim()) {
      setMarketSearchResults([]);
      return;
    }
    if (marketSearchTimerRef.current) clearTimeout(marketSearchTimerRef.current);
    marketSearchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${getBaseUrl()}/astock/search?keyword=${encodeURIComponent(marketKeyword)}`);
        const data = await res.json();
        if (data.success) {
          setMarketSearchResults(data.data || []);
        }
      } catch {
        setMarketSearchResults([]);
      }
    }, 400);
    return () => {
      if (marketSearchTimerRef.current) clearTimeout(marketSearchTimerRef.current);
    };
  }, [marketKeyword]);

  // ===== 后端 API 调用 =====

  const fetchWatchlist = useCallback(async () => {
    try {
      const res = await fetch(`${getBaseUrl()}/astock/watchlist`);
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        setGroups(data.data);
        if (data.data.length > 0 && !activeGroupId) {
          setActiveGroupId(data.data[0].id);
        }
      }
    } catch {
      // 加载失败，使用空列表
    }
    setGroupsLoaded(true);
  }, [activeGroupId]);

  useEffect(() => {
    fetchWatchlist();
  }, [fetchWatchlist]);

  // 获取自选股实时行情
  const fetchWatchlistQuotes = useCallback(async () => {
    const allStocks = groups.flatMap((g) => g.stocks);
    if (allStocks.length === 0) return;
    const codes = [...new Set(allStocks.map((s) => s.code))];
    try {
      const res = await fetch(`${getBaseUrl()}/astock/quotes?codes=${codes.join(",")}`);
      const data = await res.json();
      if (data.success && data.data) {
        setWatchlistQuotes(data.data);
      }
    } catch {
      // ignore
    }
  }, [groups]);

  useEffect(() => {
    fetchWatchlistQuotes();
  }, [fetchWatchlistQuotes]);

  const createGroup = async (name: string) => {
    if (!name.trim()) return;
    try {
      const res = await fetch(`${getBaseUrl()}/astock/watchlist/group`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = await res.json();
      if (data.success) {
        setGroups((prev) => [...prev, data.data]);
        setActiveGroupId(data.data.id);
      }
    } catch { /* ignore */ }
    setNewGroupName("");
    setShowNewGroupInput(false);
  };

  const deleteGroup = async (groupId: string) => {
    try {
      await fetch(`${getBaseUrl()}/astock/watchlist/group/${groupId}`, { method: "DELETE" });
      setGroups((prev) => {
        const next = prev.filter((g) => g.id !== groupId);
        if (activeGroupId === groupId && next.length > 0) {
          setActiveGroupId(next[0].id);
        }
        return next;
      });
    } catch { /* ignore */ }
  };

  const renameGroup = async (groupId: string, name: string) => {
    if (!name.trim()) return;
    try {
      await fetch(`${getBaseUrl()}/astock/watchlist/group/${groupId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      setGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, name: name.trim() } : g))
      );
    } catch { /* ignore */ }
    setRenamingGroupId(null);
    setRenameValue("");
  };

  const addStockToGroup = async (groupId: string, stock: { code: string; name: string; color: string }) => {
    try {
      const res = await fetch(`${getBaseUrl()}/astock/watchlist/group/${groupId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(stock),
      });
      const data = await res.json();
      if (data.success) {
        setGroups((prev) =>
          prev.map((g) =>
            g.id === groupId ? { ...g, stocks: [...g.stocks, stock] } : g
          )
        );
      }
    } catch { /* ignore */ }
  };

  const removeStockFromGroup = async (groupId: string, code: string) => {
    try {
      await fetch(`${getBaseUrl()}/astock/watchlist/group/${groupId}/stock/${code}`, { method: "DELETE" });
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId ? { ...g, stocks: g.stocks.filter((s) => s.code !== code) } : g
        )
      );
      if (currentCode === code) {
        const group = groups.find((g) => g.id === groupId);
        const remaining = group?.stocks.filter((s) => s.code !== code) || [];
        if (remaining.length > 0) {
          setCurrentCode(remaining[0].code);
        }
      }
    } catch { /* ignore */ }
  };

  // ===== 搜索 =====

  useEffect(() => {
    if (!searchKeyword.trim()) {
      setSearchResults([]);
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${getBaseUrl()}/astock/search?keyword=${encodeURIComponent(searchKeyword)}`);
        const data = await res.json();
        if (data.success) {
          setSearchResults(data.data || []);
        }
      } catch {
        setSearchResults([]);
      }
    }, 400);
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [searchKeyword]);

  const selectStock = (code: string, _name?: string) => {
    setCurrentCode(code);
    setSearchKeyword("");
    setSearchResults([]);
    setShowAddToGroupMenu(null);
    // 切换主品种时清空叠加
    setOverlayStocks([]);
    // 切换到股票时恢复数据源
    if (dataSource === "sector") {
      setDataSourceRaw("network");
    }
  };

  // 从搜索结果添加到当前组
  const addSearchResultToGroup = (item: SearchResult) => {
    if (!activeGroupId) return;
    const colors = ["#e74c3c", "#3498db", "#e67e22", "#9b59b6", "#f39c12", "#1abc9c", "#2ecc71"];
    const group = groups.find((g) => g.id === activeGroupId);
    const color = colors[(group?.stocks.length || 0) % colors.length];
    addStockToGroup(activeGroupId, { code: item.code, name: item.name, color });
    setCurrentCode(item.code);
    setSearchKeyword("");
    setSearchResults([]);
  };

  // 从全市场列表添加到自选组
  const toggleIndicator = (type: IndicatorType) => {
    setIndicators((prev) => {
      if (prev.includes(type)) {
        return prev.filter((t) => t !== type);
      }
      return [...prev, type];
    });
  };

  // 点击K线柱切换分时图
  const handleCandleClick = useCallback((data: CandleClickData, _point: { x: number; y: number }) => {
    // 仅日线/周线/月线时响应
    if (!["day", "week", "month"].includes(interval)) return;
    if (!showIntradayPanel) return;
    setIntradayData({
      code: currentCode,
      date: data.date,
      candleData: data,
    });
  }, [interval, currentCode, showIntradayPanel]);

  // ===== 叠加品种搜索 =====
  useEffect(() => {
    if (!overlaySearchKeyword.trim()) {
      setOverlaySearchResults([]);
      return;
    }
    if (overlaySearchTimerRef.current) clearTimeout(overlaySearchTimerRef.current);
    overlaySearchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${getBaseUrl()}/astock/search?keyword=${encodeURIComponent(overlaySearchKeyword)}`);
        const data = await res.json();
        if (data.success) {
          setOverlaySearchResults(data.data || []);
        }
      } catch {
        setOverlaySearchResults([]);
      }
    }, 400);
    return () => {
      if (overlaySearchTimerRef.current) clearTimeout(overlaySearchTimerRef.current);
    };
  }, [overlaySearchKeyword]);

  const addOverlayStock = (item: SearchResult) => {
    if (item.code === currentCode) return;
    if (overlayStocks.some((s) => s.code === item.code)) return;
    const color = OVERLAY_COLORS[overlayStocks.length % OVERLAY_COLORS.length];
    setOverlayStocks((prev) => [...prev, { code: item.code, name: item.name, color }]);
    setOverlaySearchKeyword("");
    setOverlaySearchResults([]);
  };

  const removeOverlayStock = (stockCode: string) => {
    setOverlayStocks((prev) => prev.filter((s) => s.code !== stockCode));
  };

  // ===== 渲染 =====

  return (
    <div className="h-screen bg-[#131722] flex overflow-hidden">
      {/* ====== 左侧面板 ====== */}
      <div className="flex flex-col bg-[#1a1e29] border-r border-gray-800 w-64 shrink-0">
        {/* 返回按钮 */}
        <div className="px-2 py-2 border-b border-gray-800/50">
          <button
            onClick={() => router.push("/")}
            className="flex items-center gap-2 text-gray-500 hover:text-white transition-colors rounded px-1.5 py-1 hover:bg-gray-700/30 w-full"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            <span className="text-xs">首页</span>
          </button>
        </div>

        <>
          {/* Tab 切换 */}
          <div className="flex border-b border-gray-800/50">
            <button
              onClick={() => setLeftTab("market")}
              className={`flex-1 py-2.5 text-xs font-medium transition-colors relative ${leftTab === "market"
                ? "text-[#26a69a]"
                : "text-gray-500 hover:text-white"
                }`}
            >
              全市场
              {leftTab === "market" && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-[#26a69a] rounded-full" />
              )}
            </button>
            <button
              onClick={() => setLeftTab("sector")}
              className={`flex-1 py-2.5 text-xs font-medium transition-colors relative ${leftTab === "sector"
                ? "text-[#26a69a]"
                : "text-gray-500 hover:text-white"
                }`}
            >
              板块
              {leftTab === "sector" && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-[#26a69a] rounded-full" />
              )}
            </button>
            <button
              onClick={() => setLeftTab("watchlist")}
              className={`flex-1 py-2.5 text-xs font-medium transition-colors relative ${leftTab === "watchlist"
                ? "text-[#26a69a]"
                : "text-gray-500 hover:text-white"
                }`}
            >
              自选股
              {groups.length > 0 && (
                <span className="ml-0.5 text-[10px] text-gray-600">
                  ({groups.reduce((sum, g) => sum + g.stocks.length, 0)})
                </span>
              )}
              {leftTab === "watchlist" && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-[#26a69a] rounded-full" />
              )}
            </button>
            <button
              onClick={() => setLeftTab("signal")}
              className={`flex-1 py-2.5 text-xs font-medium transition-colors relative ${leftTab === "signal"
                ? "text-[#e67e22]"
                : "text-gray-500 hover:text-white"
                }`}
            >
              信号
              {leftTab === "signal" && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-[#e67e22] rounded-full" />
              )}
            </button>
          </div>

          {/* ====== 全市场 Tab ====== */}
          {leftTab === "market" && (
            <>
              {/* 搜索 + 排序 */}
              <div className="px-2 py-2 border-b border-gray-800/50 space-y-1.5">
                <div className="flex items-center gap-1">
                  <div className="relative flex-1">
                    <svg className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                    <input
                      type="text"
                      value={marketKeyword}
                      onChange={(e) => setMarketKeyword(e.target.value)}
                      placeholder="搜索代码或名称..."
                      className="w-full pl-8 pr-2 py-1.5 rounded-md bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] focus:outline-none text-xs placeholder-gray-600"
                    />
                  </div>
                  {/* 筛选按钮 + 弹出面板 */}
                  <div className="relative">
                    <button
                      onClick={() => setShowFilter(!showFilter)}
                      className={`px-1.5 py-1.5 rounded text-[10px] font-medium transition-colors whitespace-nowrap ${hasFilter
                        ? "bg-orange-500/20 text-orange-400 border border-orange-400/30"
                        : showFilter
                          ? "bg-[#26a69a]/20 text-[#26a69a] border border-[#26a69a]/30"
                          : "text-gray-500 hover:text-white border border-transparent"
                        }`}
                    >
                      筛选{hasFilter ? "●" : ""}
                    </button>
                    {showFilter && (
                      <div className="absolute left-full top-0 ml-1 z-50 w-56 rounded-lg border border-gray-700 bg-[#1e222d] shadow-xl shadow-black/40 py-2 px-2 space-y-1.5">
                        {/* 总市值 */}
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-gray-500 w-10 shrink-0">总市值</span>
                          <input
                            type="number"
                            value={filterMarketCapMin}
                            onChange={(e) => setFilterMarketCapMin(e.target.value)}
                            placeholder="最小(亿)"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600">-</span>
                          <input
                            type="number"
                            value={filterMarketCapMax}
                            onChange={(e) => setFilterMarketCapMax(e.target.value)}
                            placeholder="最大(亿)"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600 shrink-0">亿</span>
                        </div>
                        {/* 市盈率 */}
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-gray-500 w-10 shrink-0">市盈率</span>
                          <input
                            type="number"
                            value={filterPeMin}
                            onChange={(e) => setFilterPeMin(e.target.value)}
                            placeholder="最小"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600">-</span>
                          <input
                            type="number"
                            value={filterPeMax}
                            onChange={(e) => setFilterPeMax(e.target.value)}
                            placeholder="最大"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                        </div>
                        {/* 换手率 */}
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-gray-500 w-10 shrink-0">换手率</span>
                          <input
                            type="number"
                            value={filterTurnoverMin}
                            onChange={(e) => setFilterTurnoverMin(e.target.value)}
                            placeholder="最小%"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600">-</span>
                          <input
                            type="number"
                            value={filterTurnoverMax}
                            onChange={(e) => setFilterTurnoverMax(e.target.value)}
                            placeholder="最大%"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600 shrink-0">%</span>
                        </div>
                        {/* 涨跌幅 */}
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-gray-500 w-10 shrink-0">涨跌幅</span>
                          <input
                            type="number"
                            value={filterPercentMin}
                            onChange={(e) => setFilterPercentMin(e.target.value)}
                            placeholder="最小%"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600">-</span>
                          <input
                            type="number"
                            value={filterPercentMax}
                            onChange={(e) => setFilterPercentMax(e.target.value)}
                            placeholder="最大%"
                            className="w-full px-1.5 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-[11px] placeholder-gray-600"
                          />
                          <span className="text-[10px] text-gray-600 shrink-0">%</span>
                        </div>
                        {/* 操作按钮 */}
                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            onClick={() => {
                              setMarketPage(1);
                            }}
                            className="flex-1 py-1 rounded bg-[#26a69a] text-white text-[11px] font-medium hover:bg-[#2bbd9e] transition-colors"
                          >
                            应用筛选
                          </button>
                          <button
                            onClick={() => {
                              setFilterMarketCapMin(""); setFilterMarketCapMax("");
                              setFilterPeMin(""); setFilterPeMax("");
                              setFilterTurnoverMin(""); setFilterTurnoverMax("");
                              setFilterPbMin(""); setFilterPbMax("");
                              setFilterPercentMin(""); setFilterPercentMax("");
                              setMarketPage(1);
                            }}
                            className="flex-1 py-1 rounded bg-[#131722] text-gray-400 text-[11px] font-medium hover:text-white border border-gray-700 transition-colors"
                          >
                            清空
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {(["percent", "price", "change", "volume", "amount"] as const).map((key) => {
                    const labels: Record<string, string> = { percent: "涨跌幅", price: "价格", change: "涨跌额", volume: "成交量", amount: "成交额" };
                    const isActive = marketSort === key;
                    return (
                      <button
                        key={key}
                        onClick={() => {
                          if (isActive) {
                            setMarketOrder((o) => (o === "desc" ? "asc" : "desc"));
                          } else {
                            setMarketSort(key);
                            setMarketOrder("desc");
                          }
                          setMarketPage(1);
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${isActive
                          ? "bg-[#26a69a]/20 text-[#26a69a] border border-[#26a69a]/30"
                          : "text-gray-500 hover:text-white"
                          }`}
                      >
                        {labels[key]}{isActive && (marketOrder === "desc" ? "↓" : "↑")}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 股票列表 */}
              <div className="flex-1 overflow-y-auto px-1 py-1">
                {marketLoading && !isMarketSearch && marketStocks.length === 0 ? (
                  <div className="flex items-center justify-center h-20">
                    <div className="w-4 h-4 border-2 border-gray-600 border-t-[#26a69a] rounded-full animate-spin" />
                  </div>
                ) : isMarketSearch ? (
                  // 搜索模式：显示搜索结果
                  marketSearchResults.length === 0 ? (
                    <div className="text-center py-6 px-4">
                      <div className="text-gray-600 text-xs">未找到匹配股票</div>
                    </div>
                  ) : (
                    marketSearchResults.map((item) => {
                      const isActive = currentCode === item.code;
                      return (
                        <div
                          key={item.code}
                          className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer ${isActive
                            ? "bg-[#ef5350]/15 border border-[#ef5350]/30"
                            : "hover:bg-gray-700/30 border border-transparent"
                            }`}
                          onClick={() => selectStock(item.code, item.name)}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-medium truncate text-white">{item.name}</div>
                            <div className="text-[10px] text-gray-600">{item.code} · {item.market}</div>
                          </div>
                        </div>
                      );
                    })
                  )
                ) : (
                  // 浏览模式：分页列表
                  marketStocks.map((stock) => {
                    const isActive = currentCode === stock.code;
                    const isUp = typeof stock.percent === "number" && stock.percent > 0;
                    const isDown = typeof stock.percent === "number" && stock.percent < 0;
                    const fmtCap = (v: number | "-" | undefined) => {
                      if (v === "-" || v === undefined) return "";
                      if (v >= 1e12) return `${(v / 1e12).toFixed(1)}万亿`;
                      if (v >= 1e8) return `${(v / 1e8).toFixed(0)}亿`;
                      return `${(v / 1e4).toFixed(0)}万`;
                    };
                    return (
                      <div
                        key={stock.code}
                        className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer ${isActive
                          ? "bg-[#ef5350]/15 border border-[#ef5350]/30"
                          : "hover:bg-gray-700/30 border border-transparent"
                          }`}
                        onClick={() => selectStock(stock.code, stock.name)}
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1">
                            <span className={`text-xs font-medium truncate text-white`}>
                              {stock.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-gray-600">{stock.code}</span>
                            {typeof stock.price === "number" && stock.price > 0 && (
                              <span className={`text-[10px] ${isUp ? "text-red-400" : isDown ? "text-green-400" : "text-gray-400"}`}>
                                ¥{stock.price.toFixed(2)}
                              </span>
                            )}
                            {hasFilter && stock.market_cap && typeof stock.market_cap === "number" && (
                              <span className="text-[10px] text-orange-400/70">
                                {fmtCap(stock.market_cap)}
                              </span>
                            )}
                          </div>
                        </div>
                        {/* 涨跌幅 */}
                        {typeof stock.percent === "number" && (
                          <span
                            className={`text-[11px] font-medium px-1.5 py-0.5 rounded shrink-0 ${isUp
                              ? "bg-red-500/15 text-red-500"
                              : isDown
                                ? "bg-green-500/15 text-green-500"
                                : "bg-gray-500/15 text-gray-400"
                              }`}
                          >
                            {isUp ? "+" : ""}{stock.percent.toFixed(2)}%
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* 翻页控件（仅浏览模式显示） */}
              {!isMarketSearch && (
                <div className="px-2 py-2 border-t border-gray-800/50">
                  <div className="flex items-center justify-between">
                    <button
                      onClick={() => setMarketPage((p) => Math.max(1, p - 1))}
                      disabled={marketPage <= 1}
                      className="px-2 py-1 rounded text-xs font-medium transition-colors bg-[#131722] text-gray-400 hover:text-white disabled:text-gray-700 disabled:cursor-not-allowed border border-gray-700"
                    >
                      上一页
                    </button>
                    <span className="text-[11px] text-gray-400">
                      {marketPage}/{totalPages || 1}
                    </span>
                    <div className="text-[11px] text-gray-400">
                      共 {marketTotal} 只
                    </div>
                    <button
                      onClick={() => setMarketPage((p) => Math.min(totalPages, p + 1))}
                      disabled={marketPage >= totalPages}
                      className="px-2 py-1 rounded text-xs font-medium transition-colors bg-[#131722] text-gray-400 hover:text-white disabled:text-gray-700 disabled:cursor-not-allowed border border-gray-700"
                    >
                      下一页
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ====== 自选股 Tab ====== */}
          {leftTab === "watchlist" && (
            <>
              {/* 分组选择标签 */}
              <div className="px-2 py-2 border-b border-gray-800/50">
                <div className="flex items-center gap-1">
                  <div
                    className="flex items-center gap-1 overflow-x-auto flex-1"
                    onWheel={(e) => {
                      const el = e.currentTarget;
                      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                        el.scrollLeft += e.deltaY;
                        e.preventDefault();
                      }
                    }}
                  >
                    {groups.map((group) => (
                      <button
                        key={group.id}
                        onClick={() => setActiveGroupId(group.id)}
                        className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${activeGroupId === group.id
                          ? "bg-[#26a69a] text-white"
                          : "bg-[#131722] text-gray-400 hover:text-white"
                          }`}
                        title={group.name}
                      >
                        {group.name.length > 4 ? group.name.slice(0, 4) + ".." : group.name}
                      </button>
                    ))}
                  </div>
                  {/* 新建分组按钮 - 固定 */}
                  <button
                    onClick={() => setShowNewGroupInput(true)}
                    className="px-1.5 py-1 rounded text-[11px] text-gray-500 hover:text-white hover:bg-gray-700/50 transition-colors shrink-0"
                    title="新建分组"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                    </svg>
                  </button>
                </div>
                {/* 新建分组输入 */}
                {showNewGroupInput && (
                  <div className="mt-1.5 flex items-center gap-1">
                    <input
                      type="text"
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") createGroup(newGroupName);
                        if (e.key === "Escape") { setShowNewGroupInput(false); setNewGroupName(""); }
                      }}
                      placeholder="分组名称"
                      autoFocus
                      className="flex-1 px-2 py-1 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-xs"
                    />
                    <button
                      onClick={() => createGroup(newGroupName)}
                      className="px-2 py-1 rounded bg-[#26a69a] text-white text-xs hover:bg-[#2bbd9e]"
                    >
                      ✓
                    </button>
                  </div>
                )}
                {/* 当前组标题 + 操作 */}
                {activeGroup && (
                  <div className="mt-2 flex items-center justify-between">
                    {renamingGroupId === activeGroup.id ? (
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") renameGroup(activeGroup.id, renameValue);
                          if (e.key === "Escape") { setRenamingGroupId(null); setRenameValue(""); }
                        }}
                        onBlur={() => renameGroup(activeGroup.id, renameValue)}
                        autoFocus
                        className="flex-1 px-1.5 py-0.5 rounded bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] outline-none text-xs"
                      />
                    ) : (
                      <span className="text-xs text-gray-300 font-medium truncate flex-1">
                        {activeGroup.name}
                        <span className="text-gray-600 ml-1">({activeGroup.stocks.length})</span>
                      </span>
                    )}
                    <div className="flex items-center gap-0.5 shrink-0">
                      {/* 重命名 */}
                      <button
                        onClick={() => { setRenamingGroupId(activeGroup.id); setRenameValue(activeGroup.name); }}
                        className="p-1 rounded text-gray-600 hover:text-white hover:bg-gray-700/50 transition-colors"
                        title="重命名分组"
                      >
                        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                      {/* 删除组 */}
                      {groups.length > 1 && (
                        <button
                          onClick={() => {
                            if (confirm(`确定删除分组「${activeGroup.name}」？`)) deleteGroup(activeGroup.id);
                          }}
                          className="p-1 rounded text-gray-600 hover:text-red-400 hover:bg-gray-700/50 transition-colors"
                          title="删除分组"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 搜索框 */}
              <div className="px-2 py-2 border-b border-gray-800/50">
                <div className="relative">
                  <svg className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input
                    type="text"
                    value={searchKeyword}
                    onChange={(e) => setSearchKeyword(e.target.value)}
                    placeholder="搜索添加到自选..."
                    className="w-full pl-8 pr-2 py-1.5 rounded-md bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] focus:outline-none text-xs placeholder-gray-600"
                  />
                </div>
                {/* 搜索结果 */}
                {searchResults.length > 0 && (
                  <div className="mt-1 bg-[#131722] border border-gray-700 rounded-md shadow-xl max-h-40 overflow-y-auto">
                    {searchResults.map((item) => {
                      const inCurrentGroup = activeGroup?.stocks.some((s) => s.code === item.code);
                      return (
                        <div
                          key={item.code}
                          className="w-full px-3 py-1.5 text-xs hover:bg-gray-700 transition-colors flex items-center justify-between group"
                        >
                          <button
                            onClick={() => selectStock(item.code, item.name)}
                            className="flex-1 text-left flex items-center justify-between"
                          >
                            <span className="text-white">{item.name}</span>
                            <span className="text-gray-500 text-[10px]">{item.code}</span>
                          </button>
                          {/* 添加到当前组按钮 */}
                          {activeGroupId && !inCurrentGroup && (
                            <button
                              onClick={() => addSearchResultToGroup(item)}
                              className="ml-2 text-gray-500 hover:text-[#26a69a] transition-colors shrink-0"
                              title="添加到当前自选组"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                              </svg>
                            </button>
                          )}
                          {inCurrentGroup && (
                            <span className="ml-2 text-[10px] text-[#26a69a] shrink-0">已添加</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 自选股列表 */}
              <div className="flex-1 overflow-y-auto px-1.5 py-1">
                {!groupsLoaded ? (
                  <div className="flex items-center justify-center h-20">
                    <div className="w-4 h-4 border-2 border-gray-600 border-t-[#26a69a] rounded-full animate-spin" />
                  </div>
                ) : (
                  activeGroup?.stocks.map((stock) => {
                    const isActive = currentCode === stock.code;
                    const q = watchlistQuotes[stock.code];
                    const isUp = typeof q?.percent === "number" && q.percent > 0;
                    const isDown = typeof q?.percent === "number" && q.percent < 0;
                    return (
                      <div
                        key={stock.code}
                        className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left transition-colors group cursor-pointer ${isActive
                          ? "bg-[#ef5350]/15 border border-[#ef5350]/30"
                          : "hover:bg-gray-700/30 border border-transparent"
                          }`}
                        onClick={() => selectStock(stock.code)}
                      >
                        <span
                          className="w-1.5 h-5 rounded-full shrink-0"
                          style={{ backgroundColor: isActive ? "#ef5350" : stock.color }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium truncate text-white">
                            {stock.name}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-gray-600">{stock.code}</span>
                            {q && typeof q.price === "number" && q.price > 0 && (
                              <span className={`text-[10px] ${isUp ? "text-red-400" : isDown ? "text-green-400" : "text-gray-400"}`}>
                                ¥{q.price.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>
                        {/* 涨跌幅 */}
                        {q && typeof q.percent === "number" && (
                          <span
                            className={`text-[11px] font-medium px-1.5 py-0.5 rounded shrink-0 ${isUp
                              ? "bg-red-500/15 text-red-500"
                              : isDown
                                ? "bg-green-500/15 text-green-500"
                                : "bg-gray-500/15 text-gray-400"
                              }`}
                          >
                            {isUp ? "+" : ""}{q.percent.toFixed(2)}%
                          </span>
                        )}
                        {/* 删除/移动按钮 */}
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          {/* 添加到其他组 */}
                          {groups.length > 1 && (
                            <div className="relative">
                              <button
                                onClick={(e) => { e.stopPropagation(); setShowAddToGroupMenu(showAddToGroupMenu === stock.code ? null : stock.code); }}
                                className="p-0.5 text-gray-600 hover:text-[#26a69a] transition-colors"
                                title="添加到其他组"
                              >
                                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                </svg>
                              </button>
                              {showAddToGroupMenu === stock.code && (
                                <div className="absolute right-0 top-full mt-1 w-32 bg-[#1e222d] border border-gray-700 rounded-md shadow-xl z-50 py-1">
                                  <div className="px-2 py-1 text-[10px] text-gray-500">复制到...</div>
                                  {groups
                                    .filter((g) => g.id !== activeGroupId)
                                    .map((g) => {
                                      const already = g.stocks.some((s) => s.code === stock.code);
                                      return (
                                        <button
                                          key={g.id}
                                          onClick={() => {
                                            if (!already) addStockToGroup(g.id, stock);
                                            setShowAddToGroupMenu(null);
                                          }}
                                          className={`w-full text-left px-2 py-1.5 text-xs transition-colors ${already ? "text-gray-600" : "text-gray-300 hover:bg-gray-700/50 hover:text-white"
                                            }`}
                                          disabled={already}
                                        >
                                          {g.name} {already && "✓"}
                                        </button>
                                      );
                                    })}
                                </div>
                              )}
                            </div>
                          )}
                          {/* 从当前组删除 */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (activeGroupId) removeStockFromGroup(activeGroupId, stock.code);
                            }}
                            className="p-0.5 text-gray-600 hover:text-red-400 transition-colors"
                            title="从当前组移除"
                          >
                            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
                {/* 空状态 */}
                {groupsLoaded && activeGroup && activeGroup.stocks.length === 0 && (
                  <div className="text-center py-8 px-4">
                    <div className="text-gray-600 text-xs">当前分组暂无股票</div>
                    <div className="text-gray-700 text-[10px] mt-1">使用搜索框添加股票</div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ====== 信号 Tab ======*/}
          {leftTab === "signal" && (
            <>
              <div className="h-20 overflow-y-auto border-b border-gray-800/50 bg-[#181c27]">
                <div className="flex flex-wrap gap-1 p-2">
                  {signalDates.map((d) => (
                    <button
                      key={d}
                      onClick={() => { setSelectedSignalDate(d); fetchSignalStocks(d); }}
                      className={selectedSignalDate === d
                        ? "px-1.5 py-0.5 text-[10px] rounded bg-[#e67e22] text-white"
                        : "px-1.5 py-0.5 text-[10px] rounded bg-[#2a2e39] text-gray-400 hover:bg-[#363a45] hover:text-white transition-colors"}
                    >
                      {d.slice(5)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {!selectedSignalDate ? (
                  <div className="p-4 text-center text-gray-500 text-xs">点击上方日期查看信号股票</div>
                ) : signalLoading ? (
                  <div className="flex items-center justify-center h-20">
                    <div className="w-4 h-4 border-2 border-gray-600 border-t-[#e67e22] rounded-full animate-spin" />
                  </div>
                ) : signalStocks.length === 0 ? (
                  <div className="p-4 text-center text-gray-500 text-xs">该日无信号</div>
                ) : (
                  <table className="w-full text-xs">
                    <tbody>
                      {signalStocks.map((code) => {
                        const isActive = currentCode === code;
                        return (
                          <tr
                            key={code}
                            onClick={() => selectStock(code)}
                            className={isActive ? "cursor-pointer border-b border-gray-800/50 bg-[#e67e22]/15 text-white" : "cursor-pointer border-b border-gray-800/50 hover:bg-[#2a2e39] text-gray-300"}
                          >
                            <td className="px-3 py-1.5 font-mono">{code}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="px-3 py-2 bg-[#1e222d] border-t border-gray-800 text-[10px] text-gray-500">
                {selectedSignalDate ? `${selectedSignalDate} | ${signalStocks.length} 只信号` : `${signalDates.length} 个交易日`}
              </div>
            </>
          )}
        </>

        {/* ====== 板块 Tab ======*/}
        {leftTab === "sector" && (
          <>
            {/* 行业/概念切换 + 排序 */}
            <div className="px-2 py-2 border-b border-gray-800/50 space-y-1.5">
              {/* 行业/概念切换 */}
              <div className="flex items-center gap-1">
                {(["industry", "concept"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setSectorType(t)}
                    className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${sectorType === t
                      ? "bg-[#26a69a] text-white"
                      : "bg-[#131722] text-gray-400 hover:text-white"
                      }`}
                  >
                    {t === "industry" ? "行业" : "概念"}
                  </button>
                ))}
                <div className="flex-1" />
                {(["percent", "change", "amount"] as const).map((key) => {
                  const labels: Record<string, string> = { percent: "涨跌幅", change: "涨跌额", amount: "成交额" };
                  const isActive = sectorStocksSort === key;
                  return (
                    <button
                      key={key}
                      onClick={() => {
                        if (isActive) {
                          setSectorStocksOrder((o) => (o === "desc" ? "asc" : "desc"));
                        } else {
                          setSectorStocksSort(key as typeof sectorStocksSort);
                          setSectorStocksOrder("desc");
                        }
                        setSectorStocksPage(1);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${isActive
                        ? "bg-[#26a69a]/20 text-[#26a69a] border border-[#26a69a]/30"
                        : "text-gray-500 hover:text-white"
                        }`}
                    >
                      {labels[key]}{isActive && (sectorStocksOrder === "desc" ? "↓" : "↑")}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 板块列表 */}
            <div className="flex-1 overflow-y-auto px-1 py-1">
              {sectorsLoading ? (
                <div className="flex items-center justify-center h-20">
                  <div className="w-4 h-4 border-2 border-gray-600 border-t-[#26a69a] rounded-full animate-spin" />
                </div>
              ) : sectors.length === 0 ? (
                <div className="text-center py-6 px-4">
                  <div className="text-gray-600 text-xs">暂无板块数据</div>
                </div>
              ) : (
                sectors.map((sector) => {
                  const isActive = activeSector?.code === sector.code;
                  const isUp = typeof sector.percent === "number" && sector.percent > 0;
                  const isDown = typeof sector.percent === "number" && sector.percent < 0;
                  return (
                    <div
                      key={sector.code}
                      className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer ${isActive
                        ? "bg-[#ef5350]/15 border border-[#ef5350]/30"
                        : "hover:bg-gray-700/30 border border-transparent"
                        }`}
                      onClick={() => {
                        setActiveSector(sector);
                        setSectorStocksPage(1);
                        // 切换到板块K线
                        setCurrentCode(sector.code);
                        setDataSourceRaw("sector");
                        // 板块只支持日线/周线/月线
                        if (!["day", "week", "month"].includes(interval)) {
                          setIntervalState("day");
                        }
                      }}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-medium truncate text-white">
                            {sector.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-gray-600">{sector.code}</span>
                          {typeof sector.price === "number" && sector.price > 0 && (
                            <span className={`text-[10px] ${isUp ? "text-red-400" : isDown ? "text-green-400" : "text-gray-400"}`}>
                              ¥{sector.price.toFixed(2)}
                            </span>
                          )}
                          {typeof sector.up_count === "number" && typeof sector.down_count === "number" && (
                            <span className="text-[10px] text-gray-500">
                              涨{sector.up_count}/跌{sector.down_count}
                            </span>
                          )}
                          {/* {sector.lead_stock && (
                                <span className="text-[10px] text-orange-400/70 truncate">
                                  领涨:{sector.lead_stock}
                                </span>
                              )} */}
                        </div>
                      </div>
                      {typeof sector.percent === "number" && (
                        <span
                          className={`text-[11px] font-medium px-1.5 py-0.5 rounded shrink-0 ${isUp
                            ? "bg-red-500/15 text-red-500"
                            : isDown
                              ? "bg-green-500/15 text-green-500"
                              : "bg-gray-500/15 text-gray-400"
                            }`}
                        >
                          {isUp ? "+" : ""}{sector.percent.toFixed(2)}%
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* 板块成分股展开面板 */}
            {activeSector && (
              <div className="border-t border-gray-700/50 mt-1 flex flex-col" style={{ maxHeight: "40vh" }}>
                <div className="flex items-center gap-1.5 px-2 py-1.5 bg-[#131722] border-b border-gray-800/50">
                  <button
                    onClick={() => setActiveSector(null)}
                    className="text-gray-500 hover:text-white transition-colors shrink-0"
                    title="关闭"
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                  <span className="text-[11px] font-medium text-white truncate">{activeSector.name}</span>
                  <span className="text-[10px] text-gray-600 shrink-0">{activeSector.code}</span>
                  <div className="flex-1" />
                  {(["percent", "change", "amount"] as const).map((key) => {
                    const labels: Record<string, string> = { percent: "涨跌幅", change: "涨跌额", amount: "成交" };
                    const isActive = sectorStocksSort === key;
                    return (
                      <button
                        key={key}
                        onClick={() => {
                          if (isActive) {
                            setSectorStocksOrder((o) => (o === "desc" ? "asc" : "desc"));
                          } else {
                            setSectorStocksSort(key as typeof sectorStocksSort);
                            setSectorStocksOrder("desc");
                          }
                          setSectorStocksPage(1);
                        }}
                        className={`px-1 py-0.5 rounded text-[9px] font-medium shrink-0 ${isActive ? "bg-[#26a69a]/20 text-[#26a69a]" : "text-gray-500 hover:text-white"
                          }`}
                      >
                        {labels[key]}{isActive && (sectorStocksOrder === "desc" ? "↓" : "↑")}
                      </button>
                    );
                  })}
                </div>

                {/* 成分股列表 */}
                <div className="flex-1 overflow-y-auto">
                  {sectorStocksLoading ? (
                    <div className="flex items-center justify-center h-16">
                      <div className="w-4 h-4 border-2 border-gray-600 border-t-[#26a69a] rounded-full animate-spin" />
                    </div>
                  ) : sectorStocks.length === 0 ? (
                    <div className="text-center py-4 px-2">
                      <div className="text-gray-600 text-[10px]">暂无成分股数据</div>
                    </div>
                  ) : (
                    <>
                      {sectorStocks.map((stock) => {
                        const isUp = typeof stock.percent === "number" && stock.percent > 0;
                        const isDown = typeof stock.percent === "number" && stock.percent < 0;
                        return (
                          <div
                            key={stock.code}
                            className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer ${currentCode === stock.code
                              ? "bg-[#ef5350]/15 border border-[#ef5350]/30"
                              : "hover:bg-gray-700/30 border border-transparent"
                              }`}
                            onClick={() => selectStock(stock.code, stock.name)}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1">
                                <span className={`text-xs font-medium truncate text-white`}>
                                  {stock.name}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-gray-600">{stock.code}</span>
                                {typeof stock.price === "number" && stock.price > 0 && (
                                  <span className={`text-[10px] ${isUp ? "text-red-400" : isDown ? "text-green-400" : "text-gray-400"}`}>
                                    ¥{stock.price.toFixed(2)}
                                  </span>
                                )}
                              </div>
                            </div>
                            {/* 涨跌幅 */}
                            {typeof stock.percent === "number" && (
                              <span
                                className={`text-[11px] font-medium px-1.5 py-0.5 rounded shrink-0 ${isUp
                                  ? "bg-red-500/15 text-red-500"
                                  : isDown
                                    ? "bg-green-500/15 text-green-500"
                                    : "bg-gray-500/15 text-gray-400"
                                  }`}
                              >
                                {isUp ? "+" : ""}{stock.percent.toFixed(2)}%
                              </span>
                            )}
                          </div>
                        );
                      })}
                      {/* 分页 */}
                      <div className="px-2 py-2 border-t border-gray-800/50">
                        <div className="flex items-center justify-between">
                          <button
                            onClick={() => setSectorStocksPage((p) => Math.max(1, p - 1))}
                            disabled={sectorStocksPage <= 1}
                            className="px-2 py-1 rounded text-xs font-medium transition-colors bg-[#131722] text-gray-400 hover:text-white disabled:text-gray-700 disabled:cursor-not-allowed border border-gray-700"
                          >
                            上一页
                          </button>
                          <span className="text-[11px] text-gray-400">
                            {sectorStocksPage}/{Math.ceil(sectorStocksTotal / sectorStocksPageSize)}
                          </span>
                          <div className="text-[11px] text-gray-400">
                            共 {sectorStocksTotal} 只
                          </div>
                          <button
                            onClick={() => setSectorStocksPage((p) => p + 1)}
                            disabled={sectorStocksPage >= Math.ceil(sectorStocksTotal / sectorStocksPageSize)}
                            className="px-2 py-1 rounded text-xs font-medium transition-colors bg-[#131722] text-gray-400 hover:text-white disabled:text-gray-700 disabled:cursor-not-allowed border border-gray-700"
                          >
                            下一页
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* ====== 右侧主区域 ====== */}
      <div className="flex-1 flex flex-col min-w-0 p-4">
        {/* 头部信息栏 */}
        <div className="flex items-start justify-between mb-2">
          {/* 左侧：名称+代码 / 价格+涨跌 */}
          <div className="flex items-start gap-6">
            {/* 名称+代码 */}
            <div className="flex flex-col">
              <span className="text-2xl font-bold" style={{ color: currentStock?.color || "white" }}>
                {priceInfo?.name || currentStock?.name || currentCode}
              </span>
              <span className="text-xs text-gray-500 mt-0.5">
                {dataSource === "sector" ? `板块 ${currentCode}` : currentCode}
              </span>
            </div>
            {/* 价格+涨跌 */}
            {priceInfo && priceInfo.price > 0 && (
              <div className="flex flex-col">
                <span className={`text-2xl font-bold ${priceInfo.change > 0 ? "text-red-500" : priceInfo.change < 0 ? "text-green-500" : "text-white"}`}>
                  ¥{priceInfo.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className={`text-sm font-medium ${priceInfo.change > 0 ? "text-red-500" : priceInfo.change < 0 ? "text-green-500" : "text-gray-400"}`}>
                    {priceInfo.change > 0 ? "+" : ""}{priceInfo.change.toFixed(2)}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${priceInfo.change > 0
                    ? "bg-red-500/15 text-red-500"
                    : priceInfo.change < 0
                      ? "bg-green-500/15 text-green-500"
                      : "bg-gray-500/15 text-gray-400"
                    }`}>
                    {priceInfo.percent > 0 ? "+" : ""}{priceInfo.percent.toFixed(2)}%
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 右侧：行情指标 + 添加按钮 */}
          <div className="flex items-start gap-3">
            {priceInfo && priceInfo.price > 0 && (
              <div className="grid grid-cols-7 gap-x-3 gap-y-0.5 text-right">
                {[
                  { label: "今开", value: priceInfo.open?.toFixed(2), color: priceInfo.open && priceInfo.open >= (priceInfo.prevClose ?? 0) ? "text-red-400" : "text-green-400" },
                  { label: "最高", value: priceInfo.high?.toFixed(2), color: "text-red-400" },
                  { label: "成交量", value: formatVolume(priceInfo.volume), color: "text-gray-300" },
                  { label: "换手率", value: priceInfo.turnoverRate !== undefined ? `${priceInfo.turnoverRate.toFixed(2)}%` : "--", color: "text-yellow-400" },
                  { label: "市盈率", value: priceInfo.peRatio !== undefined ? priceInfo.peRatio.toFixed(2) : "--", color: "text-cyan-400" },
                  { label: "流通市值", value: formatMarketCap(priceInfo.circMarketCap), color: "text-orange-400" },
                  { label: "外盘", value: priceInfo.outerVol !== undefined ? formatVolume(priceInfo.outerVol) : "--", color: "text-red-400" },
                  { label: "昨收", value: priceInfo.prevClose?.toFixed(2), color: "text-gray-300" },
                  { label: "最低", value: priceInfo.low?.toFixed(2), color: "text-green-400" },
                  { label: "成交额", value: formatAmount(priceInfo.turnoverAmount), color: "text-gray-300" },
                  { label: "振幅", value: priceInfo.amplitude !== undefined ? `${priceInfo.amplitude.toFixed(2)}%` : "--", color: "text-purple-400" },
                  { label: "市净率", value: priceInfo.pbRatio !== undefined ? priceInfo.pbRatio.toFixed(2) : "--", color: "text-cyan-400" },
                  { label: "总市值", value: formatMarketCap(priceInfo.totalMarketCap), color: "text-orange-400" },
                  { label: "内盘", value: priceInfo.innerVol !== undefined ? formatVolume(priceInfo.innerVol) : "--", color: "text-green-400" },
                ].map((item) => (
                  <div key={item.label} className="flex flex-col items-end">
                    <span className="text-[10px] text-gray-500 leading-tight">{item.label}</span>
                    <span className={`text-[11px] font-medium leading-tight ${item.color}`}>{item.value ?? "--"}</span>
                  </div>
                ))}
              </div>
            )}
            {/* 添加到自选按钮 */}
            <div className="relative shrink-0">
              <button
                onClick={() => {
                  if (showAddToGroupMenu === currentCode) {
                    setShowAddToGroupMenu(null);
                  } else {
                    setShowAddToGroupMenu(currentCode);
                  }
                }}
                className="flex items-center gap-1 px-1.5 py-1 rounded-md text-xs font-medium bg-[#26a69a]/20 text-[#26a69a] border border-[#26a69a]/30 hover:bg-[#26a69a]/30 transition-colors"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                添加
              </button>
              {showAddToGroupMenu === currentCode && (
                <div className="absolute right-0 top-full mt-1 w-36 bg-[#1e222d] border border-gray-700 rounded-md shadow-xl z-50 py-1">
                  <div className="px-2 py-1 text-[10px] text-gray-500">添加到自选组</div>
                  {groups.map((g) => {
                    const already = g.stocks.some((s) => s.code === currentCode);
                    return (
                      <button
                        key={g.id}
                        onClick={() => {
                          if (!already) {
                            const colors = ["#e74c3c", "#3498db", "#e67e22", "#9b59b6", "#f39c12", "#1abc9c", "#2ecc71"];
                            const color = colors[(g.stocks.length) % colors.length];
                            addStockToGroup(g.id, { code: currentCode, name: priceInfo?.name || currentCode, color });
                          }
                          setShowAddToGroupMenu(null);
                        }}
                        className={`w-full text-left px-2 py-1.5 text-xs transition-colors ${already ? "text-gray-600" : "text-gray-300 hover:bg-gray-700/50 hover:text-white"
                          }`}
                        disabled={already}
                      >
                        {g.name} {already && "✓"}
                      </button>
                    );
                  })}
                  {groups.length === 0 && (
                    <div className="px-2 py-1.5 text-xs text-gray-600">暂无自选组</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 工具栏 */}
        <div className="flex items-center gap-2 mb-3 flex-wrap">
          {/* 指标选择 */}
          <div className="relative">
            <button
              onClick={() => setShowIndicatorPanel(!showIndicatorPanel)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${indicators.length > 0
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
                        className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${active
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
                      onClick={() => saveIndicatorConfig("astock", indicatorConfig)}
                      className="px-2 py-0.5 text-[10px] font-medium text-white bg-[#26a69a] hover:bg-[#2bbd9e] rounded transition-colors"
                    >保存</button>
                    <button
                      onClick={() => {
                        clearIndicatorConfig("astock");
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

          {/* 周期选择 */}
          <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
            {ASTOCK_INTERVALS.map((iv) => {
              const isDisabled = (dataSource === "database" || dataSource === "sector") && ["m1", "m5", "m15", "m30", "m60"].includes(iv.value);
              return (
                <button
                  key={iv.value}
                  onClick={() => !isDisabled && setIntervalState(iv.value)}
                  className={`px-2 py-1 rounded text-xs font-medium transition-colors ${isDisabled
                    ? "text-gray-700 cursor-not-allowed"
                    : interval === iv.value
                      ? "bg-[#26a69a] text-white"
                      : "text-gray-400 hover:text-white hover:bg-gray-700"
                    }`}
                  title={isDisabled ? (dataSource === "sector" ? "板块模式不支持分钟线" : "数据库模式不支持分钟线") : undefined}
                >
                  {iv.label}
                </button>
              );
            })}
          </div>

          {/* 复权选择 */}
          <select
            title="复权类型"
            value={adjust}
            onChange={(e) => setAdjust(e.target.value)}
            className="px-2 py-1.5 rounded bg-[#1e222d] text-white border border-gray-700 text-xs focus:border-[#26a69a] outline-none"
            disabled={dataSource === "database" || dataSource === "sector"}
          >
            <option value="qfq">前复权</option>
            <option value="hfq">后复权</option>
            <option value="">不复权</option>
          </select>

          {/* 数据源选择 */}
          <div className="flex items-center gap-0.5 bg-[#1e222d] rounded-md p-0.5">
            <button
              onClick={() => setDataSource("network")}
              className={`px-2 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${dataSource === "network"
                ? "bg-[#e67e22] text-white"
                : "text-gray-400 hover:text-white hover:bg-gray-700"
                }`}
              title="从腾讯财经接口获取实时数据"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              网络
            </button>
            <button
              onClick={() => setDataSource("database")}
              className={`px-2 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${dataSource === "database"
                ? "bg-[#e67e22] text-white"
                : "text-gray-400 hover:text-white hover:bg-gray-700"
                }`}
              title="从本地SQLite数据库读取历史数据"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
              </svg>
              数据库
            </button>
            <button
              onClick={() => {
                setDataSourceRaw("sector");
                if (!["day", "week", "month"].includes(interval)) {
                  setIntervalState("day");
                }
                if (leftTab !== "sector") setLeftTab("sector");
              }}
              className={`px-2 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${dataSource === "sector"
                ? "bg-[#9b59b6] text-white"
                : "text-gray-400 hover:text-white hover:bg-gray-700"
                }`}
              title="板块K线（从东方财富获取）"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
              </svg>
              板块
            </button>
          </div>

          {/* 分时面板开关 */}
          <button
            onClick={() => {
              setShowIntradayPanel((v) => !v);
              if (showIntradayPanel) setIntradayData(null);
            }}
            className={`px-2 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${showIntradayPanel
              ? "bg-[#26a69a] text-white"
              : "text-gray-400 hover:text-white hover:bg-gray-700"
              }`}
            title="开启后点击K线柱查看当日分时"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
            分时
          </button>

          {/* 叠加品种 */}
          <div className="relative">
            <button
              onClick={() => setShowOverlaySearch(!showOverlaySearch)}
              className={`px-2 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${overlayStocks.length > 0
                ? "bg-purple-500/20 text-purple-400 border border-purple-400/30"
                : showOverlaySearch
                  ? "bg-[#26a69a] text-white"
                  : "text-gray-400 hover:text-white hover:bg-gray-700"
                }`}
              title="叠加其他品种K线到图表上"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              叠加{overlayStocks.length > 0 && `(${overlayStocks.length})`}
            </button>

            {showOverlaySearch && (
              <div className="absolute left-0 top-full mt-1 w-72 bg-[#1e222d] border border-gray-700 rounded-lg shadow-xl z-50 p-2">
                <div className="relative">
                  <svg className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input
                    type="text"
                    title="搜索叠加品种"
                    value={overlaySearchKeyword}
                    onChange={(e) => setOverlaySearchKeyword(e.target.value)}
                    placeholder="搜索股票代码或名称..."
                    className="w-full pl-8 pr-2 py-1.5 rounded-md bg-[#131722] text-white border border-gray-700 focus:border-[#26a69a] focus:outline-none text-xs placeholder-gray-600"
                    autoFocus
                  />
                </div>
                {/* 已叠加的品种列表 */}
                {overlayStocks.length > 0 && (
                  <div className="mt-2 space-y-1">
                    <div className="text-[10px] text-gray-500">已叠加品种</div>
                    {overlayStocks.map((s) => (
                      <div key={s.code} className="flex items-center gap-2 px-2 py-1 rounded bg-[#131722] text-xs">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                        <span className="text-white font-medium truncate flex-1">{s.name}</span>
                        <span className="text-gray-500 text-[10px]">{s.code}</span>
                        <button
                          onClick={() => removeOverlayStock(s.code)}
                          className="text-gray-600 hover:text-red-400 transition-colors shrink-0"
                          title="移除"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {/* 搜索结果 */}
                {overlaySearchResults.length > 0 && (
                  <div className="mt-1.5 max-h-40 overflow-y-auto border-t border-gray-700/50 pt-1.5">
                    {overlaySearchResults
                      .filter((item) => item.code !== currentCode && !overlayStocks.some((s) => s.code === item.code))
                      .map((item) => (
                        <button
                          key={item.code}
                          onClick={() => addOverlayStock(item)}
                          className="w-full text-left px-2 py-1.5 text-xs hover:bg-gray-700/50 rounded transition-colors flex items-center justify-between"
                        >
                          <span className="text-white">{item.name}</span>
                          <span className="text-gray-500 text-[10px]">{item.code}</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 已叠加品种标签 */}
          {overlayStocks.map((s) => (
            <div
              key={s.code}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium border"
              style={{
                backgroundColor: s.color + "15",
                borderColor: s.color + "40",
                color: s.color,
              }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: s.color }} />
              {s.name.length > 4 ? s.name.slice(0, 4) + ".." : s.name}
              <button
                onClick={() => removeOverlayStock(s.code)}
                className="ml-0.5 hover:text-red-400 transition-colors"
                title={`移除${s.name}`}
              >
                <svg className="w-2.5 h-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          ))}
        </div>

        {/* 图表区域：K线 + 分时面板 */}
        <div className="relative rounded-lg overflow-hidden shadow-xl border border-gray-800 flex-1 min-h-0" id="astock-chart-container">
          <AStockChart
            code={currentCode}
            interval={interval}
            adjust={adjust}
            dataSource={dataSource}
            indicators={indicators}
            indicatorConfig={indicatorConfig}
            onPriceUpdate={setPriceInfo}
            onCandleClick={handleCandleClick}
            overlayStocks={overlayStocks}
            className="w-full h-full"
          />

          {/* 右下角分时面板 */}
          {showIntradayPanel && intradayData && (
            <div className="absolute bottom-2 right-2 w-[420px] h-[300px] bg-[#1a1e29]/98 border border-gray-600 rounded-lg shadow-2xl backdrop-blur-md overflow-hidden z-20">
              {/* 面板头部 */}
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-gray-700/50 bg-[#131722]">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-white">{intradayData.date}</span>
                  <span className="text-xs text-gray-500">{intradayData.code}</span>
                  {intradayData.candleData && (
                    <span className={`text-xs font-medium ${intradayData.candleData.close >= intradayData.candleData.open
                      ? "text-red-400" : "text-green-400"
                      }`}>
                      开{intradayData.candleData.open.toFixed(2)}
                      {" "}
                      高{intradayData.candleData.high.toFixed(2)}
                      {" "}
                      低{intradayData.candleData.low.toFixed(2)}
                      {" "}
                      收{intradayData.candleData.close.toFixed(2)}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => setIntradayData(null)}
                  className="w-5 h-5 flex items-center justify-center rounded text-gray-400 hover:text-white hover:bg-red-500/20 transition-colors"
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              {/* 分时图 */}
              <div className="h-[calc(100%-30px)]">
                <IntradayChart
                  code={intradayData.code}
                  date={intradayData.date}
                  className="w-full h-full"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
