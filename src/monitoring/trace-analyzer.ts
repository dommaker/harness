/**
 * Trace 分析器
 *
 * 纯计算，零 Token 成本
 *
 * 功能：
 * - 统计汇总（每小时自动执行）
 * - 异常检测（每日检查）
 * - 趋势分析（对比上一周期）
 *
 * 形状（ADR-0020）：`summarize`/`detectAnomalies` 的判定本体是模块级纯函数
 * （`summarizeTraces`/`detectTraceAnomalies`），`TraceAnalyzer` 类壳转发过去——
 * 类壳是跨仓消费方的运行时消费面，纯函数是已持有数据、不需要 collector 的消费端
 * （`status`）的入口。两个纯函数不进包根导出（ADR-0003 零扩张）。
 */

import type {
  ExecutionTrace,
  TraceSummary,
  TraceAnomaly,
  TraceAnalyzerConfig,
} from '../types/trace';
import { normalizeTraceOutcome, traceSchemaVersion } from '../types/trace';
import { TraceCollector } from './traces';

// ── 分析助手（原 monitoring/analyzer-base.ts，班次 3 Phase 4 并回——
// 为已删的 PerformanceAnalyzer 维持的「镜像同构」抽象层，唯一消费者就是本文件）──

/** 按键分组（保持插入顺序） */
function groupByKey<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = grouped.get(key) || [];
    existing.push(item);
    grouped.set(key, existing);
  }
  return grouped;
}

/** 时间戳序列的起止范围 */
function timeRangeOf(timestamps: number[]): { start: number; end: number } {
  return {
    start: Math.min(...timestamps),
    end: Math.max(...timestamps),
  };
}

/** 样本量不足时的趋势兜底阈值 */
const MIN_TREND_SAMPLES = 10;

/** 按时间排序后对半分，供前后半段对比 */
function splitByTime<T extends { timestamp: number }>(items: T[]): [T[], T[]] {
  const sorted = [...items].sort((a, b) => a.timestamp - b.timestamp);
  const half = Math.floor(sorted.length / 2);
  return [sorted.slice(0, half), sorted.slice(half)];
}

/**
 * 默认配置
 */
const DEFAULT_CONFIG = {
  thresholds: {
    failRate: 0.5,        // 失败率 > 50% 视为异常
  },
} satisfies TraceAnalyzerConfig;

/**
 * 计算趋势（`summarizeTraces` 的模块内助手）
 *
 * 对比前半段和后半段的通过率
 */
function calculateTrend(traces: ExecutionTrace[]): 'stable' | 'rising' | 'falling' {
  if (traces.length < MIN_TREND_SAMPLES) {
    return 'stable';
  }

  // 分成前后两半（按时间排序）
  const [firstHalf, secondHalf] = splitByTime(traces);

  // 计算前半段和后半段的通过率
  const firstPassRate = calcPassRate(firstHalf);
  const secondPassRate = calcPassRate(secondHalf);

  // 计算变化
  const delta = secondPassRate - firstPassRate;

  // 判断趋势（变化 > 5% 才算显著）
  if (delta > 0.05) {
    return 'rising';
  } else if (delta < -0.05) {
    return 'falling';
  } else {
    return 'stable';
  }
}

/**
 * 计算通过率（分母 = 实际评估次数）
 *
 * ADR-0046：evaluated = pass + fail + unknown——not_applicable（约定未采用，
 * 无对象可评）、not_run、failed 与历史裸 skip 都不进分母。v1 数据上
 * 与旧口径（result !== 'skip' 计数）逐条等价：v1 行经 normalizeTraceOutcome
 * 后，pass/fail 原样、裸 skip 归 not_applicable，分母不变。
 */
function calcEvaluatedCount(traces: ExecutionTrace[]): number {
  let evaluated = 0;
  for (const t of traces) {
    const n = normalizeTraceOutcome(t);
    if (n.execution === 'completed' && (n.finding === 'pass' || n.finding === 'fail' || n.finding === 'unknown')) {
      evaluated++;
    }
  }
  return evaluated;
}

/**
 * 计算通过率（evaluated 分母，skip 类不进分母）
 */
function calcPassRate(traces: ExecutionTrace[]): number {
  const evaluated = calcEvaluatedCount(traces);
  if (evaluated === 0) return 0;
  let passCount = 0;
  for (const t of traces) {
    const n = normalizeTraceOutcome(t);
    if (n.execution === 'completed' && n.finding === 'pass') passCount++;
  }
  return passCount / evaluated;
}

/**
 * 生成统计汇总
 *
 * 纯计算，零 Token 成本。判定住在这里，`TraceAnalyzer.summarize()` 只是转发（ADR-0020）——
 * 只要数据的消费端（`status`）直调本函数，不必为它构造带 mkdir 副作用的 collector。
 */
export function summarizeTraces(traces: ExecutionTrace[]): TraceSummary[] {
  // 按约束 ID 分组
  const grouped = groupByKey(traces, t => t.constraintId);

  const summaries: TraceSummary[] = [];

  for (const [constraintId, group] of grouped) {
    // 提取严重性（从第一条 trace）
    const severity = group[0].severity;

    // 计算时间范围
    const timeRange = timeRangeOf(group.map(t => t.timestamp));

    // 单次遍历：先经 normalizeTraceOutcome 归一（v1/v2 混合文件统一口径，ADR-0046），
    // 再分桶计数。skipCount 保持旧语义 = 非 pass/fail 总行数（v1 数据上逐条等价）。
    const totalChecks = group.length;
    let passCount = 0, failCount = 0, ignoreCount = 0, skipCount = 0;
    let notApplicableCount = 0, unknownCount = 0, notRunCount = 0, failedCount = 0;
    const schemaVersionBaseline = { v1: 0, v2: 0 };
    const sourceBaseline: Record<string, number> = {};
    for (const t of group) {
      const n = normalizeTraceOutcome(t);
      if (n.execution === 'completed' && n.finding === 'pass') passCount++;
      else if (n.execution === 'completed' && n.finding === 'fail') failCount++;
      else skipCount++;
      if (n.execution === 'completed' && n.finding === 'not_applicable') notApplicableCount++;
      else if (n.execution === 'completed' && n.finding === 'unknown') unknownCount++;
      else if (n.execution === 'not_run') notRunCount++;
      else if (n.execution === 'failed') failedCount++;
      if (t.userAction === 'ignore') ignoreCount++;
      schemaVersionBaseline[traceSchemaVersion(t)]++;
      const src = t.source ?? 'unknown';
      sourceBaseline[src] = (sourceBaseline[src] ?? 0) + 1;
    }

    // 计算比率（分母 = 实际评估次数：pass + fail + unknown）
    const evaluatedChecks = calcEvaluatedCount(group);
    const passRate = evaluatedChecks > 0 ? passCount / evaluatedChecks : 0;
    const failRate = evaluatedChecks > 0 ? failCount / evaluatedChecks : 0;

    // 计算趋势
    const recentTrend = calculateTrend(group);

    summaries.push({
      constraintId,
      severity,
      timeRange,
      totalChecks,
      passCount,
      failCount,
      skipCount,
      ignoreCount,
      passRate,
      failRate,
      recentTrend,
      evaluatedChecks,
      notApplicableCount,
      unknownCount,
      notRunCount,
      failedCount,
      schemaVersionBaseline,
      sourceBaseline,
    });
  }

  return summaries;
}

/**
 * 检测异常
 *
 * 基于阈值检测异常模式。阈值来自参数而非实例状态（ADR-0020）：省略 `config`
 * （或只给 `thresholds: {}`）时回落 `DEFAULT_CONFIG.thresholds` 的缺省口径。
 */
export function detectTraceAnomalies(
  summaries: TraceSummary[],
  config?: Partial<TraceAnalyzerConfig>
): TraceAnomaly[] {
  const anomalies: TraceAnomaly[] = [];
  // 阈值缺省由 DEFAULT_CONFIG 供给（satisfies 保住字面量非可选类型，无需断言）；
  // 调用方显式传 undefined/缺槽时回落缺省，不穿透成运行期 undefined 比较
  const failRateThreshold =
    config?.thresholds?.failRate ?? DEFAULT_CONFIG.thresholds.failRate;

  for (const summary of summaries) {
    // 检测失败率上升
    if (summary.failRate > failRateThreshold && summary.recentTrend === 'rising') {
      anomalies.push({
        type: 'rising_fail_rate',
        constraintId: summary.constraintId,
        severity: summary.severity,
        message: `约束 ${summary.constraintId} 失败率 ${Math.round(summary.failRate * 100)}% 且趋势上升`,
        data: {
          currentRate: summary.failRate,
          threshold: failRateThreshold,
          trend: 'rising',
        },
        detectedAt: Date.now(),
        suggestedAction: 'diagnose',
      });
    }

    // 检测低通过率
    if (summary.passRate < 0.3) {
      anomalies.push({
        type: 'low_pass_rate',
        constraintId: summary.constraintId,
        severity: summary.severity,
        message: `约束 ${summary.constraintId} 通过率 ${Math.round(summary.passRate * 100)}%，低于 30%`,
        data: {
          currentRate: summary.passRate,
          threshold: 0.3,
          trend: summary.recentTrend,
        },
        detectedAt: Date.now(),
        suggestedAction: 'adjust_threshold',
      });
    }
  }

  return anomalies;
}

/**
 * Trace 分析器
 *
 * 使用方式：
 * ```typescript
 * const analyzer = new TraceAnalyzer(collector);
 * const { summaries, skippedLines } = analyzer.analyzeRecentReport(24);
 * const anomalies = analyzer.detectAnomalies(summaries);
 * ```
 */
export class TraceAnalyzer {
  private config: TraceAnalyzerConfig;
  private collector: TraceCollector;

  constructor(collector: TraceCollector, config?: Partial<TraceAnalyzerConfig>) {
    this.collector = collector;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * 分析最近 N 小时的 traces，并带出坏行计数（harness#100 报告入口）
   *
   * `skippedLines` 是**文件级口径**：坏行没有 timestamp 归不进时间窗，
   * 既不能按窗丢弃、也无法由消费方从 summaries 反推（客户端分不开
   * 「被窗过滤掉的合法行」与「损坏行」）。
   */
  analyzeRecentReport(hours: number): { summaries: TraceSummary[]; skippedLines: number } {
    const start = Date.now() - hours * 3600 * 1000;
    const { traces, skippedLines } = this.collector.readReport({
      timeRange: { start, end: Date.now() },
    });

    return { summaries: summarizeTraces(traces), skippedLines };
  }

  /**
   * 检测异常
   *
   * 基于阈值检测异常模式
   *
   * ADR-0020：判定本体在模块级 `detectTraceAnomalies()`（阈值经参数传入），
   * 此处只是类壳转发。
   */
  detectAnomalies(summaries: TraceSummary[]): TraceAnomaly[] {
    return detectTraceAnomalies(summaries, this.config);
  }
}
