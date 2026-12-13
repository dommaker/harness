/**
 * 检查事实映射测试（ADR-0044）
 *
 * 旧结果形状 → 五轴 CheckFact 的纯函数映射：每个分类一支（故障/unknown/not_run/
 * not_applicable/pass/fail），并钉合法组合不变量（非 completed 无 finding、非 fail
 * 无 severity）与 run 级汇总口径（executionSuccessful / evaluationComplete）。
 */

import { describe, it, expect } from '@jest/globals';
import { constraintResultToFact, checkpointResultsToFacts, buildRunFactReport } from '../facts';
import type { ConstraintResult } from '../../../types/constraint';
import type { Checkpoint, CheckpointResult } from '../../../types/checkpoint';

function resultOf(patch: Partial<ConstraintResult>): ConstraintResult {
  return {
    id: 'c1',
    severity: 'error',
    satisfied: true,
    checkedAt: new Date(0),
    ...patch,
  };
}

describe('constraintResultToFact — 分类映射', () => {
  it('查实违规：completed + fail + severity（error 级 → required）', () => {
    expect(
      constraintResultToFact(resultOf({ satisfied: false, severity: 'error', evidence: ['a.ts:1'] }))
    ).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'completed',
      finding: 'fail',
      severity: 'error',
      evidence: ['a.ts:1'],
    });
  });

  it('满足：completed + pass，不带 severity（SARIF §3.27.10 对齐）', () => {
    expect(constraintResultToFact(resultOf({ satisfied: true }))).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'completed',
      finding: 'pass',
      evidence: [],
    });
  });

  it('warning 级 fail：required=false，severity=warning', () => {
    const fact = constraintResultToFact(resultOf({ satisfied: false, severity: 'warning' }));
    expect(fact.required).toBe(false);
    expect(fact.severity).toBe('warning');
    expect(fact.finding).toBe('fail');
  });

  it('约定未采用（ConventionAbsent / 旧形状无原因码）：completed + not_applicable', () => {
    expect(
      constraintResultToFact(resultOf({ skipped: true, skipReason: '未采用', reasonCode: 'ConventionAbsent' }))
    ).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'completed',
      finding: 'not_applicable',
      reasonCode: 'ConventionAbsent',
      evidence: [],
    });
    // 旧路径裸 'skip' 无原因码 → 归 ConventionAbsent（行为兼容）
    expect(constraintResultToFact(resultOf({ skipped: true })).finding).toBe('not_applicable');
  });

  it('没查成（EvidenceMissing/ChangedFilesNotWired/MtimeTie）：completed + unknown', () => {
    for (const reasonCode of ['EvidenceMissing', 'ChangedFilesNotWired', 'MtimeTie'] as const) {
      const fact = constraintResultToFact(resultOf({ skipped: true, reasonCode }));
      expect(fact).toMatchObject({ execution: 'completed', finding: 'unknown', reasonCode });
      expect(fact.severity).toBeUndefined();
    }
  });

  it('read-only 策略跳过：not_run + ReadOnlyPolicy，finding 必须缺省', () => {
    expect(
      constraintResultToFact(resultOf({ skipped: true, reasonCode: 'ReadOnlyPolicy' }))
    ).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
      evidence: [],
    });
  });

  it('工具/配置故障：execution=failed + 故障原因码 + error 证据，与对象违规分开', () => {
    for (const reasonCode of ['CheckerException', 'ConfigInvalid', 'CheckerUnregistered'] as const) {
      const fact = constraintResultToFact(
        resultOf({ satisfied: false, reasonCode, error: 'boom' })
      );
      expect(fact).toMatchObject({ execution: 'failed', reasonCode, evidence: ['boom'] });
      expect(fact.finding).toBeUndefined();
      expect(fact.severity).toBeUndefined();
    }
  });
});

describe('checkpointResultsToFacts', () => {
  const checkpoint: Checkpoint = {
    id: 'cp1',
    checks: [
      { id: 'c-pass', type: 'file_exists', config: { path: 'a.txt' } },
      { id: 'c-fail', type: 'file_exists', config: { path: 'b.txt' } },
      { id: 'c-skip', type: 'command_success', config: { command: 'npm test' } },
      { id: 'c-optional', type: 'file_exists', config: { path: 'c.txt' }, required: false },
    ],
  };
  const checkpointResult: CheckpointResult = {
    checkpointId: 'cp1',
    passed: false,
    checks: [
      { checkId: 'c-pass', passed: true },
      { checkId: 'c-fail', passed: false, message: '文件缺失' },
      { checkId: 'c-skip', passed: false, skipped: true, skipReason: '--read-only' },
      { checkId: 'c-optional', passed: false, message: '可选项缺失' },
    ],
    validatedAt: new Date(0),
  };

  it('逐项映射：pass/fail/not_run + required 取自检查点定义', () => {
    const facts = checkpointResultsToFacts([checkpoint], [checkpointResult]);
    expect(facts).toEqual([
      { ruleId: 'cp1/c-pass', required: true, execution: 'completed', finding: 'pass', evidence: [] },
      {
        ruleId: 'cp1/c-fail',
        required: true,
        execution: 'completed',
        finding: 'fail',
        severity: 'error',
        evidence: ['文件缺失'],
      },
      {
        ruleId: 'cp1/c-skip',
        required: true,
        execution: 'not_run',
        reasonCode: 'ReadOnlyPolicy',
        evidence: ['--read-only'],
      },
      {
        ruleId: 'cp1/c-optional',
        required: false,
        execution: 'completed',
        finding: 'fail',
        severity: 'warning',
        evidence: ['可选项缺失'],
      },
    ]);
  });
});

describe('buildRunFactReport — run 级汇总不变量', () => {
  const base = { runId: 'r1', source: 'library' as const, policyHash: 'h' };

  it('executionSuccessful 只由 execution=failed 拉低（对象 fail / unknown / not_run 不影响）', () => {
    const report = buildRunFactReport({
      ...base,
      items: [
        { ruleId: 'a', required: true, execution: 'completed', finding: 'fail', severity: 'error', evidence: [] },
        { ruleId: 'b', required: true, execution: 'completed', finding: 'unknown', reasonCode: 'EvidenceMissing', evidence: [] },
        { ruleId: 'c', required: true, execution: 'not_run', reasonCode: 'ReadOnlyPolicy', evidence: [] },
      ],
    });
    expect(report.executionSuccessful).toBe(true);
    expect(report.schemaVersion).toBe(2);
  });

  it('required 项 failed/unknown/not_run → evaluationComplete=false；已知 fail 不影响', () => {
    const knownFail = buildRunFactReport({
      ...base,
      items: [
        { ruleId: 'a', required: true, execution: 'completed', finding: 'fail', severity: 'error', evidence: [] },
        { ruleId: 'b', required: true, execution: 'completed', finding: 'pass', evidence: [] },
      ],
    });
    expect(knownFail.evaluationComplete).toBe(true);

    for (const item of [
      { ruleId: 'x', required: true, execution: 'failed' as const, reasonCode: 'CheckerException' as const, evidence: [] },
      { ruleId: 'x', required: true, execution: 'completed' as const, finding: 'unknown' as const, reasonCode: 'EvidenceMissing' as const, evidence: [] },
      { ruleId: 'x', required: true, execution: 'not_run' as const, reasonCode: 'ReadOnlyPolicy' as const, evidence: [] },
    ]) {
      expect(buildRunFactReport({ ...base, items: [item] }).evaluationComplete).toBe(false);
    }
  });

  it('可选项（required=false）的 unknown/not_run 不拉低 evaluationComplete', () => {
    const report = buildRunFactReport({
      ...base,
      items: [
        { ruleId: 'a', required: false, execution: 'completed', finding: 'unknown', reasonCode: 'EvidenceMissing', evidence: [] },
      ],
    });
    expect(report.evaluationComplete).toBe(true);
  });
});
