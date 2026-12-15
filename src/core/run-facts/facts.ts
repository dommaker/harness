/**
 * 检查事实映射与唯一分类口（ADR-0044 / Phase 2）
 *
 * - `classifyCheckOutcome` / `classifyCheckFault`：runner 每条检查只调一次，
 *   同时产出五轴 `CheckFact` 与旧 `ConstraintResult`；trace、report、CLI 与包根
 *   快捷函数全部复用该产物，不再各自分类。
 * - `constraintResultToFact`：旧 `ConstraintResult` → `CheckFact` 的兼容 adapter，
 *   供旧形状数据归一使用。
 * trigger 未命中的规则在编排层就不进入循环，自然无 item（不制造 N/A 或幽灵项）。
 */

import type { Constraint, ConstraintResult } from '../../types/constraint';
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
import { ConstraintCheckFaultError, type NormalizedOutcome } from '../constraints/checkers/types';

/**
 * runner 单条检查的双出口产物：五轴事实 + 旧形状结果。
 * 分类只在此处发生一次，trace / report / CLI / 快捷函数全部复用同一产物。
 */
export interface CheckExecution {
  fact: CheckFact;
  legacy: ConstraintResult;
}

/**
 * 归一后的 checker 输出 → 五轴事实 + 旧 ConstraintResult（唯一分类口）
 *
 * - skipped + 故障组（如旧式外部 SDK 返回 ConfigInvalid 的 CheckSkip）→ failed，
 *   与 constraintResultToFact 的「故障组优先于 skipped」口径一致；
 * - skipped + NOT_RUN 组（如旧式外部 checker 返回 ReadOnlyPolicy）→ not_run；
 * - skipped + ConventionAbsent → completed + not_applicable；
 * - 其余 skipped → completed + unknown；
 * - satisfied=false → completed + fail（severity 快照自 constraint.severity）；
 * - satisfied=true → completed + pass（带非空 evidence 时为提示，不改变 finding）。
 */
export function classifyCheckOutcome(
  constraint: Constraint,
  outcome: NormalizedOutcome
): CheckExecution {
  const checkedAt = new Date();
  const base = { ruleId: constraint.id, required: constraint.severity === 'error' };

  if (outcome.skipped) {
    const reasonCode: ReasonCode = outcome.reasonCode ?? 'ConventionAbsent';
    if (FAILURE_REASON_CODES.includes(reasonCode)) {
      return classifyCheckFault(
        constraint,
        new ConstraintCheckFaultError(
          reasonCode as FailureReasonCode,
          outcome.skipReason ?? `旧式 checker 返回故障原因码 ${reasonCode}`
        )
      );
    }
    const legacy: ConstraintResult = {
      id: constraint.id,
      severity: constraint.severity,
      satisfied: true,
      skipped: true,
      skipReason: outcome.skipReason,
      reasonCode,
      constraint,
      message: `约束 ${constraint.id} 跳过评估（${outcome.skipReason ?? '约定未采用或证据未接线'}）`,
      checkedAt,
    };
    const shared = { ...base, message: legacy.message, evidence: [] as string[] };
    if (NOT_RUN_REASON_CODES.includes(reasonCode)) {
      return {
        fact: { ...shared, execution: 'not_run', reasonCode: reasonCode as NotRunReasonCode },
        legacy,
      };
    }
    if (reasonCode === 'ConventionAbsent') {
      return {
        fact: { ...shared, execution: 'completed', finding: 'not_applicable', reasonCode },
        legacy,
      };
    }
    return {
      fact: {
        ...shared,
        execution: 'completed',
        finding: 'unknown',
        reasonCode: reasonCode as UnknownReasonCode,
      },
      legacy,
    };
  }

  const hasEvidence = outcome.evidence.length > 0;
  const legacy: ConstraintResult = {
    id: constraint.id,
    severity: constraint.severity,
    satisfied: outcome.satisfied,
    constraint,
    message: outcome.satisfied ? undefined : constraint.message,
    evidence: hasEvidence ? outcome.evidence : undefined,
    requiredAction: outcome.satisfied ? undefined : constraint.enforcement,
    checkedAt,
  };
  if (outcome.satisfied) {
    return {
      fact: { ...base, execution: 'completed', finding: 'pass', evidence: outcome.evidence },
      legacy,
    };
  }
  return {
    fact: {
      ...base,
      execution: 'completed',
      finding: 'fail',
      severity: constraint.severity,
      evidence: outcome.evidence,
      ...(constraint.message ? { message: constraint.message } : {}),
    },
    legacy,
  };
}

/**
 * checker 抛出的异常 → 五轴事实 + 旧 ConstraintResult（唯一故障分类口）
 *
 * 带码 `ConstraintCheckFaultError` 直接用其 `reasonCode`（ConfigInvalid /
 * CheckerUnregistered / CommandSpawnFailed / CommandTimedOut 等），不再靠中文正则猜测；
 * 未带码异常归 CheckerException。故障恒为 execution='failed'，无 finding/severity 轴。
 */
export function classifyCheckFault(constraint: Constraint, error: unknown): CheckExecution {
  const detail = error instanceof Error ? error.message : String(error);
  const reasonCode: FailureReasonCode =
    error instanceof ConstraintCheckFaultError ? error.reasonCode : 'CheckerException';
  const faultEvidence = error instanceof ConstraintCheckFaultError ? error.evidence : [];
  const legacy: ConstraintResult = {
    id: constraint.id,
    severity: constraint.severity,
    satisfied: false,
    reasonCode,
    error: detail,
    constraint,
    message: `约束 ${constraint.id} 检查器故障（${reasonCode}）：${detail}`,
    ...(faultEvidence.length > 0 ? { evidence: faultEvidence } : {}),
    checkedAt: new Date(),
  };
  return {
    fact: {
      ruleId: constraint.id,
      required: constraint.severity === 'error',
      execution: 'failed',
      reasonCode,
      ...(legacy.message ? { message: legacy.message } : {}),
      evidence: faultEvidence.length > 0 ? faultEvidence : detail ? [detail] : [],
    },
    legacy,
  };
}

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

/** 是否已完成评估（completed + pass/fail；CLI 统计分母共用） */
export function isEvaluatedFact(fact: CheckFact): boolean {
  return fact.execution === 'completed' && (fact.finding === 'pass' || fact.finding === 'fail');
}

/** 是否未评估（not_run / not_applicable / unknown；CLI 跳过清单共用） */
export function isUnevaluatedFact(fact: CheckFact): boolean {
  return fact.execution === 'not_run' || fact.finding === 'not_applicable' || fact.finding === 'unknown';
}

/** 是否为 read-only 政策未执行（CLI read-only 本地 skip / CI incomplete 共用） */
export function isPolicySkippedFact(fact: CheckFact): boolean {
  return fact.execution === 'not_run' && fact.reasonCode === 'ReadOnlyPolicy';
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
