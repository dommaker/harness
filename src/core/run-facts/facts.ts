/**
 * 检查事实映射（ADR-0044：旧结果形状 → 五轴 CheckFact）
 *
 * 约束结果（ConstraintResult）在此归一映射为事实面。
 * 映射是纯函数：同一旧结果必得同一事实，新旧等价测试据此
 * 对撞。trigger 未命中的规则在编排层就不产生旧结果，自然无 item（ADR-0044
 * 「trigger 未命中不制造 N/A」）。
 */

import type { ConstraintResult } from '../../types/constraint';
import type {
  CheckFact,
  FailureReasonCode,
  NotRunReasonCode,
  ReasonCode,
  RunFactReport,
  UnknownReasonCode,
} from '../../types/run-facts';
import { summarizeRunFacts } from '../../types/run-facts';
import { FAILURE_REASON_CODES, NOT_RUN_REASON_CODES } from '../../types/run-facts';

/**
 * 约束结果 → 检查事实
 *
 * 分类口径（与 ConstraintChecker 产出对齐）：
 * - reasonCode 为故障组（CheckerException/ConfigInvalid/CheckerUnregistered）
 *   → execution='failed'，finding 缺省（工具/配置故障 ≠ 对象违规）；
 * - skipped + ConventionAbsent（或未带原因码的旧形状）→ completed + not_applicable；
 * - skipped + ReadOnlyPolicy → not_run；
 * - 其余 skipped（EvidenceMissing/ChangedFilesNotWired/MtimeTie）→ completed + unknown；
 * - 正常评估 → completed + pass/fail（fail 带 severity，SARIF §3.27.10 对齐）。
 */
export function constraintResultToFact(result: ConstraintResult): CheckFact {
  const base = {
    ruleId: result.id,
    required: result.severity === 'error',
    ...(result.message ? { message: result.message } : {}),
    evidence: [] as string[],
  };

  if (result.reasonCode && FAILURE_REASON_CODES.includes(result.reasonCode)) {
    // 组常量按宽类型（readonly ReasonCode[]）声明保持公共面不变，命中后窄化到故障组
    return {
      ...base,
      execution: 'failed',
      reasonCode: result.reasonCode as FailureReasonCode,
      evidence: result.error ? [result.error] : [],
    };
  }

  if (result.skipped) {
    const reasonCode: ReasonCode = result.reasonCode ?? 'ConventionAbsent';
    if (NOT_RUN_REASON_CODES.includes(reasonCode)) {
      return { ...base, execution: 'not_run', reasonCode: reasonCode as NotRunReasonCode };
    }
    if (reasonCode === 'ConventionAbsent') {
      return { ...base, execution: 'completed', finding: 'not_applicable', reasonCode };
    }
    // unknown 组：评估动作完成但无法判定（证据缺失/变更清单未接线/同刻）
    return {
      ...base,
      execution: 'completed',
      finding: 'unknown',
      reasonCode: reasonCode as UnknownReasonCode,
    };
  }

  if (result.satisfied) {
    return { ...base, execution: 'completed', finding: 'pass', evidence: result.evidence ?? [] };
  }
  return {
    ...base,
    execution: 'completed',
    finding: 'fail',
    severity: result.severity,
    evidence: result.evidence ?? [],
  };
}

/**
 * 组装 run 级事实报告（executionSuccessful / evaluationComplete 唯一计算口，
 * 不收在消费方各自实现里——见 types/run-facts.ts 的 summarizeRunFacts）
 */
export function buildRunFactReport(input: {
  runId: string;
  source: RunFactReport['source'];
  policyHash: string;
  items: CheckFact[];
}): RunFactReport {
  const summary = summarizeRunFacts(input.items);
  return {
    schemaVersion: 2,
    runId: input.runId,
    source: input.source,
    policyHash: input.policyHash,
    executionSuccessful: summary.executionSuccessful,
    evaluationComplete: summary.evaluationComplete,
    items: input.items,
  };
}
