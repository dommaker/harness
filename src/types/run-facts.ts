/**
 * 五轴检查事实类型（ADR-0044）
 *
 * 跨领域一手规范核验（SARIF 2.1.0 result.kind/level、GitHub Checks status/conclusion、
 * Kubernetes Condition status/reason、XACML 决策代数）后的最小采用集：核心只产出
 * 前三轴——执行状态（execution）、检查结果（finding）、严重级别（severity），
 * 外加机器可读原因码（ReasonCode，对齐 K8s Condition.reason）。
 *
 * 政策决定（allow/warn/review/deny）由消费方 Adapter 按事实与 required 计算，
 * 业务放行（canProceed）仅下游业务编排方——harness 核心不返回 allowed/canProceed。
 *
 * 不变量（合法组合，ADR-0044）：
 * - execution !== 'completed' 时 finding 必须缺省；
 * - finding !== 'fail' 时 severity 必须缺省（对齐 SARIF §3.27.10）；
 * - 工具/配置故障（execution='failed'）与对象违规（finding='fail'）分开：
 *   executionSuccessful=false 只表达前者，不表达后者，也不表达证据不足；
 * - required 项 execution='failed'/'not_run' 或 finding='unknown' 时
 *   evaluationComplete=false（永不自动放行）；已知 fail 不影响 evaluationComplete。
 */

/**
 * 执行状态轴：检查跑了吗？工具自身故障了吗？
 * （对齐 SARIF invocation.executionSuccessful 与 GitHub Checks status）
 */
export type ExecutionState = 'not_run' | 'completed' | 'failed';

/**
 * 检查结果轴：跑完后，对象合规吗？还是无法判定/不适用？
 * 仅在实际评估后存在（execution='completed' 时必填）。
 * （对齐 SARIF result.kind 与 K8s Condition.status；unknown 即原 incomplete）
 */
export type FindingKind = 'pass' | 'fail' | 'not_applicable' | 'unknown';

/**
 * 机器可读原因码（对齐 K8s Condition.reason 的 CamelCase 惯例）
 *
 * 词表按执行状态分组（ADR-0044）：
 * - not_run：FailFastStopped（fail-fast 中断未轮到）/ ReadOnlyPolicy（策略拒绝执行）
 * - unknown：EvidenceMissing（证据不可得）/ ChangedFilesNotWired（变更清单未接线）/
 *   MtimeTie（证据与变更同刻，不可判定）
 * - not_applicable：ConventionAbsent（约定未采用/无目标）
 * - failed：CheckerException（checker 执行抛错）/ ConfigInvalid（配置/注册表故障）/
 *   CheckerUnregistered（gate 通道未注册 checker）/ CommandSpawnFailed（命令启动失败）/
 *   CommandTimedOut（命令超时被杀）
 *
 * （ADR-0045：CommandSpawnFailed / CommandTimedOut 为 Phase 3 新增——检查点命令族
 * 经 CommandExecutionPolicy 执行后，spawn/timeout 等执行通道故障与对象检查 fail
 * 分开上报，二者归 failed 组；命令非零退出仍算对象 fail，不算工具故障。）
 */
export type ReasonCode =
  | 'FailFastStopped'
  | 'ReadOnlyPolicy'
  | 'EvidenceMissing'
  | 'ChangedFilesNotWired'
  | 'MtimeTie'
  | 'ConventionAbsent'
  | 'CheckerException'
  | 'ConfigInvalid'
  | 'CheckerUnregistered'
  | 'CommandSpawnFailed'
  | 'CommandTimedOut';

/** not_run 原因码组 */
export const NOT_RUN_REASON_CODES: readonly ReasonCode[] = ['FailFastStopped', 'ReadOnlyPolicy'];

/** unknown（无法判定）原因码组——「没查成」≠「查了合规」 */
export const UNKNOWN_REASON_CODES: readonly ReasonCode[] = [
  'EvidenceMissing',
  'ChangedFilesNotWired',
  'MtimeTie',
];

/** not_applicable（约定未采用）原因码组——唯一允许保持「不阻断且不计未评估」的 skip */
export const NOT_APPLICABLE_REASON_CODES: readonly ReasonCode[] = ['ConventionAbsent'];

/** 工具/配置故障原因码组——execution='failed'，与对象违规分开 */
export const FAILURE_REASON_CODES: readonly ReasonCode[] = [
  'CheckerException',
  'ConfigInvalid',
  'CheckerUnregistered',
  'CommandSpawnFailed',
  'CommandTimedOut',
];

/**
 * 单条检查事实（前三轴 + 原因码 + 证据）
 */
export interface CheckFact {
  /** 规则 ID（约束 id 或 `<checkpointId>/<checkId>`） */
  ruleId: string;
  /** 是否必需项（约束 severity='error' / checkpoint check.required 缺省 true） */
  required: boolean;
  /** 执行状态轴 */
  execution: ExecutionState;
  /** 检查结果轴：execution='completed' 时必填，其余执行状态必须缺省 */
  finding?: FindingKind;
  /** 严重级别轴：仅 finding='fail' 时必填（SARIF §3.27.10 对齐） */
  severity?: 'error' | 'warning' | 'info';
  /** 机器可读原因码：execution !== 'completed' 或 finding='unknown'/'not_applicable' 时必填 */
  reasonCode?: ReasonCode;
  /** 证据行（自描述；未评估与 not_applicable 恒为空） */
  evidence: string[];
}

/**
 * 一次 run 的事实报告（schemaVersion 2；与旧 trace 的 skip/satisfied 语义并存期按版本区分）
 *
 * - executionSuccessful：工具/配置是否无故障——对象 fail、finding=unknown、
 *   策略 not_run 都不改变此值；仅 execution='failed' 置 false。
 * - evaluationComplete：required 项是否存在 failed/unknown/not_run——false 时
 *   任何消费方不得产生放行结论；已知 fail（查实的违规）不影响此值。
 * - items：trigger 未命中的规则不生成 item，也不进任何 evaluated 统计。
 */
export interface RunFactReport {
  schemaVersion: 2;
  /** 本 run 唯一 ID（一次 run 一份，故障诊断携带） */
  runId: string;
  /** 调用来源（基线分源统计） */
  source: 'cli' | 'http' | 'mcp' | 'library';
  /** 本次生效配置（merged config + 执行策略）的内容哈希 */
  policyHash: string;
  /** 工具/配置是否无故障（任一 execution='failed' 即 false） */
  executionSuccessful: boolean;
  /** required 项是否全部完成可判定的评估（failed/unknown/not_run 即 false） */
  evaluationComplete: boolean;
  /** 检查事实清单（trigger 未命中无 item） */
  items: CheckFact[];
}

/**
 * 汇总事实清单为 run 级结论（唯一口径：executionSuccessful / evaluationComplete 的
 * 计算不收在消费方各自实现里）
 */
export function summarizeRunFacts(items: CheckFact[]): {
  executionSuccessful: boolean;
  evaluationComplete: boolean;
} {
  return {
    executionSuccessful: !items.some(item => item.execution === 'failed'),
    evaluationComplete: !items.some(
      item =>
        item.required &&
        (item.execution === 'failed' ||
          item.execution === 'not_run' ||
          item.finding === 'unknown')
    ),
  };
}
