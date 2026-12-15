/**
 * 门禁公共类型（gates/ 层被 cli/ 与包外消费的横切类型，自 gates/types.ts 归拢）
 *
 * 本层（src/types/）是零依赖公共类型层：本文件不得 import 任何内部模块。
 * 门禁协议本身（Gate / GateContext / 各门禁配置）仍留在 src/gates/types.ts——
 * 它们只被 gates 层内部消费；这里只收跨层消费的类型：
 * - GateResult：cli/gate-command.ts 的结果→命令映射
 * - CommandBlacklistRule / BlacklistLevel：cli `command` 命令与 pretool-use-hook
 * - PerformanceThresholds：cli `performance` 命令的旗帜装配
 */

/**
 * 门禁结果（报告结构）
 *
 * 每个门禁产出的报告结构。
 */
export interface GateResult {
  gate: string;
  passed: boolean;
  message: string;
  /** 报告负载是开放袋（各门禁私有形状），读取方自行窄化 */
  details?: Record<string, unknown>;
  timestamp: string;
  duration?: number;
}

/**
 * 黑名单级别：
 * - block: 禁止执行，直接拒绝
 * - warn: 允许执行，但记录警告
 * - audit: 允许执行，但记录审计日志
 */
export type BlacklistLevel = 'block' | 'warn' | 'audit';

/**
 * 命令黑名单规则
 */
export interface CommandBlacklistRule {
  id: string;
  pattern: RegExp;
  level: BlacklistLevel;
  message: string;
  category: string;
}

/**
 * 性能阈值（架构评审候选2：只留有真实现的维度——coverage 走 json-summary、
 * bundleSize 走 dist 目录测量；responseTime/memoryUsage/throughput 无真实现已删）
 */
export interface PerformanceThresholds {
  minCoverage?: number;       // %
  maxBundleSize?: number;     // KB
}
