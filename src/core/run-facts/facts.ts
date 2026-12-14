/**
 * 检查事实映射（ADR-0044：旧结果形状 → 五轴 CheckFact）
 *
 * 约束与检查点的旧结果（ConstraintResult / CheckpointResult+CheckResult）在此
 * 归一映射为事实面。映射是纯函数：同一旧结果必得同一事实，新旧等价测试据此
 * 对撞。trigger 未命中的规则在编排层就不产生旧结果，自然无 item（ADR-0044
 * 「trigger 未命中不制造 N/A」）。
 */

import type { ConstraintResult } from '../../types/constraint';
import type { Checkpoint, CheckpointResult } from '../../types/checkpoint';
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
  const base = { ruleId: result.id, required: result.severity === 'error', evidence: [] as string[] };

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
 * 检查点验证结果 → 检查事实清单
 *
 * ruleId = `<checkpointId>/<checkId>`；required 取自检查点定义（CheckResult 本身
 * 不携带 required，映射必须与原始 Checkpoint 定义对撞传入）。
 * 分支口径（ADR-0045 Phase 3）：
 * - toolFailed（命令 spawn 启动失败/超时等执行通道故障）→ execution='failed'
 *   （executionSuccessful=false），与对象违规彻底分开；
 * - skipped（read-only 策略跳过）→ not_run + ReadOnlyPolicy；
 * - 其余 passed/failed → completed + pass/fail（fail 带 severity：必需项 error、
 *   可选项 warning）。
 */
export function checkpointResultsToFacts(
  checkpoints: Checkpoint[],
  results: CheckpointResult[]
): CheckFact[] {
  const facts: CheckFact[] = [];
  for (let i = 0; i < results.length; i++) {
    const checkpoint = checkpoints[i];
    const result = results[i];
    for (const check of result.checks) {
      const required = checkpoint?.checks.find(c => c.id === check.checkId)?.required ?? true;
      const base = {
        ruleId: `${result.checkpointId}/${check.checkId}`,
        required,
      };
      if (check.toolFailed) {
        // 工具/执行通道故障：不是对象违规——execution='failed'，finding 缺省
        facts.push({
          ...base,
          execution: 'failed',
          reasonCode: check.reasonCode ?? 'CommandSpawnFailed',
          evidence: [check.message, check.error].filter((l): l is string => Boolean(l)),
        });
      } else if (check.skipped) {
        // read-only 策略跳过：人读原因（skipReason）进证据面
        facts.push({
          ...base,
          execution: 'not_run',
          reasonCode: 'ReadOnlyPolicy',
          evidence: check.skipReason ? [check.skipReason] : [],
        });
      } else if (check.passed) {
        facts.push({ ...base, execution: 'completed', finding: 'pass' as const, evidence: [] });
      } else {
        facts.push({
          ...base,
          execution: 'completed',
          finding: 'fail' as const,
          severity: required ? ('error' as const) : ('warning' as const),
          evidence: [check.message, check.error].filter((l): l is string => Boolean(l)),
        });
      }
    }
  }
  return facts;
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
