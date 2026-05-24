/**
 * 指标配置的 localStorage 持久化工具
 * 每个页面通过不同的 storageKey 独立存储配置
 */

import { type IndicatorConfig } from "./indicators";
import { getDefaultIndicatorConfig, isConfigEqual } from "./indicator-registry";

/** 存储键名映射 */
export const INDICATOR_STORAGE_KEYS = {
  crypto: "coinbot:indicator-config:crypto",
  astock: "coinbot:indicator-config:astock",
  trade: "coinbot:indicator-config:trade",
} as const;

export type IndicatorStorageKey = keyof typeof INDICATOR_STORAGE_KEYS;

/**
 * 从 localStorage 读取已保存的指标配置
 * 如果没有保存过或数据损坏，返回默认配置
 */
export function loadIndicatorConfig(
  storageKey: IndicatorStorageKey
): IndicatorConfig {
  const defaults = getDefaultIndicatorConfig();
  try {
    const raw = localStorage.getItem(INDICATOR_STORAGE_KEYS[storageKey]);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as IndicatorConfig;
    // 合并默认值 — 处理新增指标的情况
    const merged: Record<string, unknown> = { ...defaults, ...parsed };
    const _defaults = defaults as unknown as Record<string, unknown>;
    // 对每个指标内部也合并，确保新增字段有默认值
    for (const key of Object.keys(defaults)) {
      if (merged[key] && typeof merged[key] === "object") {
        merged[key] = { ...(_defaults[key] as Record<string, unknown>), ...(merged[key] as Record<string, unknown>) };
      }
    }
    return merged as unknown as IndicatorConfig;
  } catch {
    return defaults;
  }
}

/**
 * 保存指标配置到 localStorage
 */
export function saveIndicatorConfig(
  storageKey: IndicatorStorageKey,
  config: IndicatorConfig
): void {
  try {
    localStorage.setItem(
      INDICATOR_STORAGE_KEYS[storageKey],
      JSON.stringify(config)
    );
  } catch {
    // localStorage 满了或不可用，静默失败
  }
}

/**
 * 清除已保存的指标配置，恢复默认
 */
export function clearIndicatorConfig(
  storageKey: IndicatorStorageKey
): void {
  try {
    localStorage.removeItem(INDICATOR_STORAGE_KEYS[storageKey]);
  } catch {
    // ignore
  }
}

/**
 * 检查当前配置是否已被修改（与默认值不同）
 */
export function isConfigModified(config: IndicatorConfig): boolean {
  return !isConfigEqual(config, getDefaultIndicatorConfig());
}
