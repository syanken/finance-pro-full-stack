"""
CoinBot 后端配置文件
"""

import os

# ==================== Binance 交易所配置 ====================

class BinanceConfig:
    """Binance 交易所相关配置"""
    
    # ===== 现货 (Spot) =====
    # WebSocket 基础地址 (K线数据流)
    TESTNET_WS_URL = "wss://stream.testnet.binance.vision/ws"
    MAINNET_WS_URL = "wss://stream.binance.com:9443/ws"
    
    # REST API 基础地址
    TESTNET_REST_URL = "https://testnet.binance.vision/api/v3"
    MAINNET_REST_URL = "https://api.binance.com/api/v3"
    
    # ===== 合约 (Futures / USDT-M Perpetual) =====
    # 注意: Binance 合约 WS 有路由端点 /public /market /private
    # K线(markPrice等)属于 /market 类型, 需要 /market/ws/ 路径
    TESTNET_FUTURES_WS_URL = "wss://stream.binancefuture.com/market"
    MAINNET_FUTURES_WS_URL = "wss://fstream.binance.com/market"
    
    TESTNET_FUTURES_REST_URL = "https://testnet.binancefuture.com/fapi/v1"
    MAINNET_FUTURES_REST_URL = "https://fapi.binance.com/fapi/v1"
    
    # 当前网络 (testnet / mainnet)
    ws_network = "mainnet"
    
    # Mainnet 代理 (访问正式网需要代理, 从环境变量读取)
    # 格式: http://127.0.0.1:7890 或 socks5://127.0.0.1:7890
    MAINNET_PROXY = os.getenv("BINANCE_MAINNET_PROXY", "")
    
    @classmethod
    def get_ws_url(cls, market: str = "spot") -> str:
        if market == "futures":
            return cls.TESTNET_FUTURES_WS_URL if cls.ws_network == "testnet" else cls.MAINNET_FUTURES_WS_URL
        return cls.TESTNET_WS_URL if cls.ws_network == "testnet" else cls.MAINNET_WS_URL
    
    @classmethod
    def get_rest_url(cls, market: str = "spot") -> str:
        if market == "futures":
            return cls.TESTNET_FUTURES_REST_URL if cls.ws_network == "testnet" else cls.MAINNET_FUTURES_REST_URL
        return cls.TESTNET_REST_URL if cls.ws_network == "testnet" else cls.MAINNET_REST_URL
    
    @classmethod
    def get_ws_proxy(cls) -> str:
        """获取当前网络的代理设置 (仅 mainnet 需要)"""
        if cls.ws_network == "mainnet" and cls.MAINNET_PROXY:
            return cls.MAINNET_PROXY
        return ""
    
    @classmethod
    def get_rest_proxies(cls) -> dict:
        """获取 requests 库使用的代理字典 (仅 mainnet 需要)"""
        if cls.ws_network == "mainnet" and cls.MAINNET_PROXY:
            return {"http": cls.MAINNET_PROXY, "https": cls.MAINNET_PROXY}
        return {}
    
    # K线间隔
    KLINE_INTERVAL = "1m"
    
    # 默认获取的历史K线数量
    DEFAULT_KLINE_LIMIT = 100
    # 最大允许的K线数量
    MAX_KLINE_LIMIT = 1000

    # API Key (从环境变量加载，需在 .env 中配置)
    API_KEY = os.getenv("BINANCE_API_KEY", "")
    SECRET_KEY = os.getenv("BINANCE_SECRET_KEY", "")


# ==================== 支持的交易对配置 ====================

SUPPORTED_SYMBOLS = {
    "BTCUSDT": {"name": "Bitcoin", "color": "#F7931A"},
    "ETHUSDT": {"name": "Ethereum", "color": "#627EEA"},
    "BNBUSDT": {"name": "BNB", "color": "#F3BA2F"},
    "XRPUSDT": {"name": "Ripple", "color": "#23292F"},
    "ADAUSDT": {"name": "Cardano", "color": "#0033AD"},
    "DOGEUSDT": {"name": "Dogecoin", "color": "#C2A633"},
    "SOLUSDT": {"name": "Solana", "color": "#9945FF"},
    "MATICUSDT": {"name": "Polygon", "color": "#8247E5"},
    "LTCUSDT": {"name": "Litecoin", "color": "#BFBBBB"},
    "DOTUSDT": {"name": "Polkadot", "color": "#E6007A"},
}


# ==================== iTick API 配置 ====================

ITICK_BASE_URL = "https://api0.itick.org"


# ==================== Tushare API 配置 ====================

class TushareConfig:
    """Tushare 金融数据接口配置"""
    API_TOKEN = os.getenv("TUSHARE_API_TOKEN", "")
