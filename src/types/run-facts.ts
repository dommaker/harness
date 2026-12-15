/**
 * 五轴检查事实类型（ADR-0044；Phase 2 起 CheckFact 为判别联合，合法组合编译期保证）
 *
 * 跨领域一手规范核验（SARIF 2.1.0 result.kind/level、GitHub Checks status/conclusion、
 * Kubernetes Condition status/reason、XACML 决策代数）后的最小采用集：核心只产出
 * 前三轴——执行状态（execution）、检查结果（finding）、严重级别（severity），
 * 外加机器可读原因码（ReasonCode，对齐 K8s Condition.reason）。
 *
 * 政策决定（allow/warn/review/deny）由消费方 Adapter 按事实与 required 计算，
 * 业务放行（canProceed）仅下游业务编排方——harness 核心不返回 allowed/canProceed。
 *
 * CheckFact 是 discriminated union（2026-12-12 rewrite §5.2 Phase 2 收紧）：旧可选字段
 * 接口把合法组合约定留在注释里，非法组合（failed 带 finding、pass 带 severity、
 * reasonCode 与 execution/finding 错配）编译期不可表达：
 * - ToolFailureFact：execution='failed'（工具/配置故障）——无 finding/severity 轴，
 *   reasonCode 必填且限故障组；
 * - NotRunFact：execution='not_run'（fail-fast 中断/策略拒绝执行）——无 finding/severity
 *   轴，reasonCode 必填且限 not_run 组；
 * - PassFact：completed + pass——无 severity/reasonCode；
 * - ViolationFact：completed + fail——severity 必填（SARIF §3.27.10 对齐），无 reasonCode；
 * - UnknownFact：completed + unknown（证据不足，「没查成」≠「查了合规」）——reasonCode
 *   必填且限 unknown 组；
 * - NotApplicableFact：completed + not_applicable（约定未采用）——reasonCode 必填
 *   （ConventionAbsent）。
 *
 * 不变量（合法组合，ADR-0044）：
 * - execution !== 'completed' 时 finding 必须缺省；
 * - finding !== 'fail' 时 severity 必须缺省（对齐 SARIF §3.27.10）；
 * - 工具/配置故障（execution='failed'）与对象违规（finding='fail'）分开：
 *   executionSuccessful=false 只表达前者，不表达后者，也不表达证据不足；
 * - required 项 execution='failed'/'not_run' 或 finding='unknown' 时
 *   evaluationComplete=false（永不自动放行）；已知 fail 不影响 evaluationComplete；
 *   evaluationComplete=true 仅限本次声明范围内所选 required 项均已判定，不代表业务最低检查集。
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
 * not_run 原因码组（fail-fast 中断未轮到 / 策略拒绝执行）
 */
export type NotRunReasonCode = 'FailFastStopped' | 'ReadOnlyPolicy';

/**
 * unknown（无法判定）原因码组——「没查成」≠「查了合规」
 */
export type UnknownReasonCode = 'EvidenceMissing' | 'ChangedFilesNotWired' | 'MtimeTie';

/**
 * not_applicable（约定未采用/无目标）原因码组
 */
export type NotApplicableReasonCode = 'ConventionAbsent';

/**
 * 工具/配置故障原因码组——execution='failed'，与对象违规分开
 * （ADR-0045：CommandSpawnFailed / CommandTimedOut 为检查点命令族执行通道故障，
 * 命令非零退出仍算对象 fail，不算工具故障）
 */
export type FailureReasonCode =
  | 'CheckerException'
  | 'ConfigInvalid'
  | 'CheckerUnregistered'
  | 'CommandSpawnFailed'
  | 'CommandTimedOut';

/**
 * 机器可读原因码（对齐 K8s Condition.reason 的 CamelCase 惯例）
 *
 * 词表按执行状态分组（ADR-0044），分组类型见上；组常量见下。
 */
export type ReasonCode =
  | NotRunReasonCode
  | UnknownReasonCode
  | NotApplicableReasonCode
  | FailureReasonCode;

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
 * CheckFact 公共字段（判别联合各成员共享）
 */
interface CheckFactBase {
  /** 规则 ID（约束 id 或 `<checkpointId>/<checkId>`） */
  ruleId: string;
  /** 是否必需项（约束 severity='error' / checkpoint check.required 缺省 true） */
  required: boolean;
  /** 非空人读消息（fail 规则文案 / skip 原因 / checker 故障详情；未提供或空串时省略） */
  message?: string;
  /** 证据行（自描述；未评估与 not_applicable 恒为空） */
  evidence: string[];
}

/**
 * 工具/配置故障事实：execution='failed'
 *
 * checker 执行抛错 / 配置或注册表故障 / 命令 spawn、超时等执行通道故障——
 * 只表达「工具没查成」，不表达对象违规，也不表达证据不足。
 * finding/severity 轴不存在（never：消费方旧代码读这两个键仍编译通过，恒 undefined）。
 */
export interface ToolFailureFact extends CheckFactBase {
  execution: 'failed';
  finding?: never;
  severity?: never;
  reasonCode: FailureReasonCode;
}

/**
 * 未执行事实：execution='not_run'（fail-fast 中断未轮到 / read-only 策略拒绝执行）
 *
 * 没执行就没有判定轴——不是 completed+unknown。
 */
export interface NotRunFact extends CheckFactBase {
  execution: 'not_run';
  finding?: never;
  severity?: never;
  reasonCode: NotRunReasonCode;
}

/** 通过事实：completed + pass，无 severity（SARIF §3.27.10 对齐） */
export interface PassFact extends CheckFactBase {
  execution: 'completed';
  finding: 'pass';
  severity?: never;
  reasonCode?: never;
}

/** 查实违规事实：completed + fail，severity 必填（error/warning/info） */
export interface ViolationFact extends CheckFactBase {
  execution: 'completed';
  finding: 'fail';
  severity: 'error' | 'warning' | 'info';
  reasonCode?: never;
}

/**
 * 无法判定事实：completed + unknown——评估动作完成但证据不足
 * （证据缺失 / 变更清单未接线 / 证据与变更同刻），「没查成」≠「查了合规」
 */
export interface UnknownFact extends CheckFactBase {
  execution: 'completed';
  finding: 'unknown';
  severity?: never;
  reasonCode: UnknownReasonCode;
}

/** 约定未采用事实：completed + not_applicable（唯一不阻断且不计未评估的 skip） */
export interface NotApplicableFact extends CheckFactBase {
  execution: 'completed';
  finding: 'not_applicable';
  severity?: never;
  reasonCode: NotApplicableReasonCode;
}

/**
 * 单条检查事实（前三轴 + 原因码 + 非空人读 message + 证据；判别联合，合法组合编译期不可违反）
 */
export type CheckFact =
  | ToolFailureFact
  | NotRunFact
  | PassFact
  | ViolationFact
  | UnknownFact
  | NotApplicableFact;

/**
 * 一次 run 的事实报告（schemaVersion 2；与旧 trace 的 skip/satisfied 语义并存期按版本区分）
 *
 * - executionSuccessful：工具/配置是否无故障——对象 fail、finding=unknown、
 *   策略 not_run 都不改变此值；仅 execution='failed' 置 false。
 * - evaluationComplete：只表示本次 trigger/preset/disabled 声明范围内所选 required 项
 *   是否存在 failed/unknown/not_run。空选择合法（可为 true）；已知 fail（查实的违规）
 *   不影响此值。它不代表业务最低检查集已跑齐，不能单独授权业务完成；
 *   false 时任何消费方不得产生放行结论。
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
  /**
   * 本次声明范围内所选 required 项是否全部完成可判定评估（failed/unknown/not_run 即 false）；
   * 空选择合法为 true，不代表业务最低检查集，不能单独授权完成；false 时不得放行
   */
  evaluationComplete: boolean;
  /** 检查事实清单（trigger 未命中无 item） */
  items: CheckFact[];
}

/**
 * 汇总事实清单为 run 级结论（唯一口径：executionSuccessful / evaluationComplete 的
 * 计算不收在消费方各自实现里）。只对传入的已选项汇总，不推断或补全业务最低检查集。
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
