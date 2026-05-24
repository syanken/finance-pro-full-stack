"""
Binance 合约 WS 多种 URL 组合测试
"""

import asyncio
import websockets
import json
from datetime import datetime


PROXY = "http://127.0.0.1:7890"

# 要测试的 URL 列表
TEST_URLS = [
    # 新版 /market 路由 + kline_1s
    "wss://fstream.binance.com/market/ws/btcusdt@kline_1s",
    # 新版 /market 路由 + kline_1m
    "wss://fstream.binance.com/market/ws/btcusdt@kline_1m",
    # 旧版无路由 + kline_1s
    "wss://fstream.binance.com/ws/btcusdt@kline_1s",
    # 旧版无路由 + kline_1m
    "wss://fstream.binance.com/ws/btcusdt@kline_1m",
    # stream 模式
    "wss://fstream.binance.com/market/stream?streams=btcusdt@kline_1s",
    # 现货对比
    "wss://stream.binance.com:9443/ws/btcusdt@kline_1s",
]


async def test_url(url: str, timeout: float = 8.0):
    """测试单个 URL，等待 timeout 秒"""
    print(f"\n{'='*60}")
    print(f"测试: {url}")
    print(f"超时: {timeout}s, 代理: {PROXY}")
    print(f"{'='*60}")

    try:
        connect_kwargs = dict(ping_interval=20, ping_timeout=10)
        if PROXY:
            connect_kwargs["proxy"] = PROXY

        print(f"  正在连接...")
        async with websockets.connect(url, **connect_kwargs) as ws:
            print(f"  ✓ WebSocket 握手成功，等待消息 (最多{timeout}s)...")

            msg_count = 0
            try:
                while True:
                    msg = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    msg_count += 1
                    now = datetime.now().strftime("%H:%M:%S")

                    # 前3条完整打印
                    if msg_count <= 3:
                        print(f"  [{now}] 第{msg_count}条 (长度={len(msg)}): {msg[:500]}")
                    else:
                        # 后续只打印摘要
                        try:
                            data = json.loads(msg)
                            raw = data.get("data", data)
                            kline = raw.get("k", {})
                            if kline:
                                print(f"  [{now}] 第{msg_count}条 | {kline.get('s')} close={kline.get('c')} is_closed={kline.get('x')}")
                            else:
                                print(f"  [{now}] 第{msg_count}条 | e={raw.get('e','?')} keys={list(raw.keys())[:5]}")
                        except:
                            print(f"  [{now}] 第{msg_count}条 | 非JSON: {msg[:100]}")

                    if msg_count >= 10:
                        break

            except asyncio.TimeoutError:
                if msg_count == 0:
                    print(f"  ✗ {timeout}s内未收到任何消息")
                else:
                    print(f"  - {timeout}s 内共收到 {msg_count} 条消息")

        print(f"  结果: 共 {msg_count} 条消息")
        if msg_count > 0:
            print(f"  ✓✓✓ 此 URL 可用！✓✓✓")

    except websockets.exceptions.ConnectionClosed as e:
        print(f"  ✗ 连接被关闭: code={e.code} reason={e.reason}")
    except websockets.exceptions.InvalidStatusCode as e:
        print(f"  ✗ HTTP 错误: status={e.status_code}")
    except Exception as e:
        print(f"  ✗ 连接失败: {type(e).__name__}: {e}")


async def main():
    print(">>> Binance 合约 WS 多 URL 组合测试 <<<\n")
    for url in TEST_URLS:
        await test_url(url, timeout=8.0)
    print("\n>>> 测试完毕 <<<")


if __name__ == "__main__":
    asyncio.run(main())
