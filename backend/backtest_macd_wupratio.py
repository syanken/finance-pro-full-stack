"""
回测脚本：MACD金叉 + 加权涨跌比MA上涨(<40) + MA5/MA10向上 → 买入
统计5日和10日收益率
数据源：D:/PycharmProjects/Trade/stock.db
日期范围：2024-01-01 ~ 今天
"""

import sqlite3
from datetime import datetime
from collections import defaultdict

# ==================== 参数配置 ====================
DB_PATH = "D:/PycharmProjects/Trade/stock.db"
START_DATE = "2024-01-01"
END_DATE = datetime.now().strftime("%Y-%m-%d")

# 加权涨跌比MA参数（单线，周期10, 10）
W_UP_RATIO_PERIOD = 10
W_UP_RATIO_MA_PERIOD = 10
W_UP_THRESHOLD = 40  # 加权涨跌比MA阈值

# MACD默认参数
MACD_FAST = 12
MACD_SLOW = 26
MACD_SIGNAL = 9

# 信号冷却期（天），前N天内没有触发信号才能买入
COOLDOWN_DAYS = 10

# MA均线参数
MA_PERIODS = [5, 10]  # 需要向上判断的均线

# 统计收益的持有天数
HOLD_DAYS = [5, 10]


# ==================== 指标计算函数 ====================

def calc_ma(closes, period):
    result = [None] * len(closes)
    for i in range(len(closes)):
        if i < period - 1:
            continue
        s = sum(closes[i - period + 1: i + 1])
        result[i] = s / period
    return result


def calc_ema(values, period):
    k = 2.0 / (period + 1)
    result = [None] * len(values)
    ema = None
    for i in range(len(values)):
        if i < period - 1:
            continue
        if ema is None:
            s = sum(values[i - period + 1: i + 1])
            ema = s / period
        else:
            ema = values[i] * k + ema * (1 - k)
        result[i] = ema
    return result


def calc_macd(closes, fast=12, slow=26, signal=9):
    fast_ema = calc_ema(closes, fast)
    slow_ema = calc_ema(closes, slow)

    dif_values = []
    dif_idx_map = []
    dif = [None] * len(closes)
    dea = [None] * len(closes)
    hist = [None] * len(closes)

    for i in range(len(closes)):
        if fast_ema[i] is not None and slow_ema[i] is not None:
            v = fast_ema[i] - slow_ema[i]
            dif_values.append(v)
            dif_idx_map.append(i)

    dea_values = calc_ema(dif_values, signal)

    for j, i in enumerate(dif_idx_map):
        d = dif_values[j]
        e = dea_values[j]
        dif[i] = d
        dea[i] = e
        hist[i] = (d - e) * 2 if e is not None else None

    return dif, dea, hist


def calc_w_up_ratio_ma(closes, opens, volumes, period, ma_period):
    n = len(closes)
    changes = [closes[i] - opens[i] for i in range(n)]
    gain_vols = [changes[i] * volumes[i] if changes[i] > 0 else 0 for i in range(n)]
    loss_vols = [abs(changes[i]) * volumes[i] if changes[i] < 0 else 0 for i in range(n)]

    w_up_ratio = [None] * n
    sum_gain = 0.0
    sum_loss = 0.0
    for i in range(n):
        sum_gain += gain_vols[i]
        sum_loss += loss_vols[i]
        if i >= period:
            sum_gain -= gain_vols[i - period]
            sum_loss -= loss_vols[i - period]
        if i >= period - 1:
            total = sum_gain + sum_loss
            w_up_ratio[i] = (sum_gain / total * 100) if total != 0 else 50.0

    result = [None] * n
    for i in range(n):
        if w_up_ratio[i] is None or i < period - 1 + ma_period - 1:
            continue
        s = 0.0
        cnt = 0
        for j in range(i - ma_period + 1, i + 1):
            if w_up_ratio[j] is not None:
                s += w_up_ratio[j]
                cnt += 1
        result[i] = s / cnt if cnt > 0 else None

    return result


# ==================== 主逻辑 ====================

def main():
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()

    cursor.execute("SELECT DISTINCT stock_code FROM stock_daily WHERE stock_code LIKE 'sz300%'")
    codes = [row[0] for row in cursor.fetchall()]
    print(f"共 {len(codes)} 只股票，开始扫描...")

    all_returns = defaultdict(list)
    signal_count = 0
    stock_count = 0

    for idx, code in enumerate(codes):
        if (idx + 1) % 500 == 0:
            print(f"  处理进度: {idx + 1}/{len(codes)}")

        cursor.execute(
            "SELECT date, open, close, high, low, volume FROM stock_daily "
            "WHERE stock_code=? AND date>=? AND date<=? ORDER BY date",
            (code, START_DATE, END_DATE),
        )
        rows = cursor.fetchall()
        if len(rows) < MACD_SLOW + W_UP_RATIO_PERIOD + W_UP_RATIO_MA_PERIOD + max(HOLD_DAYS):
            continue

        opens = [r[1] for r in rows]
        closes = [r[2] for r in rows]
        volumes = [r[5] for r in rows]

        # 计算指标
        dif, dea, hist = calc_macd(closes, MACD_FAST, MACD_SLOW, MACD_SIGNAL)
        w_up = calc_w_up_ratio_ma(closes, opens, volumes, W_UP_RATIO_PERIOD, W_UP_RATIO_MA_PERIOD)
        mas = {p: calc_ma(closes, p) for p in MA_PERIODS}

        # 寻找买入信号
        last_signal_idx = -COOLDOWN_DAYS - 1
        has_signal = False

        for i in range(1, len(closes)):
            # MACD金叉
            if dif[i] is None or dea[i] is None or dif[i - 1] is None or dea[i - 1] is None:
                continue
            golden_cross = dif[i - 1] <= dea[i - 1] and dif[i] > dea[i]

            # 加权涨跌比MA上涨且<40
            w_up_ok = (w_up[i] is not None and w_up[i - 1] is not None
                       and w_up[i] > w_up[i - 1] and w_up[i] < W_UP_THRESHOLD)

            # MA5、MA10向上：当前值 > 前一个值
            ma_rising = True
            for p in MA_PERIODS:
                ma_arr = mas[p]
                if ma_arr[i] is None or ma_arr[i - 1] is None or ma_arr[i] <= ma_arr[i - 1]:
                    ma_rising = False
                    break

            if golden_cross and w_up_ok and ma_rising:
                if i - last_signal_idx < COOLDOWN_DAYS:
                    continue

                last_signal_idx = i
                buy_price = closes[i]
                has_signal = True
                signal_count += 1

                for hd in HOLD_DAYS:
                    future_idx = i + hd
                    if future_idx < len(closes):
                        ret = (closes[future_idx] - buy_price) / buy_price * 100
                        all_returns[hd].append(ret)

        if has_signal:
            stock_count += 1

    conn.close()

    # ==================== 输出统计 ====================
    print("\n" + "=" * 60)
    print(f"回测区间: {START_DATE} ~ {END_DATE}")
    print(f"MACD参数: fast={MACD_FAST}, slow={MACD_SLOW}, signal={MACD_SIGNAL}")
    print(f"加权涨跌比MA参数: period={W_UP_RATIO_PERIOD}, maPeriod={W_UP_RATIO_MA_PERIOD}, 阈值<{W_UP_THRESHOLD}")
    print(f"MA均线向上: {', '.join(f'MA{p}' for p in MA_PERIODS)}")
    print(f"冷却期: {COOLDOWN_DAYS}天")
    print("=" * 60)

    print(f"触发信号的股票数: {stock_count}")
    print(f"总信号次数: {signal_count}")
    print()

    for hd in HOLD_DAYS:
        rets = all_returns[hd]
        if not rets:
            print(f"持有{hd}日: 无数据")
            continue
        avg_ret = sum(rets) / len(rets)
        median_ret = sorted(rets)[len(rets) // 2]
        win_rate = sum(1 for r in rets if r > 0) / len(rets) * 100
        max_ret = max(rets)
        min_ret = min(rets)
        print(f"持有{hd}日收益率统计:")
        print(f"  信号数: {len(rets)}")
        print(f"  平均收益率: {avg_ret:.2f}%")
        print(f"  中位数收益率: {median_ret:.2f}%")
        print(f"  胜率: {win_rate:.2f}%")
        print(f"  最大收益: {max_ret:.2f}%")
        print(f"  最大亏损: {min_ret:.2f}%")
        print()


if __name__ == "__main__":
    main()
