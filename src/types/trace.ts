/**
 * Execution Trace 类型定义
 *
 * 轻量设计：只记录核心信息，零 Token 成本
 *
 * schemaVersion（ADR-0046）：
 * - v1 = 无 schemaVersion 字段的历史行（result: pass/fail/skip 三态，skip 语义混合）；
 * - v2 = 带 schemaVersion: 2 的新行：execution/finding/reasonCode 五轴字段齐全，
 *   同时**保留** v1 旧字段（constraintId/result/skipReason 等）供旧读取方兼容。
 *   读取侧一律经 `normalizeTraceOutcome()` 归一到五轴，v1 行按 reasonCode 分组映射
 *   （无 reasonCode 的裸 skip 归 not_applicable 组，与 facts.ts 的兼容口径一致）。
 */

import type { ExecutionState, FindingKind, ReasonCode } from './run-facts';
import {
  FAILURE_REASON_CODES,
  NOT_APPLICABLE_REASON_CODES,
  NOT_RUN_REASON_CODES,
  UNKNOWN_REASON_CODES,
} from './run-facts';

/**
 * 默认 trace 文件路径（项目相对片段——**不是**可直接打开的路径）
 *
 * 读写双方都必须把它锚到项目根（`path.resolve(projectPath, DEFAULT_TRACE_FILE)`，
 * harness#139）。采集器侧的锚定在 `TraceCollector` 构造内完成（传 `projectPath` 即可）；
 * 需要自定义路径时使用 `TraceCollectorConfig.traceFile`（相对值同样按 projectPath 解析）。
 */
export const DEFAULT_TRACE_FILE = '.harness/logs/traces.log';

/**
 * 约束执行 Trace
 *
 * 设计原则：
 * - 只记录核心字段（零 Token）
 * - 不记录代码片段（需要时从 git diff 获取）
 * - 不记录决策路径（需要时从 execution logs 获取）
 * - 例外（harness#119）：判定证据允许记录——路径级依据不是代码片段，
 *   而没有它，一条恒红的约束在统计侧根本无法回答「红在哪」
 */
export interface ExecutionTrace {
  // ========================================
  // 核心字段（必须）
  // ========================================

  /** 约束 ID */
  constraintId: string;

  /** 约束严重性（ADR-0029：显式 severity 取代三层 level 命名） */
  severity: 'error' | 'warning' | 'info';

  /** 检查时间（Unix timestamp） */
  timestamp: number;

  /** 检查结果（skip = 约定未采用/证据未接线，未评估；不计 pass/fail 分母） */
  result: 'pass' | 'fail' | 'skip';

  // ========================================
  // 轻量上下文（可选）
  // ========================================

  /** 操作类型（触发条件） */
  operation?: string;

  /** 项目路径（用于区分多项目） */
  projectPath?: string;

  /** 会话 ID（用于追踪同一会话的多次检查） */
  sessionId?: string;

  /**
   * 判定证据行（harness#119）
   *
   * 只落 checker 给出的路径级依据（如未登记文件清单），由 checker 截断条数；
   * 不落 pass 结果的空数组，避免无信息记录膨胀 JSONL。
   */
  evidence?: string[];

  /**
   * 跳过原因（harness#182；仅 result='skip' 时可能携带）
   *
   * 「未评估」必须可统计：降级跳过（输入不可得/检查器失效）与约定未采用
   * 在结果面上靠本字段区分，失效计数由此可聚合成代理信号。
   */
  skipReason?: string;

  // ========================================
  // 用户响应（可选，用于诊断）
  // ========================================

  /** 用户如何响应失败 */
  userAction?: 'bypass' | 'fix' | 'ignore' | 'request_help';

  /** 用户绕过理由（如果用户绕过） */
  bypassReason?: string;

  // ========================================
  // v2 字段（ADR-0046；schemaVersion=2 时携带，旧字段仍写供兼容）
  // ========================================

  /** trace 模式版本：v1 行缺省（无此字段），v2 行恒为 2 */
  schemaVersion?: 2;

  /** 本 run 唯一 ID（RunFactory 装配注入；故障诊断携带 runId 定位） */
  runId?: string;

  /** 调用来源（cli/http/mcp/library；基线分源统计） */
  source?: 'cli' | 'http' | 'mcp' | 'library';

  /** 执行状态轴（checker 崩溃='failed'；策略未执行='not_run'；正常='completed'） */
  execution?: ExecutionState;

  /** 检查结果轴（仅 execution='completed' 时携带） */
  finding?: FindingKind;

  /** 机器可读原因码（五轴 ReasonCode 词表） */
  reasonCode?: ReasonCode;

  /**
   * 变更清单接线时的文件数（反激励信号，ADR-0046）
   *
   * 仅 context.changedFiles 已接线（非 undefined）时携带：0 = 调用方显式声称
   * 「本次无变更」——`changedFiles=[]` 占比的采集面；未接线不携带（ absence ≠ 0 ）。
   */
  changedFilesCount?: number;
}

/**
 * trace 行归一化结果（v1 兼容映射后的五轴视图）
 *
 * 读取侧（usage-report / TraceAnalyzer / status）不直接读 result/skip 字段，
 * 一律经 `normalizeTraceOutcome()` 得到本形状再统计。
 */
export interface NormalizedTraceOutcome {
  execution: ExecutionState;
  /** 仅 execution='completed' 时存在 */
  finding?: FindingKind;
  reasonCode?: ReasonCode;
}

/**
 * trace 行 → 五轴归一化（ADR-0046：v1/v2 混合文件的统一读取口径）
 *
 * - v2 行（带 execution）：原样采用（信任写入侧不变量）；
 * - v1 行按 result + reasonCode 映射：
 *   - reasonCode 故障组 → failed（checker 崩溃写成 skip 的旧行也归这里）；
 *   - pass/fail → completed + pass/fail；
 *   - skip + not_run 组 → not_run；skip + unknown 组 → completed + unknown；
 *   - skip + 其余（ConventionAbsent 或无 reasonCode 的历史行）→ completed + not_applicable。
 *
 * 与 core/run-facts/facts.ts 的 constraintResultToFact 分组口径逐条一致：
 * 同一份结果经写入侧或读取侧归一，必得同一五轴分类。
 */
export function normalizeTraceOutcome(trace: ExecutionTrace): NormalizedTraceOutcome {
  if (trace.execution) {
    const { execution, finding, reasonCode } = trace;
    return finding ? { execution, finding, reasonCode } : { execution, reasonCode };
  }
  const reasonCode = trace.reasonCode;
  if (reasonCode && FAILURE_REASON_CODES.includes(reasonCode)) {
    return { execution: 'failed', reasonCode };
  }
  if (trace.result === 'pass') return { execution: 'completed', finding: 'pass', reasonCode };
  if (trace.result === 'fail') return { execution: 'completed', finding: 'fail', reasonCode };
  // v1 skip 行
  if (reasonCode && NOT_RUN_REASON_CODES.includes(reasonCode)) {
    return { execution: 'not_run', reasonCode };
  }
  if (reasonCode && UNKNOWN_REASON_CODES.includes(reasonCode)) {
    return { execution: 'completed', finding: 'unknown', reasonCode };
  }
  // ConventionAbsent、其余未识 reasonCode 与历史裸 skip 行：约定未采用组
  if (reasonCode && !NOT_APPLICABLE_REASON_CODES.includes(reasonCode)) {
    // 词表外的 reasonCode 按 unknown 组兜底——「没查成」不得误归「约定未采用」
    return { execution: 'completed', finding: 'unknown', reasonCode };
  }
  return { execution: 'completed', finding: 'not_applicable', reasonCode };
}

/**
 * trace 行的模式版本（基线按版本分开的口径）
 *
 * v2 行 = 带 schemaVersion: 2 或带 execution 字段；其余归 v1（含历史坏行修复后的合法行）。
 */
export function traceSchemaVersion(trace: ExecutionTrace): 'v1' | 'v2' {
  return trace.schemaVersion === 2 || trace.execution ? 'v2' : 'v1';
}

/**
 * trace 写入延迟统计（TraceCollector.getWriteStats，进程内可测面）
 *
 * 逐条 record() 的 appendJsonl 耗时累计——CLI status/report 是新进程读不到本统计
 * （那是真实的采集边界，不是 0）；内嵌消费方（长驻进程）经本面拿到真实写入延迟。
 */
export interface TraceWriteStats {
  /** 累计写入条数 */
  writes: number;
  /** 累计写入耗时（ms） */
  totalMs: number;
  /** 平均单次写入耗时（ms；writes=0 时为 0） */
  avgMs: number;
  /** 单次最大写入耗时（ms） */
  maxMs: number;
}

/**
 * Trace 统计汇总
 *
 * 纯计算结果，零 Token 成本
 */
export interface TraceSummary {
  /** 约束 ID */
  constraintId: string;

  /** 约束严重性 */
  severity: 'error' | 'warning' | 'info';

  /** 统计时间范围 */
  timeRange: {
    start: number;
    end: number;
  };

  // ========================================
  // 核心统计
  // ========================================

  /** 总检查次数 */
  totalChecks: number;

  /** 通过次数 */
  passCount: number;

  /** 失败次数 */
  failCount: number;

  /** 跳过次数（ADR-0001：约定未采用/证据未接线；不计入 pass/fail 率分母） */
  skipCount?: number;

  // ========================================
  // 五轴分类计数（ADR-0046：v1/v2 归一后分开统计）
  // ========================================

  /** 实际评估次数（pass + fail + unknown；not_applicable/not_run/failed/裸 skip 不进分母） */
  evaluatedChecks?: number;

  /** 约定未采用（not_applicable 组） */
  notApplicableCount?: number;

  /** 没查成/无法判定（unknown 组——进集成健康，不产生退休候选） */
  unknownCount?: number;

  /** 策略未执行（not_run 组——不进 evaluated） */
  notRunCount?: number;

  /** 工具/配置故障（failed 组——进集成健康，不产生退休候选） */
  failedCount?: number;

  /** trace 版本分布（本约束的基线分版本口径） */
  schemaVersionBaseline?: { v1: number; v2: number };

  /** 调用来源分布（本约束的基线分源口径；无 source 字段的历史行归 unknown） */
  sourceBaseline?: Record<string, number>;

  /** 用户忽略次数 */
  ignoreCount: number;

  // ========================================
  // 比率统计
  // ========================================

  /** 通过率 (0-1) */
  passRate: number;

  /** 失败率 (0-1) */
  failRate: number;

  // ========================================
  // 趋势分析
  // ========================================

  /** 最近趋势 */
  recentTrend: 'stable' | 'rising' | 'falling';

  /** 对比上一周期的变化 */
  changeFromLastPeriod?: {
    passRateDelta: number;
    failRateDelta: number;
  };
}

/**
 * 异常检测结果
 */
export interface TraceAnomaly {
  /** 异常类型 */
  type:
    | 'rising_fail_rate'      // 失败率上升
    | 'low_pass_rate';        // 通过率过低

  /** 约束 ID */
  constraintId: string;

  /** 约束严重性 */
  severity: 'error' | 'warning' | 'info';

  /** 异常描述 */
  message: string;

  /** 相关数据 */
  data: {
    currentRate: number;
    threshold: number;
    trend?: 'rising' | 'falling' | 'stable';
  };

  /** 检测时间 */
  detectedAt: number;

  /** 建议的下一步 */
  suggestedAction?: 'diagnose' | 'adjust_threshold' | 'notify_user';
}

/**
 * Trace 过滤条件
 */
export interface TraceFilter {
  /** 约束 ID（可选，不指定则查全部） */
  constraintId?: string;

  /** 约束严重性（可选） */
  severity?: 'error' | 'warning' | 'info';

  /** 结果类型（可选） */
  result?: 'pass' | 'fail' | 'skip';

  /** 时间范围（可选） */
  timeRange?: {
    start: number;
    end: number;
  };

  /** 项目路径（可选） */
  projectPath?: string;

  /** 会话 ID（可选） */
  sessionId?: string;
}

/**
 * Trace 收集器配置
 */
export interface TraceCollectorConfig {
  /**
   * 项目根（harness#139，#95 约定的落地形状）
   *
   * 给了 → 缺省/相对的 `traceFile` 按它解析（`path.resolve(projectPath, traceFile)`），
   * 从别处带 `--project-path` 跑时 trace 落进目标项目；
   * 不给 → 保持 cwd 解析现状（跨仓消费者的兼容面，不是遗漏）。
   */
  projectPath?: string;

  /** Trace 文件路径（绝对值原样；相对值按 projectPath 解析，无 projectPath 时按 cwd） */
  traceFile?: string;

  /** 最大文件大小（字节），超出则滚动 */
  maxFileSize?: number;

  /** 是否启用（默认 true） */
  enabled?: boolean;
}

/**
 * 分析器配置
 */
export interface TraceAnalyzerConfig {
  /** 异常阈值 */
  thresholds?: {
    failRate?: number;       // 失败率阈值，默认 0.5
  };
}