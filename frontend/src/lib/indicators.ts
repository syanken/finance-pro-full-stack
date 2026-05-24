// ==================== 指标类型与配置 ====================

export type IndicatorType = "MA" | "MACD" | "RSI" | "BOLL" | "UP_RATIO_MA" | "W_UP_RATIO_MA" | "MA_ALIGN";

export interface IndicatorConfig {
  MA: { periods: number[] };
  MACD: { fast: number; slow: number; signal: number };
  RSI: { period: number };
  BOLL: { period: number; multiplier: number };
  UP_RATIO_MA: { period: number; maPeriod: number };
  W_UP_RATIO_MA: { period: number; maPeriod: number; period2: number };
  MA_ALIGN: { periods: number[] };
}

export const DEFAULT_INDICATOR_CONFIG: IndicatorConfig = {
  MA: { periods: [5, 10, 20, 60] },
  MACD: { fast: 12, slow: 26, signal: 9 },
  RSI: { period: 14 },
  BOLL: { period: 20, multiplier: 2 },
  UP_RATIO_MA: { period: 10, maPeriod: 5 },
  W_UP_RATIO_MA: { period: 10, maPeriod: 5, period2: 20 },
  MA_ALIGN: { periods: [5, 10, 20, 60] },
};

export const INDICATOR_COLORS: Record<string, string> = {
  MA5: "#f1c40f",
  MA10: "#e67e22",
  MA20: "#9b59b6",
  MA60: "#2ecc71",
  MACD_DIF: "#26a69a",
  MACD_DEA: "#ef5350",
  MACD_HIST_UP: "rgba(239, 83, 80, 0.7)",
  MACD_HIST_DOWN: "rgba(38, 166, 154, 0.7)",
  RSI: "#e67e22",
  BOLL_UPPER: "#9b59b6",
  BOLL_MIDDLE: "#f1c40f",
  BOLL_LOWER: "#2ecc71",
  UP_RATIO_MA: "#f1c40f",
  W_UP_RATIO_MA: "#e67e22",
  MA_ALIGN: "#2ecc71",
};

export const INDICATOR_OPTIONS: { value: IndicatorType; label: string; desc: string }[] = [
  { value: "MA", label: "MA", desc: "移动平均线" },
  { value: "BOLL", label: "BOLL", desc: "布林带" },
  { value: "MACD", label: "MACD", desc: "异同移动平均线" },
  { value: "RSI", label: "RSI", desc: "相对强弱指标" },
  { value: "UP_RATIO_MA", label: "涨跌比MA", desc: "涨跌比率滑动平均" },
  { value: "W_UP_RATIO_MA", label: "加权涨跌比MA", desc: "按涨跌幅×成交量加权的涨跌比率滑动平均" },
  { value: "MA_ALIGN", label: "均线多头排列", desc: "统计短周期均线在长周期均线上方的比例" },
];

// ==================== 指标计算函数 ====================

export function calcMA(closes: number[], period: number): (number | null)[] {
  const result: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      result.push(null);
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      result.push(sum / period);
    }
  }
  return result;
}

export function calcEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = [];
  const k = 2 / (period + 1);
  let ema: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      result.push(null);
      continue;
    }
    if (ema === null) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += values[j];
      ema = sum / period;
    } else {
      ema = values[i] * k + ema * (1 - k);
    }
    result.push(ema);
  }
  return result;
}

export interface MACDResult {
  dif: (number | null)[];
  dea: (number | null)[];
  hist: (number | null)[];
}

export function calcMACD(closes: number[], fast: number, slow: number, signal: number): MACDResult {
  const difArr = calcEMA(closes, fast);
  const slowEma = calcEMA(closes, slow);

  const difValues: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (difArr[i] !== null && slowEma[i] !== null) {
      const v = difArr[i]! - slowEma[i]!;
      difValues.push(v);
    }
  }

  const deaArr = calcEMA(difValues, signal);

  const dif: (number | null)[] = [];
  const dea: (number | null)[] = [];
  const hist: (number | null)[] = [];

  let validIdx = 0;
  for (let i = 0; i < closes.length; i++) {
    if (difArr[i] === null || slowEma[i] === null) {
      dif.push(null);
      dea.push(null);
      hist.push(null);
    } else {
      const d = difValues[validIdx];
      const e = deaArr[validIdx];
      dif.push(d);
      dea.push(e);
      hist.push(e !== null ? (d - e) * 2 : null);
      validIdx++;
    }
  }

  return { dif, dea, hist };
}

export function calcRSI(closes: number[], period: number): (number | null)[] {
  const result: (number | null)[] = [];
  if (closes.length < period + 1) {
    return closes.map(() => null);
  }

  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) avgGain += change;
    else avgLoss += Math.abs(change);
  }
  avgGain /= period;
  avgLoss /= period;

  for (let i = 0; i < period; i++) result.push(null);

  const rsi0 = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  result.push(rsi0);

  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    result.push(rsi);
  }

  return result;
}

export interface BOLLResult {
  upper: (number | null)[];
  middle: (number | null)[];
  lower: (number | null)[];
}

export function calcBOLL(closes: number[], period: number, multiplier: number): BOLLResult {
  const middle = calcMA(closes, period);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (middle[i] === null) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumSq += (closes[j] - middle[i]!) ** 2;
    }
    const std = Math.sqrt(sumSq / period);
    upper.push(middle[i]! + multiplier * std);
    lower.push(middle[i]! - multiplier * std);
  }

  return { upper, middle, lower };
}

/**
 * 涨跌比率滑动平均
 * 统计区间内上涨K线占比，再做滑动平均平滑
 * @param closes   收盘价序列
 * @param opens    开盘价序列
 * @param period   统计窗口 (如 10)
 * @param maPeriod 平滑窗口 (如 5)
 * @returns (number | null)[] — 0~100 之间，null 表示数据不足
 */
export function calcUpRatioMA(
  closes: number[],
  opens: number[],
  period: number,
  maPeriod: number
): (number | null)[] {
  const isUp: number[] = closes.map((c, i) => (c >= opens[i] ? 1 : 0));

  const upRatio: (number | null)[] = [];
  for (let i = 0; i < isUp.length; i++) {
    if (i < period - 1) {
      upRatio.push(null);
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += isUp[j];
      upRatio.push((sum / period) * 100);
    }
  }

  const result: (number | null)[] = [];
  for (let i = 0; i < upRatio.length; i++) {
    if (upRatio[i] === null || i < period - 1 + maPeriod - 1) {
      result.push(null);
    } else {
      let sum = 0;
      let count = 0;
      for (let j = i - maPeriod + 1; j <= i; j++) {
        if (upRatio[j] !== null) {
          sum += upRatio[j]!;
          count++;
        }
      }
      result.push(count === 0 ? null : sum / count);
    }
  }

  return result;
}

/**
 * 加权涨跌比率滑动平均
 * 按涨跌幅×成交量加权：上涨资金量 / (上涨资金量 + 下跌资金量) * 100
 * 成交量加权使得放量大涨/大跌对指标影响更大，更贴近真实资金流向
 * @param closes   收盘价序列
 * @param opens    开盘价序列
 * @param volumes  成交量序列
 * @param period   统计窗口 (如 10)
 * @param maPeriod 平滑窗口 (如 5)
 * @returns (number | null)[] — 0~100 之间，null 表示数据不足
 */
export function calcWUpRatioMA(
  closes: number[],
  opens: number[],
  volumes: number[],
  period: number,
  maPeriod: number
): (number | null)[] {
  const changes = closes.map((c, i) => (c - opens[i]));
  const gainVols = changes.map((ch, i) => (ch > 0 ? ch * volumes[i] : 0));
  const lossVols = changes.map((ch, i) => (ch < 0 ? Math.abs(ch) * volumes[i] : 0));

  const wUpRatio: (number | null)[] = [];
  let sumGainVol = 0, sumLossVol = 0;
  for (let i = 0; i < changes.length; i++) {
    sumGainVol += gainVols[i];
    sumLossVol += lossVols[i];
    
    if (i >= period) {
      sumGainVol -= gainVols[i - period];
      sumLossVol -= lossVols[i - period];
    }
    
    if (i >= period - 1) {
      wUpRatio[i] = (sumGainVol + sumLossVol === 0) ? 50 : (sumGainVol / (sumGainVol + sumLossVol)) * 100;
    }
  }

  const result: (number | null)[] = [];
  for (let i = 0; i < wUpRatio.length; i++) {
    if (wUpRatio[i] === null || i < period - 1 + maPeriod - 1) {
      result.push(null);
    } else {
      let sum = 0;
      let count = 0;
      for (let j = i - maPeriod + 1; j <= i; j++) {
        if (wUpRatio[j] !== null) {
          sum += wUpRatio[j]!;
          count++;
        }
      }
      result.push(count === 0 ? null : sum / count);
    }
  }

  return result;
}

/**
 * 均线多头排列指标
 * 统计短周期均线在长周期均线上方的比例，量化多空排列程度
 * @param closes  收盘价序列
 * @param periods 均线周期列表，如 [5, 10, 20, 60]
 * @returns (number | null)[] — 0~100 之间，100=完美多头，0=完美空头
 */
export function calcMAAlign(
  closes: number[],
  periods: number[]
): (number | null)[] {
  if (periods.length < 2) return closes.map(() => null);

  // 按周期从小到大排序，确保索引 i < j 意味着周期更短
  const sortedPeriods = [...periods].sort((a, b) => a - b);
  const mas = sortedPeriods.map((p) => calcMA(closes, p));

  const n = sortedPeriods.length;
  const totalPairs = (n * (n - 1)) / 2;

  const result: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    // 所有均线都必须有值
    let allValid = true;
    for (const ma of mas) {
      if (ma[i] === null) { allValid = false; break; }
    }
    if (!allValid) { result.push(null); continue; }

    // 统计多头配对数：短周期 MA > 长周期 MA
    let bullishCount = 0;
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        if (mas[a][i]! > mas[b][i]!) bullishCount++;
      }
    }
    result.push((bullishCount / totalPairs) * 100);
  }
  return result;
}
