/**
 * 声明式指标注册表
 * 每个指标只需在此注册一次，图表组件和配置面板通过遍历注册表自动工作。
 * 添加新指标：只需写计算函数 + 在此注册，无需改动图表组件或配置面板。
 */

import { Time, LineData, HistogramData } from 'lightweight-charts';
import { calcMA, calcMACD, calcRSI, calcBOLL, calcUpRatioMA, calcWUpRatioMA, calcMAAlign, type IndicatorType, type IndicatorConfig } from './indicators';

// ==================== 注册表类型定义 ====================

/** 统一的K线输入数据 */
export interface CandleInput {
	time: Time;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
}

/** 计算函数的输出 — 一个指标可以产生多个系列 */
export interface SeriesOutput {
	seriesKey: string;
	seriesType: 'Line' | 'Histogram';
	data: (LineData<Time> | HistogramData<Time>)[];
	options: Record<string, unknown>;
}

/** 配置字段定义 — 用于自动生成UI */
export interface ConfigFieldDef {
	key: string;
	label: string;
	type: 'number' | 'periods';
	defaultValue: number | number[];
	min?: number;
	max?: number;
	hint?: string;
}

/** 指标完整定义 */
export interface IndicatorDefinition {
	type: IndicatorType;
	name: string;
	desc: string;
	dotColor: string;
	renderMode: 'overlay' | 'separate';
	configSchema: ConfigFieldDef[];
	calculate: (candles: CandleInput[], config: any) => SeriesOutput[];
}

// ==================== 辅助函数 ====================

/** 将 (number|null)[] 转为 LineData[]，跳过 null */
function toLineData(times: Time[], values: (number | null)[]): LineData<Time>[] {
	const result: LineData<Time>[] = [];
	for (let i = 0; i < times.length; i++) {
		if (values[i] !== null) result.push({ time: times[i], value: values[i]! });
	}
	return result;
}

// ==================== 指标注册表 ====================

const INDICATOR_REGISTRY: Record<IndicatorType, IndicatorDefinition> = {
	MA: {
		type: 'MA',
		name: 'MA',
		desc: '移动平均线',
		dotColor: 'bg-yellow-500',
		renderMode: 'overlay',
		configSchema: [
			{
				key: 'periods',
				label: '周期列表',
				type: 'periods',
				defaultValue: [5, 10, 20, 60],
				hint: '支持1-6个周期，常用值：5, 10, 20, 60, 120, 250',
			},
		],
		calculate: (candles, config: { periods: number[] }) => {
			const closes = candles.map((c) => c.close);
			const times = candles.map((c) => c.time);
			const colorMap: Record<number, string> = {
				5: '#f1c40f',
				10: '#e67e22',
				20: '#9b59b6',
				60: '#2ecc71',
			};
			const fallbackColors = ['#f1c40f', '#e67e22', '#9b59b6', '#2ecc71', '#3498db', '#e74c3c'];
			return config.periods.map((p, idx) => {
				const maData = calcMA(closes, p);
				const color = colorMap[p] || fallbackColors[idx % fallbackColors.length];
				return {
					seriesKey: `MA${p}`,
					seriesType: 'Line' as const,
					data: toLineData(times, maData),
					options: {
						color,
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: `MA${p}`,
					},
				};
			});
		},
	},

	BOLL: {
		type: 'BOLL',
		name: 'BOLL',
		desc: '布林带',
		dotColor: 'bg-purple-500',
		renderMode: 'overlay',
		configSchema: [
			{
				key: 'period',
				label: '计算周期',
				type: 'number',
				defaultValue: 20,
				min: 5,
				max: 100,
			},
			{
				key: 'multiplier',
				label: '标准差倍数',
				type: 'number',
				defaultValue: 2,
				min: 1,
				max: 5,
				hint: '默认值: Period=20, Multiplier=2 (标准参数)',
			},
		],
		calculate: (candles, config: { period: number; multiplier: number }) => {
			const closes = candles.map((c) => c.close);
			const times = candles.map((c) => c.time);
			const boll = calcBOLL(closes, config.period, config.multiplier);
			return [
				{
					seriesKey: 'BOLL_UPPER',
					seriesType: 'Line' as const,
					data: toLineData(times, boll.upper),
					options: {
						color: '#9b59b6',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: 'BOLL上轨',
					},
				},
				{
					seriesKey: 'BOLL_MIDDLE',
					seriesType: 'Line' as const,
					data: toLineData(times, boll.middle),
					options: {
						color: '#f1c40f',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: 'BOLL中轨',
					},
				},
				{
					seriesKey: 'BOLL_LOWER',
					seriesType: 'Line' as const,
					data: toLineData(times, boll.lower),
					options: {
						color: '#2ecc71',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: 'BOLL下轨',
					},
				},
			];
		},
	},

	MACD: {
		type: 'MACD',
		name: 'MACD',
		desc: '异同移动平均线',
		dotColor: 'bg-teal-500',
		renderMode: 'separate',
		configSchema: [
			{
				key: 'fast',
				label: '快速周期',
				type: 'number',
				defaultValue: 12,
				min: 5,
				max: 50,
			},
			{
				key: 'slow',
				label: '慢速周期',
				type: 'number',
				defaultValue: 26,
				min: 10,
				max: 100,
			},
			{
				key: 'signal',
				label: '信号周期',
				type: 'number',
				defaultValue: 9,
				min: 3,
				max: 20,
				hint: '默认值: Fast=12, Slow=26, Signal=9 (标准参数)',
			},
		],
		calculate: (candles, config: { fast: number; slow: number; signal: number }) => {
			const closes = candles.map((c) => c.close);
			const times = candles.map((c) => c.time);
			const macd = calcMACD(closes, config.fast, config.slow, config.signal);

			// DIF
			const difData = toLineData(times, macd.dif);
			// DEA
			const deaData = toLineData(times, macd.dea);
			// HIST — HistogramData 需要特殊处理
			const histData: HistogramData<Time>[] = [];
			for (let i = 0; i < times.length; i++) {
				if (macd.hist[i] !== null) {
					const val = macd.hist[i]!;
					histData.push({
						time: times[i],
						value: val,
						color: val >= 0 ? 'rgba(239, 83, 80, 0.7)' : 'rgba(38, 166, 154, 0.7)',
					});
				}
			}

			return [
				{
					seriesKey: 'MACD_DIF',
					seriesType: 'Line' as const,
					data: difData,
					options: {
						color: '#26a69a',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: 'DIF',
					},
				},
				{
					seriesKey: 'MACD_DEA',
					seriesType: 'Line' as const,
					data: deaData,
					options: {
						color: '#ef5350',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: 'DEA',
					},
				},
				{
					seriesKey: 'MACD_HIST',
					seriesType: 'Histogram' as const,
					data: histData,
					options: {
						priceFormat: { type: 'price', precision: 3, minMove: 0.001 },
						priceLineVisible: false,
						lastValueVisible: false,
					},
				},
			];
		},
	},

	RSI: {
		type: 'RSI',
		name: 'RSI',
		desc: '相对强弱指标',
		dotColor: 'bg-orange-500',
		renderMode: 'separate',
		configSchema: [
			{
				key: 'period',
				label: '计算周期',
				type: 'number',
				defaultValue: 14,
				min: 5,
				max: 50,
				hint: '默认值: 14 (标准参数)',
			},
		],
		calculate: (candles, config: { period: number }) => {
			const closes = candles.map((c) => c.close);
			const times = candles.map((c) => c.time);
			const rsiData = calcRSI(closes, config.period);
			return [
				{
					seriesKey: 'RSI',
					seriesType: 'Line' as const,
					data: toLineData(times, rsiData),
					options: {
						color: '#e67e22',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: `RSI(${config.period})`,
						autoscaleInfoProvider: () => ({
							priceRange: { minValue: 0, maxValue: 100 },
						}),
					},
				},
			];
		},
	},

	UP_RATIO_MA: {
		type: 'UP_RATIO_MA',
		name: '涨跌比MA',
		desc: '涨跌比率滑动平均',
		dotColor: 'bg-yellow-500',
		renderMode: 'separate',
		configSchema: [
			{
				key: 'period',
				label: '统计窗口',
				type: 'number',
				defaultValue: 10,
				min: 3,
				max: 50,
			},
			{
				key: 'maPeriod',
				label: '平滑窗口',
				type: 'number',
				defaultValue: 5,
				min: 2,
				max: 20,
				hint: '统计区间内上涨K线占比，再做滑动平均平滑',
			},
		],
		calculate: (candles, config: { period: number; maPeriod: number }) => {
			const closes = candles.map((c) => c.close);
			const opens = candles.map((c) => c.open);
			const times = candles.map((c) => c.time);
			const upRatioData = calcUpRatioMA(closes, opens, config.period, config.maPeriod);
			return [
				{
					seriesKey: 'UP_RATIO_MA',
					seriesType: 'Line' as const,
					data: toLineData(times, upRatioData),
					options: {
						color: '#f1c40f',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: `涨跌比MA(${config.period},${config.maPeriod})`,
						priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
						autoscaleInfoProvider: () => ({
							priceRange: { minValue: 0, maxValue: 100 },
						}),
					},
				},
			];
		},
	},

	W_UP_RATIO_MA: {
		type: 'W_UP_RATIO_MA',
		name: '加权涨跌比MA',
		desc: '按涨跌幅×成交量加权的涨跌比率滑动平均',
		dotColor: 'bg-orange-500',
		renderMode: 'separate',
		configSchema: [
			{
				key: 'period',
				label: '快线统计',
				type: 'number',
				defaultValue: 10,
				min: 3,
				max: 50,
				hint: '短周期统计近期涨跌区间',
			},
			{
				key: 'maPeriod',
				label: '平滑窗口',
				type: 'number',
				defaultValue: 5,
				min: 2,
				max: 20,
			},
			{
				key: 'period2',
				label: '慢线统计',
				type: 'number',
				defaultValue: 20,
				min: 3,
				max: 100,
				hint: '长周期统计长期涨跌区间',
			},
		],
		calculate: (candles, config: { period: number; maPeriod: number; period2: number }) => {
			const closes = candles.map((c) => c.close);
			const opens = candles.map((c) => c.open);
			const volumes = candles.map((c) => c.volume);
			const times = candles.map((c) => c.time);
			const fastData = calcWUpRatioMA(closes, opens, volumes, config.period, config.maPeriod);
			const slowData = calcWUpRatioMA(closes, opens, volumes, config.period2, config.maPeriod);
			return [
				{
					seriesKey: 'W_UP_RATIO_MA',
					seriesType: 'Line' as const,
					data: toLineData(times, fastData),
					options: {
						color: '#e67e22',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: `量价涨跌比(${config.period},${config.maPeriod})`,
						priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
						autoscaleInfoProvider: () => ({
							priceRange: { minValue: 0, maxValue: 100 },
						}),
					},
				},
				{
					seriesKey: 'W_UP_RATIO_MA2',
					seriesType: 'Line' as const,
					data: toLineData(times, slowData),
					options: {
						color: '#3498db',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: `量价涨跌比(${config.period2},${config.maPeriod})`,
						priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
						autoscaleInfoProvider: () => ({
							priceRange: { minValue: 0, maxValue: 100 },
						}),
					},
				},
			];
		},
	},
	MA_ALIGN: {
		type: 'MA_ALIGN',
		name: '均线多头',
		desc: '均线多头排列程度',
		dotColor: 'bg-cyan-500',
		renderMode: 'separate',
		configSchema: [
			{
				key: 'periods',
				label: '均线周期',
				type: 'periods',
				defaultValue: [5, 10, 20, 60],
				hint: '参与排列判断的均线周期，2~6个',
			},
		],
		calculate: (candles, config: { periods: number[] }) => {
			const closes = candles.map((c) => c.close);
			const times = candles.map((c) => c.time);
			const scores = calcMAAlign(closes, config.periods);

			// 排列分数线
			const lineData = toLineData(times, scores);

			// 多空柱状图：以 50 为中轴
			const histData: HistogramData<Time>[] = [];
			for (let i = 0; i < times.length; i++) {
				if (scores[i] !== null) {
					const val = scores[i]!;
					if (val >= 50) {
						histData.push({ time: times[i], value: val - 50, color: 'rgba(239, 83, 80, 0.6)' });
					} else {
						histData.push({ time: times[i], value: val - 50, color: 'rgba(38, 166, 154, 0.6)' });
					}
				}
			}

			return [
				{
					seriesKey: 'MA_ALIGN_LINE',
					seriesType: 'Line',
					data: lineData,
					options: {
						color: '#3498db',
						lineWidth: 1,
						priceLineVisible: false,
						lastValueVisible: false,
						crosshairMarkerVisible: false,
						title: '均线多头',
						autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
					},
				},
				{
					seriesKey: 'MA_ALIGN_HIST',
					seriesType: 'Histogram',
					data: histData,
					options: {
						priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
						priceLineVisible: false,
						lastValueVisible: false,
					},
				},
			];
		},
	},
};

export default INDICATOR_REGISTRY;

// ==================== 通用渲染函数 ====================

import { IChartApi, IPaneApi, LineSeries, HistogramSeries } from 'lightweight-charts';

/**
 * 通用指标渲染：清除旧系列 → 遍历注册表 → 创建新系列
 * 供 KlineChart 和 AStockChart 共用
 */
export function renderIndicators(chart: IChartApi, candles: CandleInput[], indicators: IndicatorType[], indicatorConfig: IndicatorConfig, indicatorSeriesRef: Map<string, any>, indicatorPaneRef: IPaneApi<Time>[]) {
	// 1) 移除旧的指标系列
	for (const [, series] of indicatorSeriesRef) {
		try {
			chart.removeSeries(series);
		} catch {
			/* ignore */
		}
	}
	indicatorSeriesRef.clear();
	indicatorPaneRef.length = 0;

	// 2) 显式移除所有指标 pane (index > 1)
	const allPanes = chart.panes();
	for (let i = allPanes.length - 1; i > 1; i--) {
		try {
			chart.removePane(allPanes[i].paneIndex());
		} catch {
			/* ignore */
		}
	}

	if (candles.length === 0 || indicators.length === 0) return;

	// 3) 遍历启用的指标，通过注册表自动渲染
	for (const indicatorType of indicators) {
		const def = INDICATOR_REGISTRY[indicatorType];
		if (!def) continue;

		const config = indicatorConfig[indicatorType];
		const outputs = def.calculate(candles, config);

		// 确定pane
		let paneIdx = 0;
		if (def.renderMode === 'separate') {
			const pane = chart.addPane(true);
			indicatorPaneRef.push(pane);
			paneIdx = pane.paneIndex();
		}

		// 为每个输出创建series
		for (const output of outputs) {
			const SeriesType = output.seriesType === 'Line' ? LineSeries : HistogramSeries;
			const series = chart.addSeries(SeriesType, output.options, paneIdx);
			series.setData(output.data as any);
			indicatorSeriesRef.set(output.seriesKey, series);
		}
	}
}

/**
 * 通用指标轻量更新：WS 推送时仅更新最新数据点
 * 供 KlineChart 和 AStockChart 共用
 */
export function updateIndicatorsLatest(candles: CandleInput[], indicators: IndicatorType[], indicatorConfig: IndicatorConfig, indicatorSeriesRef: Map<string, any>) {
	if (indicatorSeriesRef.size === 0 || candles.length === 0) return;

	for (const indicatorType of indicators) {
		const def = INDICATOR_REGISTRY[indicatorType];
		if (!def) continue;

		const config = indicatorConfig[indicatorType];
		const outputs = def.calculate(candles, config);

		for (const output of outputs) {
			const series = indicatorSeriesRef.get(output.seriesKey);
			if (series && output.data.length > 0) {
				series.update(output.data[output.data.length - 1] as any);
			}
		}
	}
}

/**
 * 从 configSchema 自动生成默认配置
 */
export function getDefaultConfigFromSchema(schema: ConfigFieldDef[]): Record<string, number | number[]> {
	const result: Record<string, number | number[]> = {};
	for (const field of schema) {
		result[field.key] = field.defaultValue;
	}
	return result;
}

/**
 * 从注册表自动生成完整的默认 IndicatorConfig
 * 替代 indicators.ts 中硬编码的 DEFAULT_INDICATOR_CONFIG
 */
export function getDefaultIndicatorConfig(): IndicatorConfig {
	const config = {} as Record<string, unknown>;
	for (const [type, def] of Object.entries(INDICATOR_REGISTRY)) {
		config[type] = getDefaultConfigFromSchema(def.configSchema);
	}
	return config as unknown as IndicatorConfig;
}

/**
 * 检查两个 IndicatorConfig 是否相同（用于判断是否已修改）
 */
export function isConfigEqual(a: IndicatorConfig, b: IndicatorConfig): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
