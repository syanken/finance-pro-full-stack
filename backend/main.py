import os
import json
import time
import hmac
import hashlib
import asyncio
import requests
import uuid
from typing import Optional, Dict, Any, Union, List
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Query, Body, Request
from fastapi.responses import HTMLResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import baostock as bs
import tushare as ts
import sqlite3
import threading
import pandas as pd
import math
# 先加载环境变量，再导入配置（config.py 在模块级别读取 os.getenv）
load_dotenv()


class BaoStockManager:
    """管理 baostock 登录/登出生命周期：空闲超时自动登出，下次请求时重新登录"""

    TIMEOUT = 600  # 空闲超时秒数（10分钟无请求则登出）

    def __init__(self):
        self._lock = threading.Lock()
        self._logged_in = False
        self._timer: threading.Timer | None = None

    def _reset_timer(self):
        """重置空闲计时器"""
        if self._timer is not None:
            self._timer.cancel()
        self._timer = threading.Timer(self.TIMEOUT, self._do_logout)
        self._timer.daemon = True
        self._timer.start()

    def _do_logout(self):
        """超时回调：登出 baostock"""
        with self._lock:
            if self._logged_in:
                try:
                    bs.logout()
                except Exception:
                    pass
                self._logged_in = False
                self._timer = None

    def ensure_login(self):
        """确保 baostock 已登录，未登录则登录；无论是否刚登录都重置计时器"""
        with self._lock:
            if not self._logged_in:
                lg = bs.login()
                if lg.error_code != "0":
                    raise RuntimeError(f"baostock login failed: {lg.error_msg}")
                self._logged_in = True
            self._reset_timer()

    def logout(self):
        """手动登出"""
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if self._logged_in:
                try:
                    bs.logout()
                except Exception:
                    pass
                self._logged_in = False


_bsmgr = BaoStockManager()

# 导入配置文件
from config import BinanceConfig, SUPPORTED_SYMBOLS, ITICK_BASE_URL

# ==================== FastAPI 应用实例 ====================

app = FastAPI(title="CoinBot API", version="1.0.0")

# 添加CORS中间件 (允许前端跨域访问)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],           # 开发阶段允许所有来源，生产环境应限制为具体域名
    allow_credentials=True,
    allow_methods=["*"],            # 允许所有HTTP方法
    allow_headers=["*"],            # 允许所有请求头
)

# 托管前端静态资源（JS/CSS/图片等，需要先 cd frontend && npm run build）
FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "static")
if os.path.isdir(FRONTEND_DIR):
    # 只挂载 _next 子路径，避免拦截 / 下的 API 路由
    app.mount("/_next", StaticFiles(directory=os.path.join(FRONTEND_DIR, "_next")), name="next_static")
    # 根目录下的静态文件用单独路由
    for _root_file in ["favicon.ico", "file.svg", "globe.svg", "next.svg"]:
        _fp = os.path.join(FRONTEND_DIR, _root_file)
        if os.path.isfile(_fp):
            _fname = _root_file
            app.get(f"/{_fname}")(lambda fp=_fp: FileResponse(fp))



# ==================== 启动时确保数据库索引 ====================

def _ensure_stock_db_index():
    """后台线程：确保 stock_daily 表有 (stock_code, date) 联合索引"""
    import threading

    def _create_index():
        for path in [
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "Trade", "stock.db"),
            r"D:\PycharmProjects\Trade\stock.db",
        ]:
            if os.path.exists(path):
                try:
                    _conn = sqlite3.connect(path)
                    _conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_stock_daily_code_date "
                        "ON stock_daily(stock_code, date)"
                    )
                    _conn.commit()
                    _conn.close()
                    print(f"[startup] stock_daily 索引已就绪: {path}")
                except Exception as e:
                    print(f"[startup] 创建 stock_daily 索引失败: {e}")
                return
        print("[startup] stock.db 未找到，跳过索引创建")

    threading.Thread(target=_create_index, daemon=True).start()


_ensure_stock_db_index()


# ==================== Binance 错误码处理 ====================

# HTTP 状态码 -> 中文描述
BINANCE_HTTP_ERRORS: dict[int, str] = {
    400: "请求参数错误",
    401: "未授权 - API Key 无效或缺失",
    403: "禁止访问 - WAF规则违反、IP被限制或频率超限",
    404: "资源未找到",
    409: "订单替换部分成功",
    418: "IP已被自动封禁",
    429: "请求过于频繁",
    500: "Binance内部服务器错误",
    502: "Binance网关错误",
    503: "Binance服务暂时不可用",
    504: "Binance网关超时",
}

# Binance 业务错误码 -> { msg: 中文描述, tip: 处理建议, category: 分类 }
BINANCE_ERROR_CODES: dict[int, dict] = {
    # ===== 10xx - 服务器或网络问题 =====
    -1000: {"msg": "未知错误", "tip": "Binance内部异常，请重试", "cat": "server"},
    -1001: {"msg": "连接断开", "tip": "内部错误，通常重试即可", "cat": "server"},
    -1002: {"msg": "未授权", "tip": "请检查API Key权限", "cat": "auth"},
    -1003: {"msg": "请求过多", "tip": "排队请求过多或权重超限，请使用WebSocket避免轮询", "cat": "rate_limit"},
    -1006: {"msg": "非常规响应", "tip": "收到异常格式响应，下单状态未知，请查询确认", "cat": "server"},
    -1007: {"msg": "超时", "tip": "后端服务超时，下单状态未知，请查询确认", "cat": "server"},
    -1008: {"msg": "服务器繁忙", "tip": "现货服务器过载，请几分钟后重试", "cat": "server"},
    -1013: {"msg": "消息无效", "tip": "请求被拒绝，可能是过滤器或下单失败", "cat": "server"},
    -1014: {"msg": "不支持的订单参数组合", "tip": "订单参数组合不合法", "cat": "order"},
    -1015: {"msg": "订单太多", "tip": "下单/撤单过于频繁", "cat": "rate_limit"},
    -1016: {"msg": "服务器下线", "tip": "服务器已下线", "cat": "server"},
    -1020: {"msg": "不支持的操作", "tip": "", "cat": "server"},
    -1021: {"msg": "时间同步问题", "tip": "时延过大，请改善网络或增大recvWindow；或客户端时间偏移过大", "cat": "server"},
    -1022: {"msg": "签名不正确", "tip": "请求签名与服务端计算不一致，通常因API Secret错误", "cat": "auth"},
    -1033: {"msg": "Comp ID正在使用", "tip": "同一账户不允许并发使用相同SenderCompId", "cat": "server"},
    -1034: {"msg": "连接太多", "tip": "并发连接数或连接尝试次数超限", "cat": "rate_limit"},
    # ===== 11xx - 请求内容中的问题 =====
    -1100: {"msg": "非法字符", "tip": "参数中包含非法字符", "cat": "param"},
    -1101: {"msg": "参数太多", "tip": "发送的参数过多或有重复值", "cat": "param"},
    -1102: {"msg": "缺少必须参数", "tip": "必填参数未发送、为空或格式错误", "cat": "param"},
    -1103: {"msg": "无法识别的参数", "tip": "发送了未知参数", "cat": "param"},
    -1104: {"msg": "冗余参数", "tip": "部分参数未被读取", "cat": "param"},
    -1105: {"msg": "空参数", "tip": "参数仅有名称没有值", "cat": "param"},
    -1106: {"msg": "非必需参数", "tip": "发送了不需要的参数", "cat": "param"},
    -1108: {"msg": "参数溢出", "tip": "参数值溢出", "cat": "param"},
    -1111: {"msg": "精度过高", "tip": "参数小数位数超出限制", "cat": "param"},
    -1112: {"msg": "空白的orderbook", "tip": "该交易对当前无挂单", "cat": "order"},
    -1114: {"msg": "错误地发送了不需要的TIF参数", "tip": "该订单类型不需要timeInForce", "cat": "param"},
    -1115: {"msg": "无效的TIF参数", "tip": "timeInForce值不合法", "cat": "param"},
    -1116: {"msg": "无效的订单类型", "tip": "orderType值不合法", "cat": "param"},
    -1117: {"msg": "无效的订单方向", "tip": "side必须为BUY或SELL", "cat": "param"},
    -1118: {"msg": "空白的newClientOrderId", "tip": "自定义订单ID为空", "cat": "param"},
    -1119: {"msg": "空白的originalClientOrderId", "tip": "原始自定义订单ID为空", "cat": "param"},
    -1120: {"msg": "无效的间隔(interval)", "tip": "K线间隔参数不合法", "cat": "param"},
    -1121: {"msg": "无效的交易对", "tip": "symbol不存在", "cat": "param"},
    -1122: {"msg": "无效的交易对状态", "tip": "交易对状态不符合要求", "cat": "param"},
    -1125: {"msg": "无效的listenKey", "tip": "listenKey不存在", "cat": "param"},
    -1127: {"msg": "查询间隔过长", "tip": "startTime与endTime间隔超限", "cat": "param"},
    -1128: {"msg": "无效的可选参数组合", "tip": "可选参数组合不合法", "cat": "param"},
    -1130: {"msg": "无效参数(值)", "tip": "参数值不合法", "cat": "param"},
    -1134: {"msg": "strategyType不符合需求", "tip": "strategyType值必须>=1000000", "cat": "param"},
    -1135: {"msg": "无效的JSON", "tip": "JSON格式错误", "cat": "param"},
    -1139: {"msg": "无效的Ticker类型", "tip": "ticker类型参数不合法", "cat": "param"},
    -1145: {"msg": "无效的取消限制", "tip": "cancelRestrictions必须为ONLY_NEW或ONLY_PARTIALLY_FILLED", "cat": "param"},
    -1151: {"msg": "重复的交易对", "tip": "列表中存在重复symbol", "cat": "param"},
    # ===== 20xx - 撮合引擎 / 订单问题 =====
    -2010: {"msg": "新订单被拒绝", "tip": "订单被撮合引擎拒绝", "cat": "order"},
    -2011: {"msg": "撤销订单被拒绝", "tip": "撤单被拒绝", "cat": "order"},
    -2013: {"msg": "不存在的订单", "tip": "订单不存在", "cat": "order"},
    -2014: {"msg": "API Key格式无效", "tip": "API-key格式不正确", "cat": "auth"},
    -2015: {"msg": "API Key权限不足", "tip": "API-key不存在、IP不在白名单或对应权限未开放", "cat": "auth"},
    -2016: {"msg": "非交易窗口", "tip": "该交易对无交易窗口", "cat": "order"},
    -2021: {"msg": "cancelReplace部分失败", "tip": "撤单或下单部分失败", "cat": "order"},
    -2022: {"msg": "cancelReplace失败", "tip": "撤单和下单都失败", "cat": "order"},
    -2026: {"msg": "交易已归档", "tip": "订单90天前已取消或过期并被归档", "cat": "order"},
    -2035: {"msg": "有效的订阅", "tip": "User Data Stream订阅已激活", "cat": "server"},
    -2036: {"msg": "非有效的订阅", "tip": "User Data Stream订阅未激活", "cat": "server"},
    -2039: {"msg": "ClientOrderId无效", "tip": "自定义订单ID与订单ID不匹配", "cat": "param"},
}

# 撮合引擎错误消息 -> 中文映射 (msg字段匹配)
BINANCE_MATCH_ENGINE_ERRORS: dict[str, str] = {
    "Unknown order sent.": "找不到订单",
    "Duplicate order sent.": "自定义订单号重复",
    "Market is closed.": "该交易对交易已关闭",
    "Account has insufficient balance for requested action.": "账户余额不足",
    "Market orders are not supported for this symbol.": "该交易对不支持市价单",
    "Iceberg orders are not supported for this symbol.": "该交易对不支持冰山订单",
    "Stop loss orders are not supported for this symbol.": "该交易对不支持止损单",
    "Stop loss limit orders are not supported for this symbol.": "该交易对不支持止损限价单",
    "Take profit orders are not supported for this symbol.": "该交易对不支持止盈单",
    "Take profit limit orders are not supported for this symbol.": "该交易对不支持止盈限价单",
    "Order amend is not supported for this symbol.": "该交易对不支持修改订单",
    "Price * QTY is zero or less.": "订单金额必须大于0",
    "IcebergQty exceeds QTY.": "冰山小单数量不能超过总数量",
    "This action is disabled on this account.": "该账户已禁用此操作，请联系客服",
    "This account may not place or cancel orders.": "该账户已被禁用交易操作",
    "Unsupported order combination": "订单参数组合不支持",
    "Order would trigger immediately.": "止盈/止损单触发价设置不当，当前行情即可触发",
    "Cancel order is invalid. Check origClOrdId and orderId.": "撤单必须提供origClOrdId或orderId",
    "Order would immediately match and take.": "LIMIT_MAKER订单会立即成交，请调整价格",
    "The relationship of the prices for the orders is not correct.": "OCO订单价格关系不正确",
    "OCO orders are not supported for this symbol": "该交易对不支持OCO订单",
    "Quote order qty market orders are not support for this symbol.": "该交易对市价单不支持quoteOrderQty",
    "Trailing stop orders are not supported for this symbol.": "该交易对不支持追踪止损(trailingDelta)",
    "Order cancel-replace is not supported for this symbol.": "该交易对不支持cancelReplace",
    "This symbol is not permitted for this account.": "账户与交易对权限不一致",
    "This symbol is restricted for this account.": "账户无权在此交易对交易",
    "Order was not canceled due to cancel restrictions.": "cancelRestrictions与订单状态不匹配",
    "Rest API trading is not enabled.": "服务器未启用REST API交易",
    "WebSocket API trading is not enabled.": "服务器未启用WebSocket API交易",
    "Order book liquidity is less than LOT_SIZE filter minimum quantity.": "订单簿流动性不足(LOT_SIZE)",
    "Order book liquidity is less than MARKET_LOT_SIZE filter minimum quantity.": "订单簿流动性不足(MARKET_LOT_SIZE)",
    "Order book liquidity is less than symbol minimum quantity.": "订单簿无订单，无法市价买入",
    "Order amend (quantity increase) is not supported.": "修改订单数量只能减少不能增加",
    "The requested action would change no state; rejecting.": "请求不会改变现状，已拒绝",
    "Pegged orders are not supported for this symbol.": "该交易对不支持挂钩订单",
}

# 过滤器失败消息 -> 中文映射
BINANCE_FILTER_ERRORS: dict[str, str] = {
    "PRICE_FILTER": "价格不符合过滤器规则（超出上下限或步进间隔）",
    "PERCENT_PRICE": "价格相对均价变动超限",
    "LOT_SIZE": "数量不符合过滤器规则（超出上下限或步进间隔）",
    "MIN_NOTIONAL": "订单金额(price×quantity)低于最小值",
    "NOTIONAL": "订单金额不在允许范围内",
    "ICEBERG_PARTS": "冰山订单分割次数超限",
    "MARKET_LOT_SIZE": "市价单数量不符合过滤器规则",
    "MAX_POSITION": "账户仓位已达上限",
    "MAX_NUM_ORDERS": "该交易对挂单数超限",
    "MAX_NUM_ALGO_ORDERS": "该交易对止盈/止损挂单数超限",
    "MAX_NUM_ICEBERG_ORDERS": "该交易对冰山订单数超限",
    "MAX_NUM_ORDER_AMENDS": "该订单修改次数超限",
    "MAX_NUM_ORDER_LISTS": "该交易对订单列表数超限",
    "TRAILING_DELTA": "trailingDelta不在允许范围内",
    "EXCHANGE_MAX_NUM_ORDERS": "交易所未结订单总数超限",
    "EXCHANGE_MAX_NUM_ALGO_ORDERS": "交易所止盈/止损订单总数超限",
    "EXCHANGE_MAX_NUM_ICEBERG_ORDERS": "交易所冰山订单总数超限",
    "EXCHANGE_MAX_NUM_ORDER_LISTS": "交易所订单列表总数超限",
}


def _translate_binance_error(code: int, msg: str) -> str:
    """
    将 Binance 业务错误码+消息翻译为中文友好提示
    返回: 中文错误描述 + 处理建议
    """
    parts = []

    # 1. 匹配错误码
    code_info = BINANCE_ERROR_CODES.get(code)
    if code_info:
        parts.append(code_info["msg"])
        if code_info.get("tip"):
            parts.append(code_info["tip"])
    else:
        parts.append(f"错误码 {code}")

    # 2. 尝试翻译原始英文消息
    translated_msg = None

    # 匹配撮合引擎消息
    if msg in BINANCE_MATCH_ENGINE_ERRORS:
        translated_msg = BINANCE_MATCH_ENGINE_ERRORS[msg]
    else:
        # 匹配过滤器失败 "Filter failure: XXX"
        if msg.startswith("Filter failure:"):
            filter_name = msg.replace("Filter failure:", "").strip()
            translated_msg = BINANCE_FILTER_ERRORS.get(filter_name)
            if not translated_msg:
                translated_msg = f"过滤器失败: {filter_name}"
        # 匹配缺少必须参数 "Mandatory parameter '%s' was not sent..."
        elif "was not sent, was empty/null, or malformed" in msg:
            param_name = msg.split("'")[1] if "'" in msg else msg
            translated_msg = f"必填参数 '{param_name}' 缺失或格式错误"
        elif "has too much precision" in msg:
            param_name = msg.split("'")[1] if "'" in msg else msg
            translated_msg = f"参数 '{param_name}' 精度过高"
        elif "Invalid data sent for a parameter" in msg:
            param_name = msg.split("'")[1] if "'" in msg else msg
            translated_msg = f"参数 '{param_name}' 值不合法"
        elif "Parameter" in msg and "was empty" in msg:
            translated_msg = msg.replace("Parameter", "参数").replace("was empty", "为空")
        elif "Illegal characters" in msg:
            translated_msg = "参数中包含非法字符"

    if translated_msg:
        parts.append(translated_msg)

    return " | ".join(parts)


def handle_binance_response(response: requests.Response, context: str = "") -> dict:
    """
    统一处理 Binance REST API 返回码
    返回格式: {
        success: bool,
        error: str|None,           # 用户友好的中文错误描述
        error_code: int|None,      # Binance 业务错误码
        error_raw: str|None,       # 原始英文错误消息
        status_code: int,
        retry_after: float|None,
        is_server_error: bool,     # 5xx时为True，表示执行状态未知
    }
    """
    status_code = response.status_code
    ctx = f"[{context}] " if context else ""

    # 2xx 成功
    if 200 <= status_code < 300:
        return {
            "success": True, "error": None, "error_code": None, "error_raw": None,
            "status_code": status_code, "retry_after": None, "is_server_error": False,
        }

    # 尝试从响应体提取 Binance 业务错误详情
    binance_code = None
    binance_msg = None
    try:
        body = response.json()
        binance_code = body.get("code")
        binance_msg = body.get("msg", "")
    except Exception:
        pass

    # 4xx 客户端错误
    if 400 <= status_code < 500:
        http_desc = BINANCE_HTTP_ERRORS.get(status_code, f"客户端错误 (HTTP {status_code})")

        # 构建 用户友好的错误消息
        if binance_code is not None and binance_msg is not None:
            user_error = _translate_binance_error(binance_code, binance_msg)
        else:
            user_error = http_desc

        # 限流特殊处理
        if status_code in (429, 418):
            retry_after = _extract_retry_after(response)
            if retry_after is not None:
                print(f"{ctx}⚠️ 触发限流 (HTTP {status_code}), 等待 {retry_after:.0f}s")
            else:
                retry_after = 60.0 if status_code == 418 else 10.0
                print(f"{ctx}⚠️ 触发限流 (HTTP {status_code}), 使用默认等待时间")
            return {
                "success": False, "error": user_error, "error_code": binance_code,
                "error_raw": binance_msg, "status_code": status_code,
                "retry_after": retry_after, "is_server_error": False,
            }

        print(f"{ctx}❌ Binance 返回 HTTP {status_code}: [{binance_code}] {binance_msg}")
        return {
            "success": False, "error": user_error, "error_code": binance_code,
            "error_raw": binance_msg, "status_code": status_code,
            "retry_after": None, "is_server_error": False,
        }

    # 5xx 服务端错误
    if 500 <= status_code < 600:
        error_msg = BINANCE_HTTP_ERRORS.get(status_code, f"Binance服务端错误 (HTTP {status_code})")
        print(f"{ctx}⚠️ Binance 服务端错误 (HTTP {status_code}): {error_msg} — 执行状态未知，请勿视为失败!")
        return {
            "success": False, "error": error_msg, "error_code": binance_code,
            "error_raw": binance_msg, "status_code": status_code,
            "retry_after": 5.0, "is_server_error": True,
        }

    return {
        "success": False, "error": f"未知HTTP状态码: {status_code}",
        "error_code": None, "error_raw": None,
        "status_code": status_code, "retry_after": None, "is_server_error": False,
    }


def _extract_retry_after(response: requests.Response) -> Optional[float]:
    """从响应头提取 Retry-After 值"""
    # 优先检查 Retry-After 头
    retry_header = response.headers.get("Retry-After")
    if retry_header:
        try:
            return float(retry_header)
        except ValueError:
            pass

    # 其次检查 X-Mbx-Used-Weight / X-Mbx-Order-COUNT 等限流相关头
    # 如果权重接近上限，计算等待时间
    used_weight = response.headers.get("X-Mbx-Used-Weight")
    if used_weight:
        try:
            weight = int(used_weight)
            # 测试网每分钟1200权重，如果超过900就等久一点
            if weight > 900:
                return max(30.0, weight * 0.05)
        except ValueError:
            pass
    return None


async def wait_on_rate_limit(retry_after: Optional[float], context: str = ""):
    """根据限流信息进行等待"""
    if retry_after is None or retry_after <= 0:
        return
    ctx = f"[{context}] " if context else ""
    print(f"{ctx}⏳ 等待 {retry_after:.1f}s 后重试...")
    await asyncio.sleep(retry_after)


# WebSocket 错误码映射
WS_CLOSE_CODES: dict[int, str] = {
    1000: "正常关闭",
    1001: "端点离开",
    1002: "协议错误",
    1003: "不支持的数据类型",
    1006: "连接异常关闭",
    1007: "无效负载数据格式",
    1008: "策略违反",
    1009: "消息过大",
    1010: "必需扩展未协商",
    1011: "服务器遇到意外情况",
    1012: "服务重启中",
    1013: "临时不可用",
    1014: "网关代理问题",
    1015: "TLS握手失败",
    # Binance 自定义
    4000: "内部错误",
    4001: "认证失败 (Auth Failed)",
    4002: "JSON解析错误",
    4003: "参数过多",
    4004: "无效API Key",
    4005: "无效签名",
    4006: "无效事件类型",
    4007: "无效 listen key",
    4008: "连接闲置过久断开 (Reconnect Required)",
    4009: "无效请求",
    4900: "响应数据格式异常",
}


def get_ws_error_message(code: int) -> str:
    """获取 WebSocket 关闭码的描述"""
    base = WS_CLOSE_CODES.get(code, "未知关闭码")
    # 分类提示
    if 4000 <= code < 5000:
        category = "[Binance]"
    elif 1000 <= code < 2000:
        category = "[RFC6455]"
    else:
        category = "[Unknown]"
    return f"{category} {base} (code={code})"


# ==================== Binance 签名请求工具 ====================

def _build_signed_url(endpoint: str, params: Optional[Dict[str, Any]] = None) -> tuple[str, dict]:
    """
    构建带签名的完整请求 URL 和 headers
    手动拼接查询字符串，确保签名与实际发送的 query string 完全一致
    """
    if params is None:
        params = {}

    params["timestamp"] = int(time.time() * 1000)

    # 手动构建查询字符串（保持插入顺序，不排序）
    query_string = "&".join(f"{k}={v}" for k, v in params.items())

    # 用同样的查询字符串生成签名
    signature = hmac.new(
        BinanceConfig.SECRET_KEY.encode("utf-8"),
        query_string.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    url = f"{BinanceConfig.get_rest_url()}/{endpoint}?{query_string}&signature={signature}"
    headers = {"X-MBX-APIKEY": BinanceConfig.API_KEY}

    return url, headers


def binance_signed_get(endpoint: str, params: Optional[Dict[str, Any]] = None) -> dict:
    """
    发送需要签名的 Binance API GET 请求
    自动添加 timestamp + signature 参数
    """
    url, headers = _build_signed_url(endpoint, params)

    try:
        response = requests.get(url, headers=headers, timeout=15, proxies=BinanceConfig.get_rest_proxies())
        result = handle_binance_response(response, context=f"signed:{endpoint}")

        if not result["success"]:
            return {
                "success": False,
                "error": result["error"],
                "error_code": result.get("error_code"),
                "error_raw": result.get("error_raw"),
                "status_code": result["status_code"],
                "is_server_error": result.get("is_server_error", False),
            }

        return {
            "success": True,
            "data": response.json(),
        }

    except requests.exceptions.Timeout:
        return {"success": False, "error": "Binance API请求超时 (15s)", "error_code": -1007, "status_code": 408}
    except requests.exceptions.ConnectionError as e:
        return {"success": False, "error": f"无法连接到Binance: {str(e)}", "error_code": -1001, "status_code": 503}
    except json.JSONDecodeError as e:
        return {"success": False, "error": f"响应解析失败: {str(e)}", "error_code": None}
    except Exception as e:
        return {"success": False, "error": f"未知错误: {str(e)}", "error_code": -1000}


def binance_signed_post(endpoint: str, params: Optional[Dict[str, Any]] = None) -> dict:
    """
    发送需要签名的 Binance API POST 请求
    自动添加 timestamp + signature 参数
    """
    url, headers = _build_signed_url(endpoint, params)

    try:
        response = requests.post(url, headers=headers, timeout=15)
        result = handle_binance_response(response, context=f"signed-post:{endpoint}")

        if not result["success"]:
            return {
                "success": False,
                "error": result["error"],
                "error_code": result.get("error_code"),
                "error_raw": result.get("error_raw"),
                "status_code": result["status_code"],
                "is_server_error": result.get("is_server_error", False),
            }

        return {
            "success": True,
            "data": response.json(),
        }

    except requests.exceptions.Timeout:
        return {"success": False, "error": "Binance API请求超时 (15s)", "error_code": -1007, "status_code": 408}
    except requests.exceptions.ConnectionError as e:
        return {"success": False, "error": f"无法连接到Binance: {str(e)}", "error_code": -1001, "status_code": 503}
    except json.JSONDecodeError as e:
        return {"success": False, "error": f"响应解析失败: {str(e)}", "error_code": None}
    except Exception as e:
        return {"success": False, "error": f"未知错误: {str(e)}", "error_code": -1000}


def binance_signed_delete(endpoint: str, params: Optional[Dict[str, Any]] = None) -> dict:
    """
    发送需要签名的 Binance API DELETE 请求
    自动添加 timestamp + signature 参数
    """
    url, headers = _build_signed_url(endpoint, params)

    try:
        response = requests.delete(url, headers=headers, timeout=15)
        result = handle_binance_response(response, context=f"signed-delete:{endpoint}")

        if not result["success"]:
            return {
                "success": False,
                "error": result["error"],
                "error_code": result.get("error_code"),
                "error_raw": result.get("error_raw"),
                "status_code": result["status_code"],
                "is_server_error": result.get("is_server_error", False),
            }

        return {
            "success": True,
            "data": response.json(),
        }

    except requests.exceptions.Timeout:
        return {"success": False, "error": "Binance API请求超时 (15s)", "error_code": -1007, "status_code": 408}
    except requests.exceptions.ConnectionError as e:
        return {"success": False, "error": f"无法连接到Binance: {str(e)}", "error_code": -1001, "status_code": 503}
    except json.JSONDecodeError as e:
        return {"success": False, "error": f"响应解析失败: {str(e)}", "error_code": None}
    except Exception as e:
        return {"success": False, "error": f"未知错误: {str(e)}", "error_code": -1000}


# ==================== 网络配置接口 ====================

@app.get("/config/ws-network")
def get_ws_network():
    """获取当前 WSS 网络"""
    return {"success": True, "network": BinanceConfig.ws_network}

@app.post("/config/ws-network")
def set_ws_network(network: str = Query(..., description="网络类型: testnet / mainnet")):
    """切换 WSS 网络"""
    if network not in ("testnet", "mainnet"):
        return {"success": False, "error": "network 必须为 testnet 或 mainnet"}
    BinanceConfig.ws_network = network
    print(f"[Config] WSS 网络已切换为: {network} ({BinanceConfig.get_ws_url()})")
    return {"success": True, "network": network}


# ==================== 账户相关接口 ====================

@app.get("/account/info")
def get_account_info(omit_zero: bool = Query(False, alias="omitZeroBalances")):
    """
    获取账户信息 (USER_DATA)
    GET /api/v3/account
    """
    params: Dict[str, Any] = {}
    if omit_zero:
        params["omitZeroBalances"] = "true"

    result = binance_signed_get("account", params)
    if not result["success"]:
        return result

    data = result["data"]
    # 格式化余额
    balances_raw = data.get("balances", [])
    non_zero_balances = [b for b in balances_raw
                         if float(b.get("free", 0)) > 0 or float(b.get("locked", 0)) > 0]

    return {
        "success": True,
        "data": {
            "makerCommission": data.get("makerCommission"),
            "takerCommission": data.get("takerCommission"),
            "commissionRates": data.get("commissionRates"),
            "canTrade": data.get("canTrade"),
            "canWithdraw": data.get("canWithdraw"),
            "canDeposit": data.get("canDeposit"),
            "accountType": data.get("accountType"),
            "permissions": data.get("permissions", []),
            "uid": data.get("uid"),
            "updateTime": data.get("updateTime"),
            "balances": non_zero_balances if omit_zero else balances_raw,
            "totalAssets": len(non_zero_balances),
        },
    }


@app.get("/account/openOrders")
def get_open_orders(symbol: Optional[str] = Query(None)):
    """
    获取当前挂单 (USER_DATA)
    GET /api/v3/openOrders
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol

    result = binance_signed_get("openOrders", params)
    if not result["success"]:
        return result

    return {
        "success": True,
        "data": result["data"],
    }


@app.get("/account/allOrders")
def get_all_orders(
    symbol: str = Query(...),
    order_id: Optional[int] = Query(None, alias="orderId"),
    start_time: Optional[int] = Query(None, alias="startTime"),
    end_time: Optional[int] = Query(None, alias="endTime"),
    limit: int = Query(500, ge=1, le=1000),
):
    """
    获取所有订单 (活跃/已取消/已成交) (USER_DATA)
    GET /api/v3/allOrders
    """
    params: Dict[str, Any] = {"symbol": symbol, "limit": limit}
    if order_id is not None:
        params["orderId"] = order_id
    if start_time is not None:
        params["startTime"] = start_time
    if end_time is not None:
        params["endTime"] = end_time

    result = binance_signed_get("allOrders", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.get("/account/myTrades")
def get_my_trades(
    symbol: str = Query(...),
    order_id: Optional[int] = Query(None, alias="orderId"),
    start_time: Optional[int] = Query(None, alias="startTime"),
    end_time: Optional[int] = Query(None, alias="endTime"),
    from_id: Optional[int] = Query(None, alias="fromId"),
    limit: int = Query(500, ge=1, le=1000),
):
    """
    获取交易记录 (USER_DATA)
    GET /api/v3/myTrades
    """
    params: Dict[str, Any] = {"symbol": symbol, "limit": limit}
    if order_id is not None:
        params["orderId"] = order_id
    if start_time is not None:
        params["startTime"] = start_time
    if end_time is not None:
        params["endTime"] = end_time
    if from_id is not None:
        params["fromId"] = from_id

    result = binance_signed_get("myTrades", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.get("/account/commission")
def get_commission_rates(symbol: str = Query(...)):
    """
    获取手续费率 (USER_DATA)
    GET /api/v3/account/commission
    """
    result = binance_signed_get("account/commission", {"symbol": symbol})
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.get("/account/rateLimit/order")
def get_order_rate_limit():
    """
    获取未成交订单计数 (USER_DATA)
    GET /api/v3/rateLimit/order
    """
    result = binance_signed_get("rateLimit/order")
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


# ==================== 行情相关接口 ====================

def _binance_public_get(endpoint: str, params: dict) -> dict:
    """Binance 公开接口通用请求方法（无需签名）"""
    try:
        url = f"{BinanceConfig.get_rest_url()}/{endpoint}"
        resp = requests.get(url, params=params, timeout=10, proxies=BinanceConfig.get_rest_proxies())
        resp.raise_for_status()
        return {"success": True, "data": resp.json()}
    except requests.exceptions.RequestException as e:
        return {"success": False, "error": f"请求失败: {e}"}


@app.get("/market/depth")
def get_order_book(
    symbol: str = Query(..., description="交易对"),
    limit: Optional[int] = Query(None, description="默认100，最大5000"),
):
    """
    深度信息 (Order Book)
    GET /api/v3/depth
    """
    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if limit is not None:
        params["limit"] = limit
    return _binance_public_get("depth", params)


@app.get("/market/trades")
def get_recent_trades(
    symbol: str = Query(..., description="交易对"),
    limit: Optional[int] = Query(None, description="默认500，最大1000"),
):
    """
    近期成交列表
    GET /api/v3/trades
    """
    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if limit is not None:
        params["limit"] = limit
    return _binance_public_get("trades", params)


@app.get("/market/historicalTrades")
def get_historical_trades(
    symbol: str = Query(..., description="交易对"),
    limit: Optional[int] = Query(None, description="默认500，最大1000"),
    fromId: Optional[int] = Query(None, description="从该TradeId开始获取"),
):
    """
    历史成交查询
    GET /api/v3/historicalTrades
    """
    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if limit is not None:
        params["limit"] = limit
    if fromId is not None:
        params["fromId"] = fromId
    return _binance_public_get("historicalTrades", params)


@app.get("/market/aggTrades")
def get_aggregate_trades(
    symbol: str = Query(..., description="交易对"),
    fromId: Optional[int] = Query(None, description="从该归集成交Id开始获取"),
    startTime: Optional[int] = Query(None, description="起始时间戳(ms)"),
    endTime: Optional[int] = Query(None, description="结束时间戳(ms)"),
    limit: Optional[int] = Query(None, description="默认500，最大1000"),
):
    """
    归集成交 trades 列表
    GET /api/v3/aggTrades
    """
    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if fromId is not None:
        params["fromId"] = fromId
    if startTime is not None:
        params["startTime"] = startTime
    if endTime is not None:
        params["endTime"] = endTime
    if limit is not None:
        params["limit"] = limit
    return _binance_public_get("aggTrades", params)


@app.get("/market/klines")
def get_klines(
    symbol: str = Query(..., description="交易对"),
    interval: str = Query("1h", description="K线间隔: 1s,1m,3m,5m,15m,30m,1h,2h,4h,6h,8h,12h,1d,3d,1w,1M"),
    startTime: Optional[int] = Query(None, description="起始时间戳(ms)"),
    endTime: Optional[int] = Query(None, description="结束时间戳(ms)"),
    timeZone: Optional[str] = Query(None, description="时区，默认UTC"),
    limit: Optional[int] = Query(None, description="默认500，最大1000"),
):
    """
    K线数据
    GET /api/v3/klines
    """
    params: Dict[str, Any] = {"symbol": symbol.upper(), "interval": interval}
    if startTime is not None:
        params["startTime"] = startTime
    if endTime is not None:
        params["endTime"] = endTime
    if timeZone is not None:
        params["timeZone"] = timeZone
    if limit is not None:
        params["limit"] = limit
    return _binance_public_get("klines", params)


@app.get("/market/uiKlines")
def get_ui_klines(
    symbol: str = Query(..., description="交易对"),
    interval: str = Query("1h", description="K线间隔"),
    startTime: Optional[int] = Query(None, description="起始时间戳(ms)"),
    endTime: Optional[int] = Query(None, description="结束时间戳(ms)"),
    timeZone: Optional[str] = Query(None, description="时区，默认UTC"),
    limit: Optional[int] = Query(None, description="默认500，最大1000"),
):
    """
    UI K线数据（优化用于蜡烛图展示）
    GET /api/v3/uiKlines
    """
    params: Dict[str, Any] = {"symbol": symbol.upper(), "interval": interval}
    if startTime is not None:
        params["startTime"] = startTime
    if endTime is not None:
        params["endTime"] = endTime
    if timeZone is not None:
        params["timeZone"] = timeZone
    if limit is not None:
        params["limit"] = limit
    return _binance_public_get("uiKlines", params)


@app.get("/market/avgPrice")
def get_avg_price(
    symbol: str = Query(..., description="交易对"),
):
    """
    当前平均价格
    GET /api/v3/avgPrice
    """
    return _binance_public_get("avgPrice", {"symbol": symbol.upper()})


@app.get("/market/ticker/24hr")
def get_ticker_24hr(
    symbol: Optional[str] = Query(None, description="交易对"),
    symbols: Optional[str] = Query(None, description='交易对列表，如 ["BTCUSDT","BNBUSDT"]'),
    type: Optional[str] = Query(None, description="FULL 或 MINI"),
):
    """
    24小时价格变动统计
    GET /api/v3/ticker/24hr
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol.upper()
    if symbols:
        params["symbols"] = symbols
    if type:
        params["type"] = type
    return _binance_public_get("ticker/24hr", params)


@app.get("/market/ticker/tradingDay")
def get_ticker_trading_day(
    symbol: Optional[str] = Query(None, description="交易对"),
    symbols: Optional[str] = Query(None, description='交易对列表'),
    timeZone: Optional[str] = Query(None, description="时区，默认UTC"),
    type: Optional[str] = Query(None, description="FULL 或 MINI"),
):
    """
    交易日 Ticker
    GET /api/v3/ticker/tradingDay
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol.upper()
    if symbols:
        params["symbols"] = symbols
    if timeZone:
        params["timeZone"] = timeZone
    if type:
        params["type"] = type
    return _binance_public_get("ticker/tradingDay", params)


@app.get("/market/ticker/price")
def get_ticker_price(
    symbol: Optional[str] = Query(None, description="交易对"),
    symbols: Optional[str] = Query(None, description='交易对列表'),
):
    """
    最新价格
    GET /api/v3/ticker/price
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol.upper()
    if symbols:
        params["symbols"] = symbols
    return _binance_public_get("ticker/price", params)


@app.get("/market/ticker/bookTicker")
def get_ticker_book_ticker(
    symbol: Optional[str] = Query(None, description="交易对"),
    symbols: Optional[str] = Query(None, description='交易对列表'),
):
    """
    最优挂单
    GET /api/v3/ticker/bookTicker
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol.upper()
    if symbols:
        params["symbols"] = symbols
    return _binance_public_get("ticker/bookTicker", params)


@app.get("/market/ticker/rolling")
def get_ticker_rolling(
    symbol: Optional[str] = Query(None, description="交易对"),
    symbols: Optional[str] = Query(None, description='交易对列表'),
    windowSize: Optional[str] = Query(None, description="窗口大小: 1m~59m, 1h~23h, 1d~7d"),
    type: Optional[str] = Query(None, description="FULL 或 MINI"),
):
    """
    滚动窗口价格变动统计
    GET /api/v3/ticker
    """
    params: Dict[str, Any] = {}
    if symbol:
        params["symbol"] = symbol.upper()
    if symbols:
        params["symbols"] = symbols
    if windowSize:
        params["windowSize"] = windowSize
    if type:
        params["type"] = type
    return _binance_public_get("ticker", params)


@app.get("/market/referencePrice")
def get_reference_price(
    symbol: str = Query(..., description="交易对"),
):
    """
    查询参考价格
    GET /api/v3/referencePrice
    """
    return _binance_public_get("referencePrice", {"symbol": symbol.upper()})


@app.get("/market/referencePrice/calculation")
def get_reference_price_calculation(
    symbol: str = Query(..., description="交易对"),
):
    """
    查询参考价格计算方式
    GET /api/v3/referencePrice/calculation
    """
    return _binance_public_get("referencePrice/calculation", {"symbol": symbol.upper()})


# ==================== A股行情接口 ====================

from datetime import datetime, timezone, timedelta

_CST = timezone(timedelta(hours=8))


def _parse_astock_date(date_str: str) -> int:
    """将A股日期字符串转换为毫秒时间戳 (CST -> UTC)"""
    for fmt in ["%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y%m%d%H%M", "%Y%m%d"]:
        try:
            dt = datetime.strptime(date_str, fmt).replace(tzinfo=_CST)
            return int(dt.timestamp() * 1000)
        except ValueError:
            continue
    return 0


def _parse_astock_qt(qt_data: dict, stock_code: str) -> dict:
    """解析A股实时行情数据(qt字段)，提取关键指标"""
    arr = qt_data.get(stock_code, [])
    if len(arr) < 47:
        return {}

    def safe_float(val, default=0.0):
        try:
            return float(val) if val not in ("", None) else default
        except (ValueError, TypeError):
            return default

    def safe_int(val, default=0):
        try:
            return int(float(val)) if val not in ("", None) else default
        except (ValueError, TypeError):
            return default

    try:
        return {
            "name": str(arr[1]) if len(arr) > 1 else "",
            "price": safe_float(arr[3]),
            "prev_close": safe_float(arr[4]),
            "open": safe_float(arr[5]),
            "volume": safe_int(arr[6]),
            "outer_vol": safe_int(arr[7]),
            "inner_vol": safe_int(arr[8]),
            "change": safe_float(arr[31]),
            "change_pct": safe_float(arr[32]),
            "high": safe_float(arr[33]),
            "low": safe_float(arr[34]),
            "turnover_amount": safe_float(arr[37]),
            "turnover_rate": safe_float(arr[38]),
            "pe_ratio": safe_float(arr[39]),
            "amplitude": safe_float(arr[43]),
            "circ_market_cap": safe_float(arr[44]),
            "total_market_cap": safe_float(arr[45]),
            "pb_ratio": safe_float(arr[46]),
        }
    except (ValueError, IndexError):
        return {}


def _fetch_astock_day_kline(stock_code: str, kline_type: str = "day",
                            start: str = "", end: str = "",
                            length: int = 800, adjust: str = "qfq"):
    """从腾讯接口获取A股日K线数据，返回(kline_data, stock_data_dict)"""
    url1 = f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={stock_code},{kline_type},{start},{end},{length},{adjust}"
    url2 = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={stock_code},{kline_type},{start},{end},{length},{adjust}"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    for url in [url1, url2]:
        try:
            response = requests.get(url, timeout=10, headers=headers)
            response.raise_for_status()
            data = response.json()
            if not data.get('data') or stock_code not in data['data']:
                continue
            stock_data = data['data'][stock_code]
            key = adjust + kline_type if adjust + kline_type in stock_data else kline_type
            kline_data = stock_data.get(key, [])
            if kline_data:
                return kline_data, stock_data
        except Exception:
            continue
    return [], {}


def _fetch_astock_minute_kline(stock_code: str, kline_type: str = "m5",
                               end: str = "", length: int = 800):
    """从腾讯接口获取A股分钟K线数据，返回(kline_data, stock_data_dict)"""
    url = f"https://ifzq.gtimg.cn/appstock/app/kline/mkline?param={stock_code},{kline_type},{end},{length}"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        response = requests.get(url, timeout=10, headers=headers)
        response.raise_for_status()
        data = response.json()
        stock_data = data.get('data', {}).get(stock_code, {})
        kline_data = stock_data.get(kline_type, [])
        return (kline_data, stock_data) if kline_data else ([], {})
    except Exception:
        return [], {}


# ==================== A股自选股持久化存储 ====================

WATCHLIST_FILE = os.path.join(os.path.dirname(__file__), "watchlist.json")


def _load_watchlist() -> dict:
    """从JSON文件加载自选股数据"""
    if os.path.exists(WATCHLIST_FILE):
        try:
            with open(WATCHLIST_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, IOError):
            pass
    # 默认结构：一个空默认组
    return {
        "groups": [
            {
                "id": "default",
                "name": "默认自选",
                "stocks": [],
            }
        ]
    }


def _save_watchlist(data: dict):
    """保存自选股数据到JSON文件"""
    with open(WATCHLIST_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


# 自选股 Pydantic 模型
class WatchlistStock(BaseModel):
    code: str
    name: str
    color: str = "#26a69a"


class CreateGroupRequest(BaseModel):
    name: str


class AddStockRequest(BaseModel):
    code: str
    name: str
    color: str = "#26a69a"


class RenameGroupRequest(BaseModel):
    name: str


@app.get("/astock/watchlist")
def get_watchlist():
    """获取全部自选股分组数据"""
    data = _load_watchlist()
    return {"success": True, "data": data["groups"]}


@app.post("/astock/watchlist/group")
def create_watchlist_group(req: CreateGroupRequest):
    """新建自选股分组"""
    data = _load_watchlist()
    group_id = str(uuid.uuid4())[:8]
    new_group = {"id": group_id, "name": req.name.strip(), "stocks": []}
    data["groups"].append(new_group)
    _save_watchlist(data)
    return {"success": True, "data": new_group}


@app.delete("/astock/watchlist/group/{group_id}")
def delete_watchlist_group(group_id: str):
    """删除自选股分组"""
    data = _load_watchlist()
    data["groups"] = [g for g in data["groups"] if g["id"] != group_id]
    # 确保至少有一个组
    if not data["groups"]:
        data["groups"].append({"id": "default", "name": "默认自选", "stocks": []})
    _save_watchlist(data)
    return {"success": True}


@app.put("/astock/watchlist/group/{group_id}")
def rename_watchlist_group(group_id: str, req: RenameGroupRequest):
    """重命名自选股分组"""
    data = _load_watchlist()
    for g in data["groups"]:
        if g["id"] == group_id:
            g["name"] = req.name.strip()
            break
    _save_watchlist(data)
    return {"success": True}


@app.post("/astock/watchlist/group/{group_id}/stock")
def add_stock_to_group(group_id: str, req: AddStockRequest):
    """向分组添加股票"""
    data = _load_watchlist()
    for g in data["groups"]:
        if g["id"] == group_id:
            # 检查是否已存在
            if any(s["code"] == req.code for s in g["stocks"]):
                return {"success": False, "error": "该股票已在此分组中"}
            g["stocks"].append({"code": req.code, "name": req.name, "color": req.color})
            break
    _save_watchlist(data)
    return {"success": True}


@app.delete("/astock/watchlist/group/{group_id}/stock/{code}")
def remove_stock_from_group(group_id: str, code: str):
    """从分组移除股票"""
    data = _load_watchlist()
    for g in data["groups"]:
        if g["id"] == group_id:
            g["stocks"] = [s for s in g["stocks"] if s["code"] != code]
            break
    _save_watchlist(data)
    return {"success": True}


@app.put("/astock/watchlist/group/{group_id}/order")
def reorder_watchlist_groups(group_id: str, req: dict = Body(...)):
    """调整分组内股票顺序或分组间股票移动"""
    data = _load_watchlist()
    # req: { "stock_codes": ["sh600519", "sz000858", ...] } 重排组内股票
    stock_codes = req.get("stock_codes", [])
    for g in data["groups"]:
        if g["id"] == group_id:
            stock_map = {s["code"]: s for s in g["stocks"]}
            g["stocks"] = [stock_map[c] for c in stock_codes if c in stock_map]
            break
    _save_watchlist(data)
    return {"success": True}


# A股热门股票预设
POPULAR_ASTOCKS = {
    "sh000001": {"name": "上证指数", "color": "#e74c3c"},
    "sz399001": {"name": "深证成指", "color": "#3498db"},
    "sh600519": {"name": "贵州茅台", "color": "#e67e22"},
    "sz000858": {"name": "五粮液", "color": "#9b59b6"},
    "sh601318": {"name": "中国平安", "color": "#f39c12"},
    "sh600036": {"name": "招商银行", "color": "#1abc9c"},
    "sz300750": {"name": "宁德时代", "color": "#2ecc71"},
    "sz000001": {"name": "平安银行", "color": "#e74c3c"},
    "sh600900": {"name": "长江电力", "color": "#3498db"},
    "sz002594": {"name": "比亚迪", "color": "#e67e22"},
}


@app.get("/astock/intraday")
def get_astock_intraday(
    code: str = Query(..., description="股票代码，如 sh600519, sz000001"),
    date: str = Query("", description="指定日期，如 2026-05-05，为空则取当天"),
):
    """获取分时数据（基于baostock），返回昨日收盘价用于绘制基准线"""

    # 确保 baostock 已登录（空闲超时会自动登出，此处重新登录）
    _bsmgr.ensure_login()

    # 解析代码
    code = code.strip().lower()
    if code.startswith("sh"):
        bs_code = f"sh.{code[2:]}"
    elif code.startswith("sz"):
        bs_code = f"sz.{code[2:]}"
    elif code.startswith("bj"):
        bs_code = f"bj.{code[2:]}"
    else:
        return {"success": False, "error": "代码格式错误", "data": [], "prevClose": 0}

    target_date = date.strip() if date.strip() else datetime.date.today().strftime("%Y-%m-%d")

    # 查询昨日收盘价
    prev_close = 0.0
    try:
        td = datetime.datetime.strptime(target_date, "%Y-%m-%d").date()
        prev_day = td - datetime.timedelta(days=1)
        # 向前找最近的交易日
        for offset in range(1, 10):
            check_date = (td - datetime.timedelta(days=offset)).strftime("%Y-%m-%d")
            rs_prev = bs.query_history_k_data_plus(
                bs_code,
                "date,close",
                start_date=check_date,
                end_date=check_date,
                frequency="d",
                adjustflag="3",
            )
            while (rs_prev.error_code == '0') and rs_prev.next():
                row = rs_prev.get_row_data()
                if row[1]:
                    prev_close = float(row[1])
                    break
            if prev_close > 0:
                break
    except Exception:
        pass

    try:
        rs = bs.query_history_k_data_plus(
            bs_code,
            "date,time,open,high,low,close,volume,amount",
            start_date=target_date,
            end_date=target_date,
            frequency="5",
            adjustflag="3",
        )
        rows = []
        while (rs.error_code == '0') and rs.next():
            row = rs.get_row_data()
            d = row[0]   # date: 2026-05-05
            t = row[1]   # time: 20260505093000
            o = row[2]
            h = row[3]
            l = row[4]
            c = row[5]
            v = row[6]
            a = row[7]
            if not t or not c or c == '':
                continue
            # 组合为时间戳: "2026-05-05 09:30"
            time_str = f"{d} {t[8:10]}:{t[10:12]}"
            rows.append({
                "time": time_str,
                "open": float(o) if o else 0,
                "high": float(h) if h else 0,
                "low": float(l) if l else 0,
                "close": float(c) if c else 0,
                "volume": int(float(v)) if v else 0,
                "amount": float(a) if a else 0,
                "timestamp": int(datetime.strptime(time_str, "%Y-%m-%d %H:%M").timestamp()),
            })
    except Exception as e:
        return {"success": False, "error": str(e), "data": [], "prevClose": prev_close}

    return {"success": True, "data": rows, "prevClose": prev_close}


@app.get("/astock/kline")
def get_astock_kline(
    code: str = Query(..., description="股票代码，如 sh600519, sz000001"),
    type: str = Query("day", description="K线类型: m1,m5,m15,m30,m60,day,week,month"),
    adjust: str = Query("qfq", description="复权类型: qfq(前复权), hfq(后复权)"),
    length: int = Query(500, ge=1, le=800, description="数据条数，最大800"),
    end: str = Query("", description="结束日期，用于加载更早数据，如 2024-01-01 或 202401011030"),
):
    """
    获取A股K线数据
    基于腾讯财经接口，支持日线/周线/月线/分钟线
    当end参数不为空时，获取end之前的数据（用于滚动加载更早历史）
    """
    adjust = adjust.strip().lower()
    if adjust not in ("qfq", "hfq", ""):
        adjust = "qfq"

    minute_types = ["m1", "m5", "m15", "m30", "m60"]
    day_types = ["day", "week", "month"]

    try:
        if type in minute_types:
            raw_data, stock_full_data = _fetch_astock_minute_kline(code, type, end, length)
        elif type in day_types:
            raw_data, stock_full_data = _fetch_astock_day_kline(code, type, "", end, length, adjust)
        else:
            return {"success": False, "error": f"不支持的K线类型: {type}"}

        if not raw_data:
            return {"success": False, "error": "未获取到数据，请检查股票代码是否正确"}

        klines = []
        for item in raw_data:
            if len(item) < 6:
                continue
            try:
                kline = {
                    "time": _parse_astock_date(str(item[0])),
                    "open": float(item[1]),
                    "close": float(item[2]),
                    "high": float(item[3]),
                    "low": float(item[4]),
                    "volume": int(float(item[5])),
                    "date": str(item[0]),
                }
                # 日线/周线/月线额外字段: 换手率(%)、成交额(万元)
                if type in day_types and len(item) >= 9:
                    try:
                        kline["turnover_rate"] = float(item[7])
                        kline["turnover_amount"] = float(item[8])
                    except (ValueError, IndexError):
                        pass
                klines.append(kline)
            except (ValueError, IndexError):
                continue

        # 解析qt实时行情数据
        qt_info = _parse_astock_qt(stock_full_data.get("qt", {}), code)
        # 优先从qt获取股票名称，其次POPULAR_ASTOCKS，最后从代码推断
        stock_name = qt_info.get("name", "") or POPULAR_ASTOCKS.get(code, {}).get("name", "")
        if not stock_name:
            # 尝试从qt的prec(昨收)字段判断是否有有效数据，用代码作为兜底
            stock_name = code

        return {
            "success": True,
            "code": code,
            "name": stock_name,
            "type": type,
            "total": len(klines),
            "data": klines,
            "quote": qt_info,
        }
    except Exception as e:
        return {"success": False, "error": f"获取A股K线数据失败: {str(e)}"}


@app.get("/astock/kline/db")
def get_astock_kline_db(
    code: str = Query(..., description="股票代码，如 sh600519, sz000001"),
    type: str = Query("day", description="K线类型: day,week,month"),
    length: int = Query(500, ge=1, le=2000, description="数据条数，最大2000"),
    end: str = Query("", description="结束日期，如 2024-01-01"),
):
    """
    从本地SQLite数据库获取A股K线数据（仅支持日线）
    数据源: stock_daily 表
    """
    DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "Trade", "stock.db")
    if not os.path.exists(DB_PATH):
        # 尝试另一个路径
        DB_PATH = r"D:\PycharmProjects\Trade\stock.db"
    if not os.path.exists(DB_PATH):
        return {"success": False, "error": f"数据库文件不存在: {DB_PATH}"}

    if type not in ("day", "week", "month"):
        return {"success": False, "error": "数据库数据源仅支持日线/周线/月线"}

    # 转换代码格式: sh600519 -> sh.600519, sz000001 -> sz.000001, bj830946 -> bj.830946
    stock_code = code.strip().lower()
    if stock_code.startswith(("sh", "sz", "bj")):
        db_code = stock_code  # 数据库中代码格式为 sh600519/sz000001/bj830946，无需转换
    else:
        return {"success": False, "error": f"不支持的代码格式: {code}"}

    try:
        conn = sqlite3.connect(DB_PATH)
        cursor = conn.cursor()

        if type == "day":
            # 日线：直接查询
            if end:
                cursor.execute(
                    "SELECT date, open, close, high, low, volume FROM stock_daily "
                    "WHERE stock_code = ? AND date < ? ORDER BY date DESC LIMIT ?",
                    (db_code, end, length)
                )
            else:
                cursor.execute(
                    "SELECT date, open, close, high, low, volume FROM stock_daily "
                    "WHERE stock_code = ? ORDER BY date DESC LIMIT ?",
                    (db_code, length)
                )
            rows = cursor.fetchall()
            rows = list(reversed(rows))  # 时间升序

            klines = []
            for row in rows:
                klines.append({
                    "time": int(row[0].replace("-", "") + "000000"),
                    "date": row[0],
                    "open": float(row[1]),
                    "close": float(row[2]),
                    "high": float(row[3]),
                    "low": float(row[4]),
                    "volume": int(row[5]),
                })
        else:
            # 周线/月线：查出全部日线后用 Python 聚合
            cursor.execute(
                "SELECT date, open, close, high, low, volume FROM stock_daily "
                "WHERE stock_code = ? ORDER BY date ASC",
                (db_code,)
            )
            all_rows = cursor.fetchall()

            if not all_rows:
                conn.close()
                return {"success": False, "error": f"数据库中未找到 {code} 的数据"}

            import datetime as _dt
            from collections import OrderedDict

            if type == "week":
                def get_week_key(d_str):
                    dt = _dt.datetime.strptime(d_str, "%Y-%m-%d")
                    iso = dt.isocalendar()
                    return f"{iso[0]}-W{iso[1]:02d}"
                group_fn = get_week_key
            else:
                group_fn = lambda d: d[:7]  # "YYYY-MM"

            groups_map = OrderedDict()
            for row in all_rows:
                key = group_fn(row[0])
                if key not in groups_map:
                    groups_map[key] = []
                groups_map[key].append(row)

            # 过滤到 end 之前
            if end:
                filtered = OrderedDict()
                for key, items in groups_map.items():
                    if items[0][0] < end:
                        filtered[key] = items
                groups_map = filtered

            # 取最后 length 条
            keys = list(groups_map.keys())
            if len(keys) > length:
                keys = keys[-length:]

            klines = []
            for key in keys:
                items = groups_map[key]
                klines.append({
                    "time": int(items[0][0].replace("-", "") + "000000"),
                    "date": items[0][0],
                    "open": float(items[0][1]),       # 首日open
                    "close": float(items[-1][2]),      # 末日close
                    "high": float(max(r[3] for r in items)),
                    "low": float(min(r[4] for r in items)),
                    "volume": int(sum(r[5] for r in items)),
                })

        conn.close()

        # 获取股票名称
        stock_name = POPULAR_ASTOCKS.get(code, {}).get("name", code)

        return {
            "success": True,
            "code": code,
            "name": stock_name,
            "type": type,
            "total": len(klines),
            "data": klines,
            "source": "database",
        }
    except Exception as e:
        return {"success": False, "error": f"数据库查询失败: {str(e)}"}


@app.get("/astock/sector/kline")
def get_sector_kline(
    sector_code: str = Query(..., description="板块代码，如 BK0473"),
    type: str = Query("day", description="K线类型: day,week,month"),
    length: int = Query(500, ge=1, le=800, description="数据条数"),
    end: str = Query("", description="结束日期，用于加载更早数据，如 2024-01-01"),
):
    """获取板块K线数据（从东方财富获取）"""
    # 东方财富板块K线接口
    # klt: 101=日线, 102=周线, 103=月线
    klt_map = {"day": "101", "week": "102", "month": "103"}
    klt = klt_map.get(type, "101")

    # secid: 板块代码格式 90.BK0473
    secid = f"90.{sector_code}"

    # 东方财富API的end参数格式为YYYYMMDD
    end_param = "20500101"
    if end:
        end_param = end.replace("-", "")

    url = (
        f"https://push2his.eastmoney.com/api/qt/stock/kline/get"
        f"?secid={secid}&ut=fa5fd1943c7b386f172d6893dbfba10b"
        f"&fields1=f1,f2,f3,f4,f5,f6"
        f"&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61"
        f"&klt={klt}&fqt=1&beg=0&end={end_param}&lmt={length}"
    )
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36 Edg/148.0.0.0",
        "Cookie": "qgqp_b_id=a8b43139f5f75ec97317153e7433a55d; nid18=045433a1a98507a70ab3c1f001b0bece;",
    }
    try:
        resp = requests.get(url, timeout=15, headers=headers)
        resp.raise_for_status()
        data = resp.json()
        klines_raw = data.get("data", {}).get("klines", [])
        name = data.get("data", {}).get("name", sector_code)

        klines = []
        for line in klines_raw:
            parts = line.split(",")
            if len(parts) < 7:
                continue
            try:
                dt = datetime.strptime(parts[0], "%Y-%m-%d").replace(tzinfo=_CST)
                klines.append({
                    "time": int(dt.timestamp() * 1000),
                    "open": float(parts[1]),
                    "close": float(parts[2]),
                    "high": float(parts[3]),
                    "low": float(parts[4]),
                    "volume": int(float(parts[5])),
                    "amount": float(parts[6]),
                    "date": parts[0],
                })
            except (ValueError, IndexError):
                continue

        # 实时行情
        qt_info = {}
        try:
            qt_url = (
                f"https://push2.eastmoney.com/api/qt/stock/get"
                f"?secid={secid}&fields=f43,f44,f45,f46,f47,f48,f50,f57,f58,f169,f170"
            )
            qt_resp = requests.get(qt_url, timeout=10, headers=headers)
            qt_data = qt_resp.json().get("data", {})
            if qt_data:
                price_raw = qt_data.get("f43", 0)
                prev_close = qt_data.get("f46", 0)
                if price_raw and prev_close:
                    price = price_raw / 100 if abs(price_raw) > 1000 else price_raw
                    prev = prev_close / 100 if abs(prev_close) > 1000 else prev_close
                    change = price - prev
                    percent = (change / prev * 100) if prev else 0
                    qt_info = {
                        "price": round(price, 2),
                        "change": round(change, 2),
                        "percent": round(percent, 2),
                        "name": qt_data.get("f58", name),
                        "prevClose": round(prev, 2),
                        "open": qt_data.get("f44", 0) / 100 if qt_data.get("f44", 0) and abs(qt_data.get("f44", 0)) > 1000 else qt_data.get("f44", 0),
                        "high": qt_data.get("f45", 0) / 100 if qt_data.get("f45", 0) and abs(qt_data.get("f45", 0)) > 1000 else qt_data.get("f45", 0),
                        "low": qt_data.get("f46", 0),
                        "volume": qt_data.get("f47", 0),
                        "amount": qt_data.get("f48", 0),
                    }
        except:
            pass

        return {
            "success": True,
            "code": sector_code,
            "name": name,
            "type": type,
            "total": len(klines),
            "data": klines,
            "quote": qt_info,
        }
    except Exception as e:
        return {"success": False, "error": f"获取板块K线数据失败: {str(e)}"}


@app.get("/astock/search")
def search_astock(
    keyword: str = Query(..., description="搜索关键字(代码或名称)"),
):
    """搜索A股股票"""
    url = f"https://searchapi.eastmoney.com/api/suggest/get?input={keyword}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=20"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        response = requests.get(url, timeout=10, headers=headers)
        response.raise_for_status()
        data = response.json()
        suggestions = data.get("QuotationCodeTable", {}).get("Data", [])
        results = []
        for item in (suggestions or []):
            code = item.get("Code", "")
            market = item.get("MktNum", "")
            # 北交所股票代码特征：8开头或4开头的6位数（MktNum与深市相同为"0"）
            is_bj = len(code) == 6 and code[0] in ("8", "4")
            if market == "1":
                prefix = "sh"
                market_name = "上海"
            elif market == "0":
                if is_bj:
                    prefix = "bj"
                    market_name = "北京"
                else:
                    prefix = "sz"
                    market_name = "深圳"
            else:
                continue
            results.append({
                "code": prefix + code,
                "name": item.get("Name", ""),
                "market": market_name,
            })
        return {"success": True, "data": results}
    except Exception as e:
        return {"success": False, "error": f"搜索失败: {str(e)}"}


@app.get("/astock/popular")
def get_popular_astocks():
    """返回热门A股列表"""
    return {"success": True, "data": POPULAR_ASTOCKS}


# 东方财富排序字段映射
_EASTMONEY_SORT_MAP = {
    "percent": "f3",   # 涨跌幅
    "price": "f2",     # 最新价
    "change": "f4",    # 涨跌额
    "volume": "f5",    # 成交量
    "amount": "f6",    # 成交额
    "market_cap": "f20",  # 总市值
    "pe": "f9",        # 市盈率
    "turnover": "f8",  # 换手率
}

def _clean_nan(value):
    """将 NaN / Inf 转换为 None，避免 json.dumps 报错"""
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
    return value


def _deep_clean(obj):
    """递归清理数据中的 NaN / Inf"""
    if isinstance(obj, dict):
        return {k: _deep_clean(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [_deep_clean(v) for v in obj]
    else:
        return _clean_nan(obj)


# 条件选股：全量数据缓存，每天16点获取一次保存到文件，16点前读取文件
import datetime as _dt

_SCREEN_CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache")
_SCREEN_CACHE_FILE = os.path.join(_SCREEN_CACHE_DIR, "astock_screen_data.csv")
_SCREEN_CACHE_DATE_FILE = os.path.join(_SCREEN_CACHE_DIR, "astock_screen_data.date")

# 内存缓存（热数据）
_screen_cache = {"data": None, "date": ""}


def _get_cache_date_for_today() -> str:
    """返回今天数据文件应使用的日期标记。
    规则：16点之前用昨天的日期（读昨天的文件），16点及之后用今天的日期（获取新数据）。
    """
    now = _dt.datetime.now()
    if now.hour >= 16:
        return now.date().isoformat()
    else:
        return (now.date() - _dt.timedelta(days=1)).isoformat()


def _load_screen_data_from_file() -> tuple:
    """从CSV缓存文件加载全量数据，返回 (data, date) 或 (None, '')"""
    if not os.path.exists(_SCREEN_CACHE_FILE) or not os.path.exists(_SCREEN_CACHE_DATE_FILE):
        return None, ""
    try:
        date = open(_SCREEN_CACHE_DATE_FILE, "r", encoding="utf-8").read().strip()
        df = pd.read_csv(_SCREEN_CACHE_FILE, dtype=str, keep_default_na=False)
        # CSV 保存时所有值都是字符串，加载后转换回正确的数值类型
        num_cols = ["price", "percent", "change", "volume", "amount", "turnover", "pe", "market_cap", "circ_market_cap", "pb"]
        for col in num_cols:
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors="coerce")
                # NaN → None（否则 json.dumps 报错）
                df[col] = df[col].where(df[col].notna(), None)
        data = df.to_dict(orient="records")
        if data and date:
            print(f"[全量数据] 从CSV缓存加载成功 (日期: {date}, {len(data)} 只股票)")
            return data, date
    except Exception as e:
        print(f"[全量数据] 读取CSV缓存文件失败: {e}")
    return None, ""


def _save_screen_data_to_file(data: list, date_str: str):
    """将全量数据保存到CSV缓存文件"""
    try:
        os.makedirs(_SCREEN_CACHE_DIR, exist_ok=True)
        df = pd.DataFrame(data)
        df.to_csv(_SCREEN_CACHE_FILE, index=False, encoding="utf-8")
        with open(_SCREEN_CACHE_DATE_FILE, "w", encoding="utf-8") as f:
            f.write(date_str)
        print(f"[全量数据] 已保存到CSV缓存 (日期: {date_str}, {len(data)} 只股票)")
    except Exception as e:
        print(f"[全量数据] 保存CSV缓存文件失败: {e}")


# ==================== 板块数据缓存（与全量数据共用同一缓存日期） ====================

_SECTOR_CACHE_FILE = os.path.join(_SCREEN_CACHE_DIR, "astock_sectors.csv")
_SECTOR_CACHE_DATE_FILE = os.path.join(_SCREEN_CACHE_DIR, "astock_sectors.date")
_sector_cache = {"industry": None, "concept": None, "date": ""}


def _load_sectors_from_file() -> tuple:
    """从CSV缓存文件加载板块数据，返回 (industry_list, concept_list, date)"""
    if not os.path.exists(_SECTOR_CACHE_FILE) or not os.path.exists(_SECTOR_CACHE_DATE_FILE):
        return None, None, ""
    try:
        date = open(_SECTOR_CACHE_DATE_FILE, "r", encoding="utf-8").read().strip()
        df = pd.read_csv(_SECTOR_CACHE_FILE, dtype=str, keep_default_na=False)
        num_cols = ["price", "percent", "change", "amount", "up_count", "down_count", "lead_percent", "market_cap"]
        for col in num_cols:
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors="coerce")
                df[col] = df[col].where(df[col].notna(), None)
        data = df.to_dict(orient="records")
        if data:
            industry = [s for s in data if s.get("sector_type") == "industry"]
            concept = [s for s in data if s.get("sector_type") == "concept"]
            print(f"[板块数据] 从CSV缓存加载成功 (日期: {date}, 行业:{len(industry)}, 概念:{len(concept)})")
            return industry, concept, date
    except Exception as e:
        print(f"[板块数据] 读取CSV缓存失败: {e}")
    return None, None, ""


def _save_sectors_to_file(industry_data: list, concept_data: list, date_str: str):
    """将板块数据合并保存到CSV"""
    try:
        os.makedirs(_SCREEN_CACHE_DIR, exist_ok=True)
        all_sectors = []
        for s in industry_data:
            s = dict(s)
            s["sector_type"] = "industry"
            all_sectors.append(s)
        for s in concept_data:
            s = dict(s)
            s["sector_type"] = "concept"
            all_sectors.append(s)
        df = pd.DataFrame(all_sectors)
        df.to_csv(_SECTOR_CACHE_FILE, index=False, encoding="utf-8")
        with open(_SECTOR_CACHE_DATE_FILE, "w", encoding="utf-8") as f:
            f.write(date_str)
        print(f"[板块数据] 已保存到CSV缓存 (日期: {date_str}, 行业:{len(industry_data)}, 概念:{len(concept_data)})")
    except Exception as e:
        print(f"[板块数据] 保存CSV缓存失败: {e}")


def _fetch_sectors_from_api() -> tuple:
    """从东方财富 webguest 接口分页获取行业板块和概念板块数据"""
    headers = {"User-Agent": "Mozilla/5.0"}
    target_date = _get_cache_date_for_today()
    result = {"industry": [], "concept": []}

    for sector_type, fs_param in [("industry", "m:90+t:2+f:!50"), ("concept", "m:90+t:3+f:!50")]:
        page, page_size = 1, 20
        try:
            while page * page_size < 10000:
                url = (
                    "https://push2.eastmoney.com/webguest/api/qt/clist/get"
                    f"?timil=1&np=1&fltt=1&invt=2&dect=1"
                    f"&fs={fs_param}"
                    f"&fields=f12,f13,f14,f1,f2,f4,f3,f152,f20,f8,f104,f105,f128,f140,f141,f207,f208,f209,f136,f222"
                    f"&fid=f3&pn={page}&pz={page_size}&po=1"
                )
                resp = requests.get(url, timeout=15, headers=headers)
                resp.raise_for_status()
                data = resp.json().get("data")
                if not data:
                    break
                total = data.get("total", 0)
                items = data.get("diff") or []
                for item in items:
                    f2 = item.get("f2")
                    f3 = item.get("f3")
                    f4 = item.get("f4")
                    result[sector_type].append({
                        "code": str(item.get("f12", "")),
                        "name": item.get("f14", ""),
                        "price": round(f2 / 100, 2) if f2 not in (None, "-") else None,
                        "percent": round(f3 / 100, 2) if f3 not in (None, "-") else None,
                        "change": round(f4 / 100, 2) if f4 not in (None, "-") else None,
                        "volume": item.get("f8", 0),
                        "amount": item.get("f152", 0),
                        "market_cap": item.get("f20"),
                        "up_count": item.get("f104", 0),
                        "down_count": item.get("f105", 0),
                        "lead_stock": item.get("f128", ""),
                        "lead_code": item.get("f140", ""),
                        "lead_is_up": item.get("f141") == 1,
                        "lead_close": item.get("f207", ""),
                        "lead_exchange": item.get("f208", ""),
                        "lead_exchange_type": item.get("f209", 0),
                        "sort_score": item.get("f136", 0),
                        "change_speed": item.get("f222", 0),
                    })
                if page * page_size >= total:
                    break
                page += 1
            print(f"[板块数据] {sector_type}板块获取完成: {len(result[sector_type])} 条")
        except Exception as e:
            print(f"[板块数据] {sector_type}板块获取失败: {e}")

    return result["industry"], result["concept"], target_date


def _fetch_sectors() -> tuple:
    """获取板块数据，使用与全量数据一致的缓存策略（共用日期判断）"""
    target_date = _get_cache_date_for_today()

    # 1. 内存缓存命中
    if _sector_cache["industry"] is not None and _sector_cache["date"] == target_date:
        return _sector_cache["industry"], _sector_cache["concept"]

    # 2. 文件缓存命中
    industry_data, concept_data, file_date = _load_sectors_from_file()
    if industry_data and file_date == target_date:
        _sector_cache["industry"] = industry_data
        _sector_cache["concept"] = concept_data
        _sector_cache["date"] = file_date
        return industry_data, concept_data

    # 3. 从 API 获取
    print(f"[板块数据] 缓存失效(需要:{target_date}, 文件:{file_date or '无'})，从API获取...")
    industry_data, concept_data, trade_date = _fetch_sectors_from_api()
    if industry_data or concept_data:
        _sector_cache["industry"] = industry_data
        _sector_cache["concept"] = concept_data
        _sector_cache["date"] = trade_date
        _save_sectors_to_file(industry_data, concept_data, trade_date)
    else:
        # API 失败，降级使用旧缓存
        if industry_data is None and concept_data is None and file_date:
            print(f"[板块数据] API失败，使用旧缓存 (日期:{file_date})")
            _sector_cache["industry"] = industry_data or []
            _sector_cache["concept"] = concept_data or []
            _sector_cache["date"] = file_date
            return industry_data or [], concept_data or []

    return industry_data or [], concept_data or []


def _fetch_screen_data_from_api() -> tuple:
    """从Tushare获取A股全量数据（当日日线行情）
    使用 pro.daily() 接口获取当日全部股票的日线数据
    返回: (data, trade_date_str)
    """
    from config import TushareConfig
    pro = ts.pro_api(TushareConfig.API_TOKEN)

    try:
        # 获取当日全部股票的日线行情数据（一次全量获取）
        today = time.strftime('%Y%m%d')
        df = pro.daily(trade_date=today)
        used_trade_date = today
        if df is None or df.empty:
            print(f"[全量数据] Tushare数据获取失败")
            return [], ""

        # 获取股票基本信息（名称等）
        stock_basic = pro.stock_basic(
            exchange='',
            list_status='L',
            fields='ts_code,name'
        )
        stock_map = {}
        if stock_basic is not None and not stock_basic.empty:
            stock_map = dict(zip(stock_basic['ts_code'], stock_basic['name']))

        # 转换为原有格式
        all_stocks = []
        for _, row in df.iterrows():
            ts_code = row['ts_code']
            # 转换格式: 000001.SZ -> sz000001, 600001.SH -> sh600001, 830946.BJ -> bj830946
            suffix = ts_code[-2:].lower()
            code = ts_code[:-3]
            prefix = "sh" if suffix == "sh" else "bj" if suffix == "bj" else "sz"

            name = stock_map.get(ts_code, ts_code)

            all_stocks.append({
                "code": prefix + code,
                "name": name,
                "price": row.get("close", "-"),
                "percent": row.get("pct_chg", "-"),
                "change": row.get("change", "-"),
                "volume": row.get("vol", 0) * 100,  # tushare vol单位是手，转换为股
                "amount": row.get("amount", 0),
                "turnover": "-",
                "pe": "-",
                "market_cap": "-",
                "circ_market_cap": "-",
                "pb": "-",
            })

        # 转换交易日期为ISO格式: 20260516 -> 2026-05-16
        trade_date_iso = f"{used_trade_date[:4]}-{used_trade_date[4:6]}-{used_trade_date[6:8]}"
        print(f"[全量数据] Tushare获取完成，共 {len(all_stocks)} 只股票 (交易日期: {trade_date_iso})")
        return all_stocks, trade_date_iso

    except Exception as e:
        print(f"[全量数据] Tushare获取失败: {e}")
        return [], ""


def _fetch_screen_data() -> list:
    """获取A股全量数据用于条件筛选。
    规则：每天16点后从API获取一次并保存到文件，16点前直接读取文件。
    内存缓存命中则直接返回，否则走文件/API逻辑。
    """
    target_date = _get_cache_date_for_today()

    # 1. 内存缓存命中
    if _screen_cache["data"] is not None and _screen_cache["date"] == target_date:
        return _screen_cache["data"]

    # 2. 尝试从文件加载
    file_data, file_date = _load_screen_data_from_file()
    if file_data and file_date == target_date:
        _screen_cache["data"] = file_data
        _screen_cache["date"] = file_date
        return file_data

    # 3. 文件日期不匹配或不存在 → 从API获取
    print(f"[全量数据] 缓存日期不匹配(需要: {target_date}, 文件: {file_date or '无'})，从API重新获取...")
    all_stocks, trade_date = _fetch_screen_data_from_api()

    if all_stocks:
        _screen_cache["data"] = all_stocks
        _screen_cache["date"] = trade_date
        _save_screen_data_to_file(all_stocks, trade_date)
    else:
        # API获取失败，尝试使用旧的文件数据作为降级
        if file_data:
            print(f"[全量数据] API获取失败，使用旧缓存文件数据(日期: {file_date})")
            _screen_cache["data"] = file_data
            _screen_cache["date"] = file_date
            return file_data

    return all_stocks


@app.get("/astock/sectors")
def get_astock_sectors(
    type: str = Query("industry", description="板块类型: industry(行业板块), concept(概念板块)"),
):
    """获取A股板块列表（行业板块或概念板块），使用CSV缓存"""
    industry_data, concept_data = _fetch_sectors()
    sectors = concept_data if type == "concept" else industry_data
    return _deep_clean({"success": True, "data": sectors, "total": len(sectors)})


@app.get("/astock/sector/stocks")
def get_sector_stocks(
    sector_code: str = Query(..., description="板块代码，如 BK0473"),
    page: int = Query(1, ge=1, description="页码"),
    page_size: int = Query(100, ge=1, le=200, description="每页数量"),
    sort: str = Query("percent", description="排序字段: percent/price/change/volume/amount"),
    order: str = Query("desc", description="排序方向: asc/desc"),
):
    """获取板块内成分股"""
    sort_map = {
        "percent": "f3",
        "price": "f2",
        "change": "f4",
        "volume": "f5",
        "amount": "f6",
    }
    fid = sort_map.get(sort, "f3")
    if order == "asc":
        fid = fid  # 东方财富正序直接用fid

    fs = f"b:{sector_code}+f:!50"
    fields = "f12,f13,f14,f1,f2,f4,f3,f5,f6,f7,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23"

    # 东方财富排序：po=1升序，po=0降序
    po = 0 if order == "desc" else 1
    url = (
        f"https://push2.eastmoney.com/webguest/api/qt/clist/get"
        f"?pn={page}&pz={page_size}&po={po}&np=1&fltt=1&invt=2&fid={fid}&dect=1&timil=1"
        f"&fs={fs}&fields={fields}"
    )
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        resp = requests.get(url, timeout=15, headers=headers)
        resp.raise_for_status()
        data = resp.json()
        total = data.get("data", {}).get("total", 0)
        items = data.get("data", {}).get("diff", [])
        stocks = []
        for item in (items or []):
            market_code = item.get("f13", 0)
            code = str(item.get("f12", ""))
            name = item.get("f14", "")
            if not code or not name:
                continue
            # 北交所股票代码特征：8/4开头的6位数（f13与深市相同为0）
            is_bj = market_code == 0 and len(code) == 6 and code[0] in ("8", "4")
            prefix = "bj" if is_bj else "sh" if market_code == 1 else "sz" if market_code == 0 else ""
            if not prefix:
                continue
            f2 = item.get("f2")
            f3 = item.get("f3")
            f4 = item.get("f4")
            f8 = item.get("f8")
            stocks.append({
                "code": prefix + code,
                "name": name,
                "price": round(f2 / 100, 2) if f2 not in (None, "-") else None,
                "percent": round(f3 / 100, 2) if f3 not in (None, "-") else None,
                "change": round(f4 / 100, 2) if f4 not in (None, "-") else None,
                "volume": item.get("f5", 0),
                "amount": item.get("f6", 0),
                "turnover": round(f8 / 100, 2) if f8 not in (None, "-") else None,
                "pe": item.get("f9", "-"),
                "market_cap": item.get("f20", "-"),
                "pb": item.get("f23", "-"),
            })
        return _deep_clean({"success": True, "data": stocks, "total": total})
    except Exception as e:
        return {"success": False, "error": f"获取板块成分股失败: {str(e)}"}


@app.get("/astock/list")
def get_astock_list(
    page: int = Query(1, ge=1, description="页码"),
    page_size: int = Query(100, ge=1, le=100, description="每页数量"),
    sort: str = Query("percent", description="排序字段: percent/price/change/volume/amount/market_cap/pe/turnover"),
    order: str = Query("desc", description="排序方向: asc/desc"),
    keyword: str = Query("", description="搜索关键字"),
    market_cap_min: float = Query(None, description="总市值下限(亿元)"),
    market_cap_max: float = Query(None, description="总市值上限(亿元)"),
    pe_min: float = Query(None, description="市盈率下限"),
    pe_max: float = Query(None, description="市盈率上限"),
    turnover_min: float = Query(None, description="换手率下限(%)"),
    turnover_max: float = Query(None, description="换手率上限(%)"),
    pb_min: float = Query(None, description="市净率下限"),
    pb_max: float = Query(None, description="市净率上限"),
    percent_min: float = Query(None, description="涨跌幅下限(%)"),
    percent_max: float = Query(None, description="涨跌幅上限(%)"),
):
    """获取A股全列表（分页），支持条件筛选"""
    # 判断是否有筛选条件
    has_filter = any(v is not None for v in [
        market_cap_min, market_cap_max, pe_min, pe_max,
        turnover_min, turnover_max, pb_min, pb_max,
        percent_min, percent_max,
    ])
    all_stocks = _fetch_screen_data()
    if has_filter:
        # 条件选股：全量拉取 + 服务端过滤
        # 过滤
        filtered = all_stocks
        if market_cap_min is not None or market_cap_max is not None:
            filtered = [s for s in filtered if isinstance(s["market_cap"], (int, float)) and
                        (market_cap_min is None or s["market_cap"] >= market_cap_min * 1e8) and
                        (market_cap_max is None or s["market_cap"] <= market_cap_max * 1e8)]
        if pe_min is not None or pe_max is not None:
            filtered = [s for s in filtered if isinstance(s["pe"], (int, float)) and
                        (pe_min is None or s["pe"] >= pe_min) and
                        (pe_max is None or s["pe"] <= pe_max)]
        if turnover_min is not None or turnover_max is not None:
            filtered = [s for s in filtered if isinstance(s["turnover"], (int, float)) and
                        (turnover_min is None or s["turnover"] >= turnover_min) and
                        (turnover_max is None or s["turnover"] <= turnover_max)]
        if pb_min is not None or pb_max is not None:
            filtered = [s for s in filtered if isinstance(s["pb"], (int, float)) and
                        (pb_min is None or s["pb"] >= pb_min) and
                        (pb_max is None or s["pb"] <= pb_max)]
        if percent_min is not None or percent_max is not None:
            filtered = [s for s in filtered if isinstance(s["percent"], (int, float)) and
                        (percent_min is None or s["percent"] >= percent_min) and
                        (percent_max is None or s["percent"] <= percent_max)]

        # 排序
        fid = _EASTMONEY_SORT_MAP.get(sort, "f3")
        sort_key = fid
        reverse = order.lower() == "desc"
        key_map = {
            "f3": "percent", "f2": "price", "f4": "change",
            "f5": "volume", "f6": "amount", "f20": "market_cap",
            "f9": "pe", "f8": "turnover",
        }
        sk = key_map.get(sort_key, "percent")
        filtered.sort(key=lambda s: s[sk] if isinstance(s.get(sk), (int, float)) else -999999, reverse=reverse)

        total = len(filtered)
        start = (page - 1) * page_size
        end = start + page_size
        return _deep_clean({
            "success": True,
            "total": total,
            "page": page,
            "page_size": page_size,
            "data": filtered[start:end],
            "filtered": True,
        })
    else:
        # 无筛选：使用Tushare缓存的全量数据进行分页
        # 关键字搜索过滤
        if keyword:
            keyword_lower = keyword.lower()
            all_stocks = [s for s in all_stocks if keyword_lower in s.get("name", "").lower() or keyword_lower in s.get("code", "").lower()]
        
        # 排序
        sort_key_map = {
            "percent": "percent", "price": "price", "change": "change",
            "volume": "volume", "amount": "amount", "market_cap": "market_cap",
            "pe": "pe", "turnover": "turnover",
        }
        sk = sort_key_map.get(sort, "percent")
        reverse = order.lower() == "desc"
        all_stocks.sort(key=lambda s: s.get(sk, -999999) if isinstance(s.get(sk), (int, float)) else -999999, reverse=reverse)
        
        total = len(all_stocks)
        start = (page - 1) * page_size
        end = start + page_size
        
        return _deep_clean({
            "success": True,
            "total": total,
            "page": page,
            "page_size": page_size,
            "data": all_stocks[start:end],
            "filtered": False,
        })


@app.get("/astock/quotes")
def get_astock_quotes(codes: str = Query(..., description="逗号分隔的股票代码，如 sh600519,sz000001")):
    """从缓存的全量数据中批量获取自选股行情"""
    code_set = set(c.strip() for c in codes.split(",") if c.strip())
    if not code_set:
        return {"success": True, "data": {}}

    all_stocks = _fetch_screen_data()
    result = {}
    for s in all_stocks:
        if s["code"] in code_set:
            result[s["code"]] = {
                "price": s.get("price", "-"),
                "percent": s.get("percent", "-"),
                "change": s.get("change", "-"),
                "volume": s.get("volume", 0),
                "amount": s.get("amount", 0),
            }
    return _deep_clean({"success": True, "data": result})


# ==================== 交易相关接口 ====================

@app.post("/trade/order")
def create_order(
    symbol: str = Query(..., description="交易对，如 BTCUSDT"),
    side: str = Query(..., description="BUY 或 SELL"),
    type: str = Query(..., description="订单类型: LIMIT, MARKET, STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, TAKE_PROFIT_LIMIT, LIMIT_MAKER"),
    time_in_force: Optional[str] = Query(None, alias="timeInForce", description="有效方式: GTC, IOC, FOK"),
    quantity: Optional[float] = Query(None, description="数量"),
    quote_order_qty: Optional[float] = Query(None, alias="quoteOrderQty", description="报价资产数量（MARKET单可用）"),
    price: Optional[float] = Query(None, description="价格"),
    stop_price: Optional[float] = Query(None, alias="stopPrice", description="触发价"),
    trailing_delta: Optional[int] = Query(None, alias="trailingDelta", description="追踪止损增量"),
    iceberg_qty: Optional[float] = Query(None, alias="icebergQty", description="冰山订单数量"),
    new_order_resp_type: Optional[str] = Query("RESULT", alias="newOrderRespType", description="响应类型: ACK, RESULT, FULL"),
    new_client_order_id: Optional[str] = Query(None, alias="newClientOrderId", description="自定义订单ID"),
    recv_window: Optional[int] = Query(None, alias="recvWindow", description="接收窗口(最大60000)"),
):
    """
    下单 (TRADE)
    POST /api/v3/order
    支持 LIMIT / MARKET / STOP_LOSS / STOP_LOSS_LIMIT / TAKE_PROFIT / TAKE_PROFIT_LIMIT / LIMIT_MAKER
    """
    order_type = type.upper()
    side_val = side.upper()

    # ==================== 按订单类型校验必填字段 ====================
    # 必填字段定义 (基于 Binance API 文档)
    # LIMIT: timeInForce, quantity, price
    # MARKET: quantity 或 quoteOrderQty
    # STOP_LOSS: quantity, stopPrice 或 trailingDelta
    # STOP_LOSS_LIMIT: timeInForce, quantity, price, stopPrice 或 trailingDelta
    # TAKE_PROFIT: quantity, stopPrice 或 trailingDelta
    # TAKE_PROFIT_LIMIT: timeInForce, quantity, price, stopPrice 或 trailingDelta
    # LIMIT_MAKER: quantity, price

    need_quantity = order_type in ("LIMIT", "STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT", "LIMIT_MAKER")
    need_price = order_type in ("LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT", "LIMIT_MAKER")
    need_time_in_force = order_type in ("LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT")
    need_trigger = order_type in ("STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT")  # stopPrice 或 trailingDelta

    errors = []

    # 校验 side
    if side_val not in ("BUY", "SELL"):
        errors.append("side 必须为 BUY 或 SELL")

    # 校验 quantity
    if need_quantity and quantity is None:
        errors.append(f"{order_type} 订单必须指定 quantity")

    # MARKET 单必须有 quantity 或 quoteOrderQty
    if order_type == "MARKET" and quantity is None and quote_order_qty is None:
        errors.append("MARKET 订单必须指定 quantity 或 quoteOrderQty")

    # 校验 price
    if need_price and price is None:
        errors.append(f"{order_type} 订单必须指定 price")

    # 校验 timeInForce
    if need_time_in_force and time_in_force is None:
        errors.append(f"{order_type} 订单必须指定 timeInForce")

    # 校验 stopPrice 或 trailingDelta
    if need_trigger and stop_price is None and trailing_delta is None:
        errors.append(f"{order_type} 订单必须指定 stopPrice 或 trailingDelta")

    if errors:
        return {"success": False, "error": "参数校验失败: " + "; ".join(errors)}

    # ==================== 构建请求参数 ====================
    params: Dict[str, Any] = {
        "symbol": symbol.upper(),
        "side": side_val,
        "type": order_type,
    }

    # 必填参数 (根据订单类型)
    if time_in_force is not None:
        params["timeInForce"] = time_in_force.upper()
    if quantity is not None:
        params["quantity"] = f"{quantity:.8f}".rstrip("0").rstrip(".")
    if quote_order_qty is not None:
        params["quoteOrderQty"] = f"{quote_order_qty:.8f}".rstrip("0").rstrip(".")
    if price is not None:
        params["price"] = f"{price:.8f}".rstrip("0").rstrip(".")
    if stop_price is not None:
        params["stopPrice"] = f"{stop_price:.8f}".rstrip("0").rstrip(".")

    # 可选参数
    if trailing_delta is not None:
        params["trailingDelta"] = trailing_delta
    if iceberg_qty is not None:
        params["icebergQty"] = f"{iceberg_qty:.8f}".rstrip("0").rstrip(".")
    if new_order_resp_type is not None:
        params["newOrderRespType"] = new_order_resp_type.upper()
    if new_client_order_id is not None:
        params["newClientOrderId"] = new_client_order_id
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_post("order", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.post("/trade/order/test")
def test_create_order(
    symbol: str = Query(..., description="交易对"),
    side: str = Query(..., description="BUY 或 SELL"),
    type: str = Query(..., description="订单类型"),
    time_in_force: Optional[str] = Query(None, alias="timeInForce"),
    quantity: Optional[float] = Query(None, description="数量"),
    quote_order_qty: Optional[float] = Query(None, alias="quoteOrderQty"),
    price: Optional[float] = Query(None, description="价格"),
    stop_price: Optional[float] = Query(None, alias="stopPrice"),
    trailing_delta: Optional[int] = Query(None, alias="trailingDelta"),
    iceberg_qty: Optional[float] = Query(None, alias="icebergQty"),
    compute_commission_rates: Optional[bool] = Query(None, alias="computeCommissionRates"),
    recv_window: Optional[int] = Query(None, alias="recvWindow"),
):
    """
    测试下单 (TRADE) - 验证签名和参数但不实际提交
    POST /api/v3/order/test
    """
    order_type = type.upper()
    side_val = side.upper()

    # 同 create_order 的校验逻辑
    need_quantity = order_type in ("LIMIT", "STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT", "LIMIT_MAKER")
    need_price = order_type in ("LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT", "LIMIT_MAKER")
    need_time_in_force = order_type in ("LIMIT", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT")
    need_trigger = order_type in ("STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT")

    errors = []
    if side_val not in ("BUY", "SELL"):
        errors.append("side 必须为 BUY 或 SELL")
    if need_quantity and quantity is None:
        errors.append(f"{order_type} 订单必须指定 quantity")
    if order_type == "MARKET" and quantity is None and quote_order_qty is None:
        errors.append("MARKET 订单必须指定 quantity 或 quoteOrderQty")
    if need_price and price is None:
        errors.append(f"{order_type} 订单必须指定 price")
    if need_time_in_force and time_in_force is None:
        errors.append(f"{order_type} 订单必须指定 timeInForce")
    if need_trigger and stop_price is None and trailing_delta is None:
        errors.append(f"{order_type} 订单必须指定 stopPrice 或 trailingDelta")

    if errors:
        return {"success": False, "error": "参数校验失败: " + "; ".join(errors)}

    params: Dict[str, Any] = {
        "symbol": symbol.upper(),
        "side": side_val,
        "type": order_type,
    }

    if time_in_force is not None:
        params["timeInForce"] = time_in_force.upper()
    if quantity is not None:
        params["quantity"] = f"{quantity:.8f}".rstrip("0").rstrip(".")
    if quote_order_qty is not None:
        params["quoteOrderQty"] = f"{quote_order_qty:.8f}".rstrip("0").rstrip(".")
    if price is not None:
        params["price"] = f"{price:.8f}".rstrip("0").rstrip(".")
    if stop_price is not None:
        params["stopPrice"] = f"{stop_price:.8f}".rstrip("0").rstrip(".")
    if trailing_delta is not None:
        params["trailingDelta"] = trailing_delta
    if iceberg_qty is not None:
        params["icebergQty"] = f"{iceberg_qty:.8f}".rstrip("0").rstrip(".")
    if compute_commission_rates is not None:
        params["computeCommissionRates"] = "true" if compute_commission_rates else "false"
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_post("order/test", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.get("/trade/order")
def query_order(
    symbol: str = Query(..., description="交易对"),
    order_id: Optional[int] = Query(None, alias="orderId", description="系统订单ID"),
    orig_client_order_id: Optional[str] = Query(None, alias="origClientOrderId", description="自定义订单ID"),
    recv_window: Optional[int] = Query(None, alias="recvWindow"),
):
    """
    查询订单状态 (USER_DATA)
    GET /api/v3/order
    orderId 或 origClientOrderId 必须提供其中一个
    """
    if order_id is None and orig_client_order_id is None:
        return {"success": False, "error": "orderId 和 origClientOrderId 必须提供其中一个"}

    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if order_id is not None:
        params["orderId"] = order_id
    if orig_client_order_id is not None:
        params["origClientOrderId"] = orig_client_order_id
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_get("order", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.delete("/trade/order")
def cancel_order(
    symbol: str = Query(..., description="交易对"),
    order_id: Optional[int] = Query(None, alias="orderId", description="系统订单ID"),
    orig_client_order_id: Optional[str] = Query(None, alias="origClientOrderId", description="自定义订单ID"),
    new_client_order_id: Optional[str] = Query(None, alias="newClientOrderId", description="取消操作的唯一ID"),
    cancel_restrictions: Optional[str] = Query(None, alias="cancelRestrictions", description="ONLY_NEW 或 ONLY_PARTIALLY_FILLED"),
    recv_window: Optional[int] = Query(None, alias="recvWindow"),
):
    """
    取消订单 (TRADE)
    DELETE /api/v3/order
    orderId 或 origClientOrderId 必须提供其中一个
    """
    if order_id is None and orig_client_order_id is None:
        return {"success": False, "error": "orderId 和 origClientOrderId 必须提供其中一个"}

    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if order_id is not None:
        params["orderId"] = order_id
    if orig_client_order_id is not None:
        params["origClientOrderId"] = orig_client_order_id
    if new_client_order_id is not None:
        params["newClientOrderId"] = new_client_order_id
    if cancel_restrictions is not None:
        params["cancelRestrictions"] = cancel_restrictions
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_delete("order", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.delete("/trade/openOrders")
def cancel_all_open_orders(
    symbol: str = Query(..., description="交易对"),
    recv_window: Optional[int] = Query(None, alias="recvWindow"),
):
    """
    取消指定交易对的所有挂单 (TRADE)
    DELETE /api/v3/openOrders
    """
    params: Dict[str, Any] = {"symbol": symbol.upper()}
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_delete("openOrders", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}


@app.post("/trade/order/cancelReplace")
def cancel_replace_order(
    symbol: str = Query(..., description="交易对"),
    side: str = Query(..., description="BUY 或 SELL"),
    type: str = Query(..., description="新订单类型"),
    cancel_replace_mode: str = Query(..., alias="cancelReplaceMode", description="STOP_ON_FAILURE 或 ALLOW_FAILURE"),
    cancel_order_id: Optional[int] = Query(None, alias="cancelOrderId", description="要取消的订单ID"),
    cancel_orig_client_order_id: Optional[str] = Query(None, alias="cancelOrigClientOrderId", description="要取消的自定义订单ID"),
    time_in_force: Optional[str] = Query(None, alias="timeInForce"),
    quantity: Optional[float] = Query(None, description="新订单数量"),
    quote_order_qty: Optional[float] = Query(None, alias="quoteOrderQty"),
    price: Optional[float] = Query(None, description="新订单价格"),
    stop_price: Optional[float] = Query(None, alias="stopPrice"),
    trailing_delta: Optional[int] = Query(None, alias="trailingDelta"),
    iceberg_qty: Optional[float] = Query(None, alias="icebergQty"),
    new_order_resp_type: Optional[str] = Query("RESULT", alias="newOrderRespType"),
    new_client_order_id: Optional[str] = Query(None, alias="newClientOrderId"),
    cancel_new_client_order_id: Optional[str] = Query(None, alias="cancelNewClientOrderId"),
    cancel_restrictions: Optional[str] = Query(None, alias="cancelRestrictions"),
    recv_window: Optional[int] = Query(None, alias="recvWindow"),
):
    """
    取消现有订单并下新单 (TRADE)
    POST /api/v3/order/cancelReplace
    cancelOrderId 或 cancelOrigClientOrderId 必须提供其中一个
    """
    if cancel_order_id is None and cancel_orig_client_order_id is None:
        return {"success": False, "error": "cancelOrderId 和 cancelOrigClientOrderId 必须提供其中一个"}

    params: Dict[str, Any] = {
        "symbol": symbol.upper(),
        "side": side.upper(),
        "type": type.upper(),
        "cancelReplaceMode": cancel_replace_mode,
    }

    if cancel_order_id is not None:
        params["cancelOrderId"] = cancel_order_id
    if cancel_orig_client_order_id is not None:
        params["cancelOrigClientOrderId"] = cancel_orig_client_order_id
    if time_in_force is not None:
        params["timeInForce"] = time_in_force.upper()
    if quantity is not None:
        params["quantity"] = f"{quantity:.8f}".rstrip("0").rstrip(".")
    if quote_order_qty is not None:
        params["quoteOrderQty"] = f"{quote_order_qty:.8f}".rstrip("0").rstrip(".")
    if price is not None:
        params["price"] = f"{price:.8f}".rstrip("0").rstrip(".")
    if stop_price is not None:
        params["stopPrice"] = f"{stop_price:.8f}".rstrip("0").rstrip(".")
    if trailing_delta is not None:
        params["trailingDelta"] = trailing_delta
    if iceberg_qty is not None:
        params["icebergQty"] = f"{iceberg_qty:.8f}".rstrip("0").rstrip(".")
    if new_order_resp_type is not None:
        params["newOrderRespType"] = new_order_resp_type.upper()
    if new_client_order_id is not None:
        params["newClientOrderId"] = new_client_order_id
    if cancel_new_client_order_id is not None:
        params["cancelNewClientOrderId"] = cancel_new_client_order_id
    if cancel_restrictions is not None:
        params["cancelRestrictions"] = cancel_restrictions
    if recv_window is not None:
        params["recvWindow"] = recv_window

    result = binance_signed_post("order/cancelReplace", params)
    if not result["success"]:
        return result

    return {"success": True, "data": result["data"]}
class ConnectionManager:
    def __init__(self, bridge_func=None):
        # {websocket: {"symbol": str, ...}}
        self.active_connections: dict[WebSocket, dict] = {}
        # 每个交易对的桥接任务
        self.bridge_tasks: dict[str, asyncio.Task] = {}
        # 桥接函数
        self.bridge_func = bridge_func

    async def connect(self, websocket: WebSocket, symbol: str):
        await websocket.accept()
        self.active_connections[websocket] = {
            "symbol": symbol,
        }
        
        # 启动该交易对的数据桥接（如果还没有）
        if self.bridge_func and (symbol not in self.bridge_tasks or self.bridge_tasks[symbol].done()):
            self.bridge_tasks[symbol] = asyncio.create_task(
                self.bridge_func(symbol)
            )
    
    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            symbol = self.active_connections[websocket].get("symbol")
            del self.active_connections[websocket]
            # 如果该交易对已无订阅者，取消桥接任务
            if symbol and self.get_subscribers_count(symbol) == 0:
                task = self.bridge_tasks.get(symbol)
                if task and not task.done():
                    task.cancel()
                    print(f"[Bridge-{symbol}] 无订阅者，已取消桥接任务")
                    del self.bridge_tasks[symbol]

    async def broadcast_to_symbol(self, message: str, symbol: str):
        """广播消息给订阅该交易对的客户端"""
        for conn, info in list(self.active_connections.items()):
            if info.get("symbol") == symbol:
                try:
                    await conn.send_text(message)
                except:
                    pass
    
    def get_subscribers_count(self, symbol: str) -> int:
        """获取某个交易对的订阅者数量"""
        return sum(1 for info in self.active_connections.values() if info.get("symbol") == symbol)


manager = ConnectionManager()
depth_manager = ConnectionManager()
futures_manager = ConnectionManager()


@app.get("/health")
def health_check():
    return {"status": "healthy"}


@app.get("/symbols")
def get_symbols():
    """返回支持的交易对列表"""
    return {
        "symbols": {k: v["name"] for k, v in SUPPORTED_SYMBOLS.items()},
        "details": SUPPORTED_SYMBOLS,
        "count": len(SUPPORTED_SYMBOLS),
    }


@app.get("/klines/history/{symbol}")
def get_klines_history(
    symbol: str,
    interval: str = Query(default="1m", description="K线间隔"),
    limit: int = Query(default=100, ge=1, le=1000, description="数据条数"),
    end: Optional[int] = Query(default=None, description="截止时间戳(毫秒), 获取该时间之前的K线"),
):
    """
    获取历史K线数据
    用法: /klines/history/BTCUSDT?interval=1m&limit=100
    分页: /klines/history/BTCUSDT?interval=1m&limit=500&end=1715894400000
    """
    # 验证交易对
    if symbol not in SUPPORTED_SYMBOLS:
        return {"success": False, "error": f"不支持的交易对: {symbol}"}
    
    url = f"{BinanceConfig.get_rest_url()}/klines"
    params = {
        "symbol": symbol,
        "interval": interval,
        "limit": limit,
    }
    if end is not None:
        params["endTime"] = end
    
    try:
        response = requests.get(url, params=params, timeout=15, proxies=BinanceConfig.get_rest_proxies())
        result = handle_binance_response(response, context=f"klines/{symbol}")
        
        if not result["success"]:
            return {"success": False, "error": result["error"], "status_code": result["status_code"]}
        
        raw_data = response.json()
        
        # Binance 返回格式: [open_time, open, high, low, close, volume, ...]
        klines = []
        for item in raw_data:
            klines.append({
                "time": item[0],           # 开盘时间 (毫秒)
                "open": float(item[1]),
                "high": float(item[2]),
                "low": float(item[3]),
                "close": float(item[4]),
                "volume": float(item[5]),
                "close_time": item[6],
            })
        
        return {
            "success": True,
            "symbol": symbol,
            "interval": interval,
            "total": len(klines),
            "data": klines,
        }
        
    except requests.exceptions.Timeout:
        return {"success": False, "error": f"Binance API 请求超时 (timeout=15s)", "status_code": 408}
    except requests.exceptions.ConnectionError as e:
        return {"success": False, "error": f"无法连接到Binance: {str(e)}", "status_code": 503}
    except requests.exceptions.RequestException as e:
        return {"success": False, "error": f"请求异常: {str(e)}", "status_code": None}
    except json.JSONDecodeError as e:
        return {"success": False, "error": f"Binance响应JSON解析失败: {str(e)}"}
    except Exception as e:
        return {"success": False, "error": f"未知错误: {str(e)}"}


@app.get("/futures/klines/history/{symbol}")
def get_futures_klines_history(
    symbol: str,
    interval: str = Query(default="1m", description="K线间隔"),
    limit: int = Query(default=100, ge=1, le=1000, description="数据条数"),
    end: Optional[int] = Query(default=None, description="截止时间戳(毫秒), 获取该时间之前的K线"),
):
    """
    获取合约(U本位永续)历史K线数据
    用法: /futures/klines/history/BTCUSDT?interval=1m&limit=100
    分页: /futures/klines/history/BTCUSDT?interval=1m&limit=500&end=1715894400000
    """
    if symbol not in SUPPORTED_SYMBOLS:
        return {"success": False, "error": f"不支持的交易对: {symbol}"}
    
    url = f"{BinanceConfig.get_rest_url('futures')}/klines"
    params = {
        "symbol": symbol,
        "interval": interval,
        "limit": limit,
    }
    if end is not None:
        params["endTime"] = end
    
    try:
        response = requests.get(url, params=params, timeout=15, proxies=BinanceConfig.get_rest_proxies())
        result = handle_binance_response(response, context=f"futures/klines/{symbol}")
        
        if not result["success"]:
            return {"success": False, "error": result["error"], "status_code": result["status_code"]}
        
        raw_data = response.json()
        
        # 合约K线返回格式: [open_time, open, high, low, close, volume, close_time, quote_volume, trades, ...]
        klines = []
        for item in raw_data:
            klines.append({
                "time": item[0],
                "open": float(item[1]),
                "high": float(item[2]),
                "low": float(item[3]),
                "close": float(item[4]),
                "volume": float(item[5]),
                "close_time": item[6],
            })
        
        return {
            "success": True,
            "symbol": symbol,
            "interval": interval,
            "market": "futures",
            "total": len(klines),
            "data": klines,
        }
        
    except requests.exceptions.Timeout:
        return {"success": False, "error": f"Binance Futures API 请求超时 (timeout=15s)", "status_code": 408}
    except requests.exceptions.ConnectionError as e:
        return {"success": False, "error": f"无法连接到Binance Futures: {str(e)}", "status_code": 503}
    except requests.exceptions.RequestException as e:
        return {"success": False, "error": f"请求异常: {str(e)}", "status_code": None}
    except json.JSONDecodeError as e:
        return {"success": False, "error": f"Binance Futures响应JSON解析失败: {str(e)}"}
    except Exception as e:
        return {"success": False, "error": f"未知错误: {str(e)}"}


@app.get("/test/itick")
def test_itick_api():
    """测试 iTick API 获取 BTC 行情"""
    token = os.getenv("ITICK_TOKEN")
    url = f"{ITICK_BASE_URL}/crypto/quote?region=BA&code=BTCUSDT"
    headers = {
        "accept": "application/json",
        "token": token,
    }

    try:
        response = requests.get(url, headers=headers, timeout=10)
        response.raise_for_status()
        data = response.json()
        return {"success": True, "data": data}
    except requests.exceptions.RequestException as e:
        return {"success": False, "error": str(e)}


@app.websocket("/ws/kline/{symbol}")
async def websocket_kline(websocket: WebSocket, symbol: str):
    """
    Binance K线代理接口 - 支持多币种切换
    用法: /ws/kline/BTCUSDT 或 /ws/kline/ETHUSDT
    """
    # 验证交易对是否支持
    if symbol not in SUPPORTED_SYMBOLS:
        await websocket.close(code=4004, reason=f"不支持的交易对: {symbol}. 支持的: {list(SUPPORTED_SYMBOLS.keys())}")
        return

    print(f"[{symbol}] 新客户端连接")
    await manager.connect(websocket, symbol)

    try:
        while True:
            # 接收客户端消息 (用于切换交易对)
            raw_data = await websocket.receive_text()
            
            try:
                msg = json.loads(raw_data)
                new_symbol = msg.get("symbol")
                
                if new_symbol and new_symbol in SUPPORTED_SYMBOLS and new_symbol != manager.active_connections.get(websocket, {}).get("symbol"):
                    print(f"[切换] {symbol} -> {new_symbol}")
                    old_symbol = manager.active_connections[websocket]["symbol"]
                    manager.active_connections[websocket]["symbol"] = new_symbol
                    
                    # 启动新交易对的桥接（如果还没有）
                    if new_symbol not in manager.bridge_tasks or manager.bridge_tasks[new_symbol].done():
                        manager.bridge_tasks[new_symbol] = asyncio.create_task(
                            binance_kline_bridge(new_symbol)
                        )
                    
                    # 发送确认消息
                    await websocket.send_text(json.dumps({
                        "type": "switched",
                        "symbol": new_symbol,
                        "name": SUPPORTED_SYMBOLS[new_symbol]["name"],
                    }))
                    
            except json.JSONDecodeError:
                pass
                
    except WebSocketDisconnect:
        manager.disconnect(websocket)
        sub_count = manager.get_subscribers_count(symbol)
        print(f"[{symbol}] 客户端断开, 剩余订阅者: {sub_count}")


async def binance_kline_bridge(symbol: str):
    """桥接指定交易对的 Binance K线数据到前端"""
    import websockets
    
    url = f"{BinanceConfig.get_ws_url()}/{symbol.lower()}@kline_1s"
    proxy = BinanceConfig.get_ws_proxy()
    print(f"[Bridge-{symbol}] 正在连接: {url}" + (f" (代理: {proxy})" if proxy else ""))
    
    max_retries = 5
    retry_count = 0
    backoff_base = 3.0
    
    while manager.get_subscribers_count(symbol) > 0:
        try:
            connect_kwargs = dict(ping_interval=20, ping_timeout=10)
            if proxy:
                connect_kwargs["proxy"] = proxy
            async with websockets.connect(url, **connect_kwargs) as binance_ws:
                print(f"[Bridge-{symbol}] ✓ 连接成功 ({manager.get_subscribers_count(symbol)} 订阅者)")
                retry_count = 0  # 成功连接后重置重试计数
                
                async for message in binance_ws:
                    # 如果没有订阅者了，停止
                    if manager.get_subscribers_count(symbol) == 0:
                        break
                    
                    try:
                        data = json.loads(message)
                        
                        kline = data.get("k", {})
                        symbol_info = SUPPORTED_SYMBOLS.get(kline.get("s"), {})
                        formatted_data = {
                            "type": "kline",
                            "symbol": kline.get("s"),
                            "name": symbol_info.get("name", ""),
                            "color": symbol_info.get("color", ""),
                            "time": kline.get("t"),
                            "interval": kline.get("i", "1s"),
                            "open": float(kline.get("o", 0)),
                            "high": float(kline.get("h", 0)),
                            "low": float(kline.get("l", 0)),
                            "close": float(kline.get("c", 0)),
                            "volume": float(kline.get("v", 0)),
                            "is_closed": kline.get("x", False),
                        }
                        
                        await manager.broadcast_to_symbol(json.dumps(formatted_data), symbol)
                        
                    except Exception as e:
                        print(f"[Bridge-{symbol}] 数据解析错误: {e}")
                        
        except websockets.exceptions.ConnectionClosed as e:
            close_code = e.code if hasattr(e, 'code') else None
            err_msg = get_ws_error_message(close_code or 1006)
            
            if close_code == 4008:
                print(f"[Bridge-{symbol}] ⚠️ {err_msg} — 立即重连")
                retry_count = 0  # 4008 不计入重试，立即重连
                continue
            
            retry_count += 1
            if retry_count > max_retries:
                print(f"[Bridge-{symbol}] ❌ 连续失败 {max_retries} 次, 放弃")
                break
            
            backoff = min(backoff_base ** (retry_count - 1), 60.0)
            print(f"[Bridge-{symbol}] ⚠️ {err_msg} | 重试 {retry_count}/{max_retries}, {backoff:.0f}s后重连...")
            await asyncio.sleep(backoff)
            
        except asyncio.CancelledError:
            print(f"[Bridge-{symbol}] 桥接任务被取消")
            break
            
        except websockets.exceptions.InvalidURI as e:
            print(f"[Bridge-{symbol}] ❌ 无效URL: {url} — {e}")
            break
            
        except websockets.exceptions.SecurityError as e:
            print(f"[Bridge-{symbol}] ❌ TLS/安全错误: {e}")
            break
            
        except asyncio.TimeoutError:
            print(f"[Bridge-{symbol}] ⚠️ 连接超时, 5s后重连...")
            await asyncio.sleep(5)
            
        except OSError as e:
            retry_count += 1
            backoff = min(backoff_base ** (retry_count - 1), 30.0)
            print(f"[Bridge-{symbol}] ⚠️ 网络错误 (OS): {e} | {backoff:.0f}s后重试... ({retry_count}/{max_retries})")
            await asyncio.sleep(backoff)
            
        except Exception as e:
            retry_count += 1
            backoff = min(backoff_base ** (retry_count - 1), 30.0)
            print(f"[Bridge-{symbol}] ⚠️ 未预期的错误: {e} | {backoff:.0f}s后重试... ({retry_count}/{max_retries})")
            await asyncio.sleep(backoff)
    
    print(f"[Bridge-{symbol}] 已停止")


# ==================== Futures WebSocket ====================

@app.websocket("/ws/futures/kline/{symbol}")
async def websocket_futures_kline(websocket: WebSocket, symbol: str):
    """
    Binance 合约(U本位永续) K线代理接口（与现货接口结构一致）
    用法: /ws/futures/kline/BTCUSDT
    """
    if symbol not in SUPPORTED_SYMBOLS:
        await websocket.close(code=4004, reason=f"不支持的交易对: {symbol}. 支持的: {list(SUPPORTED_SYMBOLS.keys())}")
        return

    print(f"[Futures-{symbol}] 新客户端连接")
    await futures_manager.connect(websocket, symbol)

    try:
        while True:
            raw_data = await websocket.receive_text()
            
            try:
                msg = json.loads(raw_data)
                new_symbol = msg.get("symbol")
                
                if new_symbol and new_symbol in SUPPORTED_SYMBOLS and new_symbol != futures_manager.active_connections.get(websocket, {}).get("symbol"):
                    print(f"[Futures-切换] {symbol} -> {new_symbol}")
                    old_symbol = futures_manager.active_connections[websocket]["symbol"]
                    futures_manager.active_connections[websocket]["symbol"] = new_symbol
                    
                    # 启动新交易对的桥接（如果还没有）
                    if new_symbol not in futures_manager.bridge_tasks or futures_manager.bridge_tasks[new_symbol].done():
                        futures_manager.bridge_tasks[new_symbol] = asyncio.create_task(
                            binance_futures_kline_bridge(new_symbol)
                        )
                    
                    # 发送确认消息
                    await websocket.send_text(json.dumps({
                        "type": "switched",
                        "symbol": new_symbol,
                        "name": SUPPORTED_SYMBOLS[new_symbol]["name"],
                    }))
                    
            except json.JSONDecodeError:
                pass
                
    except WebSocketDisconnect:
        futures_manager.disconnect(websocket)
        sub_count = futures_manager.get_subscribers_count(symbol)
        print(f"[Futures-{symbol}] 客户端断开, 剩余订阅者: {sub_count}")


async def binance_futures_kline_bridge(symbol: str):
    """桥接指定交易对的 Binance 合约K线数据到前端（逻辑与现货一致）"""
    import websockets
    
    base_url = BinanceConfig.get_ws_url('futures')
    # 合约 WS: kline 属于 /market 类型，需要 /market/ws/ 路径
    # 合约不支持 @kline_1s，使用 @kline_1m
    url = f"{base_url}/ws/{symbol.lower()}@kline_1m"
    proxy = BinanceConfig.get_ws_proxy()
    print(f"[FuturesBridge-{symbol}] 正在连接: {url}" + (f" (代理: {proxy})" if proxy else ""))
    
    max_retries = 5
    retry_count = 0
    backoff_base = 3.0
    
    while futures_manager.get_subscribers_count(symbol) > 0:
        try:
            connect_kwargs = dict(ping_interval=20, ping_timeout=10)
            if proxy:
                connect_kwargs["proxy"] = proxy
            async with websockets.connect(url, **connect_kwargs) as binance_ws:
                print(f"[FuturesBridge-{symbol}] ✓ 连接成功 ({futures_manager.get_subscribers_count(symbol)} 订阅者)")
                retry_count = 0
                
                async for message in binance_ws:
                    if futures_manager.get_subscribers_count(symbol) == 0:
                        break
                    
                    try:
                        data = json.loads(message)
                        
                        # 合约单流直接返回: {"e":"kline","k":{...}}
                        # 合并流格式: {"stream":"xxx","data":{"e":"kline","k":{...}}}
                        # 统一兼容处理
                        raw = data.get("data", data)
                        kline = raw.get("k", {})
                        
                        if not kline:
                            continue
                        
                        symbol_info = SUPPORTED_SYMBOLS.get(kline.get("s"), {})
                        formatted_data = {
                            "type": "kline",
                            "symbol": kline.get("s"),
                            "name": symbol_info.get("name", ""),
                            "color": symbol_info.get("color", ""),
                            "time": kline.get("t"),
                            "interval": kline.get("i", "1m"),
                            "open": float(kline.get("o", 0)),
                            "high": float(kline.get("h", 0)),
                            "low": float(kline.get("l", 0)),
                            "close": float(kline.get("c", 0)),
                            "volume": float(kline.get("v", 0)),
                            "is_closed": kline.get("x", False),
                        }
                        
                        await futures_manager.broadcast_to_symbol(json.dumps(formatted_data), symbol)
                        
                    except Exception as e:
                        print(f"[FuturesBridge-{symbol}] 数据解析错误: {e}")
                        
        except websockets.exceptions.ConnectionClosed as e:
            close_code = e.code if hasattr(e, 'code') else None
            err_msg = get_ws_error_message(close_code or 1006)
            
            if close_code == 4008:
                print(f"[FuturesBridge-{symbol}] ⚠️ {err_msg} — 立即重连")
                retry_count = 0
                continue
            
            retry_count += 1
            if retry_count > max_retries:
                print(f"[FuturesBridge-{symbol}] ❌ 连续失败 {max_retries} 次, 放弃")
                break
            
            backoff = min(backoff_base ** (retry_count - 1), 60.0)
            print(f"[FuturesBridge-{symbol}] ⚠️ {err_msg} | 重试 {retry_count}/{max_retries}, {backoff:.0f}s后重连...")
            await asyncio.sleep(backoff)
            
        except asyncio.CancelledError:
            print(f"[FuturesBridge-{symbol}] 桥接任务被取消")
            break
            
        except websockets.exceptions.InvalidURI as e:
            print(f"[FuturesBridge-{symbol}] ❌ 无效URL: {url} — {e}")
            break
            
        except websockets.exceptions.SecurityError as e:
            print(f"[FuturesBridge-{symbol}] ❌ TLS/安全错误: {e}")
            break
            
        except asyncio.TimeoutError:
            print(f"[FuturesBridge-{symbol}] ⚠️ 连接超时, 5s后重连...")
            await asyncio.sleep(5)
            
        except OSError as e:
            retry_count += 1
            backoff = min(backoff_base ** (retry_count - 1), 30.0)
            print(f"[FuturesBridge-{symbol}] ⚠️ 网络错误 (OS): {e} | {backoff:.0f}s后重试... ({retry_count}/{max_retries})")
            await asyncio.sleep(backoff)
            
        except Exception as e:
            retry_count += 1
            backoff = min(backoff_base ** (retry_count - 1), 30.0)
            print(f"[FuturesBridge-{symbol}] ⚠️ 未预期的错误: {e} | {backoff:.0f}s后重试... ({retry_count}/{max_retries})")
            await asyncio.sleep(backoff)
    
    print(f"[FuturesBridge-{symbol}] 已停止")


# ==================== OrderBook WebSocket ====================

@app.websocket("/ws/depth/{symbol}")
async def websocket_depth(websocket: WebSocket, symbol: str):
    """
    Binance 深度/订单簿代理接口
    用法: /ws/depth/BTCUSDT
    """
    if symbol not in SUPPORTED_SYMBOLS:
        await websocket.close(code=4004, reason=f"不支持的交易对: {symbol}")
        return

    print(f"[Depth-{symbol}] 新客户端连接")
    await depth_manager.connect(websocket, symbol)

    try:
        while True:
            raw_data = await websocket.receive_text()
            try:
                msg = json.loads(raw_data)
                new_symbol = msg.get("symbol")

                if new_symbol and new_symbol in SUPPORTED_SYMBOLS and new_symbol != depth_manager.active_connections.get(websocket, {}).get("symbol"):
                    print(f"[Depth-切换] {symbol} -> {new_symbol}")
                    depth_manager.active_connections[websocket]["symbol"] = new_symbol

                    if new_symbol not in depth_manager.bridge_tasks or depth_manager.bridge_tasks[new_symbol].done():
                        depth_manager.bridge_tasks[new_symbol] = asyncio.create_task(
                            binance_depth_bridge(new_symbol)
                        )

                    await websocket.send_text(json.dumps({
                        "type": "switched",
                        "symbol": new_symbol,
                    }))

            except json.JSONDecodeError:
                pass

    except WebSocketDisconnect:
        depth_manager.disconnect(websocket)
        sub_count = depth_manager.get_subscribers_count(symbol)
        print(f"[Depth-{symbol}] 客户端断开, 剩余订阅者: {sub_count}")


async def binance_depth_bridge(symbol: str):
    """桥接指定交易对的 Binance 深度数据到前端"""
    import websockets

    url = f"{BinanceConfig.get_ws_url()}/{symbol.lower()}@depth20@100ms"
    proxy = BinanceConfig.get_ws_proxy()
    print(f"[DepthBridge-{symbol}] 正在连接: {url}" + (f" (代理: {proxy})" if proxy else ""))

    max_retries = 5
    retry_count = 0
    backoff_base = 3.0

    while depth_manager.get_subscribers_count(symbol) > 0:
        try:
            connect_kwargs = dict(ping_interval=20, ping_timeout=10)
            if proxy:
                connect_kwargs["proxy"] = proxy
            async with websockets.connect(url, **connect_kwargs) as binance_ws:
                print(f"[DepthBridge-{symbol}] ✓ 连接成功 ({depth_manager.get_subscribers_count(symbol)} 订阅者)")
                retry_count = 0

                async for message in binance_ws:
                    if depth_manager.get_subscribers_count(symbol) == 0:
                        break

                    try:
                        data = json.loads(message)
                        formatted = {
                            "type": "depth",
                            "symbol": data.get("s", symbol),
                            "lastUpdateId": data.get("lastUpdateId"),
                            "bids": [{"price": b[0], "qty": b[1]} for b in data.get("bids", [])[:15]],
                            "asks": [{"price": a[0], "qty": a[1]} for a in data.get("asks", [])[:15]],
                        }
                        await depth_manager.broadcast_to_symbol(json.dumps(formatted), symbol)
                    except Exception as e:
                        print(f"[DepthBridge-{symbol}] 数据解析错误: {e}")

        except websockets.exceptions.ConnectionClosed as e:
            close_code = e.code if hasattr(e, 'code') else None
            err_msg = get_ws_error_message(close_code or 1006)
            if close_code == 4008:
                retry_count = 0
                continue
            retry_count += 1
            if retry_count > max_retries:
                break
            backoff = min(backoff_base ** (retry_count - 1), 60.0)
            print(f"[DepthBridge-{symbol}] ⚠️ {err_msg} | 重试 {retry_count}/{max_retries}, {backoff:.0f}s后重连...")
            await asyncio.sleep(backoff)

        except asyncio.CancelledError:
            print(f"[DepthBridge-{symbol}] 桥接任务被取消")
            break

        except asyncio.TimeoutError:
            print(f"[DepthBridge-{symbol}] ⚠️ 连接超时, 5s后重连...")
            await asyncio.sleep(5)

        except Exception as e:
            retry_count += 1
            backoff = min(backoff_base ** (retry_count - 1), 30.0)
            print(f"[DepthBridge-{symbol}] ⚠️ 错误: {e} | {backoff:.0f}s后重试... ({retry_count}/{max_retries})")
            await asyncio.sleep(backoff)

    print(f"[DepthBridge-{symbol}] 已停止")


# 设置桥接函数（必须在函数定义之后）
manager.bridge_func = binance_kline_bridge
depth_manager.bridge_func = binance_depth_bridge
futures_manager.bridge_func = binance_futures_kline_bridge


# ==================== 信号数据接口 ====================

# 缓存：信号数据按日期索引
_signals_cache: Optional[Dict] = None
_signals_cache_lock = threading.Lock()


def _load_signals_cache():
    """加载信号CSV并构建按日期索引的缓存"""
    global _signals_cache
    if _signals_cache is not None:
        return _signals_cache

    with _signals_cache_lock:
        if _signals_cache is not None:
            return _signals_cache

        import csv as _csv
        csv_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "signals_2024.csv")
        if not os.path.exists(csv_path):
            return None

        by_date: Dict[str, list] = {}
        by_code: Dict[str, list] = {}
        with open(csv_path, "r", encoding="utf-8-sig") as f:
            reader = _csv.DictReader(f)
            for row in reader:
                if row.get("w_up_rising") != "1" or row.get("w_up_below40") != "1":
                    continue
                d = row["date"]
                code = row["stock_code"]
                if d not in by_date:
                    by_date[d] = []
                by_date[d].append(code)
                if code not in by_code:
                    by_code[code] = []
                by_code[code].append(d)

        _signals_cache = {"by_date": by_date, "by_code": by_code, "dates": sorted(by_date.keys())}
        return _signals_cache


@app.get("/signals/dates")
def get_signal_dates():
    """返回所有信号日期列表"""
    cache = _load_signals_cache()
    if cache is None:
        return {"success": False, "error": "信号文件不存在"}
    return {"success": True, "dates": cache["dates"]}


@app.get("/signals")
def get_signals(date: Optional[str] = Query(None, description="筛选单日日期，如 2024-01-29")):
    """获取信号股票列表，支持按单日筛选"""
    cache = _load_signals_cache()
    if cache is None:
        return {"success": False, "error": "信号文件不存在"}

    if date:
        codes = cache["by_date"].get(date, [])
        return {"success": True, "date": date, "codes": codes}

    # 无 date 参数时返回空
    return {"success": True, "date": None, "codes": []}


@app.get("/signals/stock")
def get_signals_by_stock(
    code: str = Query(..., description="股票代码，如 sz300001"),
    days: int = Query(10, ge=1, le=60, description="最近N个交易日"),
):
    """获取指定股票在最近N日内的所有信号日期"""
    cache = _load_signals_cache()
    if cache is None:
        return {"success": False, "error": "信号文件不存在"}

    all_dates = cache["dates"]
    recent_dates = set(all_dates[-days:] if len(all_dates) > days else all_dates)
    dates = [d for d in cache["by_code"].get(code, []) if d in recent_dates]
    return {"success": True, "code": code, "dates": dates}


# ==================== 前端页面路由 ====================
# 每个前端页面映射到 out/ 下对应的 .html 文件
_frontend_page_map = {
    "": "index.html",
    "account": "account.html",
    "astock": "astock.html",
    "crypto": "crypto.html",
    "trade": "trade.html",
}

for _route, _file in _frontend_page_map.items():
    _path = f"/{_route}" if _route else "/"

    def _make_handler(file: str = _file):
        async def _handler():
            if os.path.isdir(FRONTEND_DIR):
                return FileResponse(os.path.join(FRONTEND_DIR, file))
            return {"error": "Frontend not built. Run: cd frontend && npm run build"}
        return _handler

    app.get(_path)(_make_handler())


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
    