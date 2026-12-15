/**
 * 检查事实映射测试（ADR-0044）
 *
 * 旧结果形状 → 五轴 CheckFact 的纯函数映射：每个分类一支（故障/unknown/not_run/
 * not_applicable/pass/fail），并钉合法组合不变量（非 completed 无 finding、非 fail
 * 无 severity）与 run 级汇总口径（executionSuccessful / evaluationComplete）。
 */

import { describe, it, expect } from '@jest/globals';
import { constraintResultToFact, buildRunFactReport } from '../facts';
import type { ConstraintResult } from '../../../types/constraint';
import type { CheckFact } from '../../../types/run-facts';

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
  it('查实违规：completed + fail + severity（error 级 → required）+ 人读 message', () => {
    expect(
      constraintResultToFact(
        resultOf({ satisfied: false, severity: 'error', evidence: ['a.ts:1'], message: '改动前须有验证证据' })
      )
    ).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'completed',
      finding: 'fail',
      severity: 'error',
      evidence: ['a.ts:1'],
      message: '改动前须有验证证据',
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

  it('约定未采用（ConventionAbsent / 旧形状无原因码）：completed + not_applicable + 人读 message', () => {
    expect(
      constraintResultToFact(
        resultOf({
          skipped: true,
          skipReason: '未采用',
          reasonCode: 'ConventionAbsent',
          message: '约束 c1 跳过评估（未采用）',
        })
      )
    ).toEqual({
      ruleId: 'c1',
      required: true,
      execution: 'completed',
      finding: 'not_applicable',
      reasonCode: 'ConventionAbsent',
      evidence: [],
      message: '约束 c1 跳过评估（未采用）',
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

  it('工具/配置故障：execution=failed + 故障原因码 + error 证据 + 人读 message，与对象违规分开', () => {
    for (const reasonCode of ['CheckerException', 'ConfigInvalid', 'CheckerUnregistered'] as const) {
      const message = `约束 c1 检查器故障（${reasonCode}）：boom`;
      const fact = constraintResultToFact(
        resultOf({ satisfied: false, reasonCode, error: 'boom', message })
      );
      expect(fact).toMatchObject({ execution: 'failed', reasonCode, evidence: ['boom'], message });
      expect(fact.finding).toBeUndefined();
      expect(fact.severity).toBeUndefined();
    }
  });

  it('message 仅在非空时透传：fail/skip/fault 透传，未提供或空串不制造字段', () => {
    const message = '人读详情';
    const cases: Array<Partial<ConstraintResult>> = [
      { satisfied: false },
      { skipped: true, skipReason: '未采用', reasonCode: 'ConventionAbsent' },
      { satisfied: false, reasonCode: 'CheckerException', error: 'boom' },
    ];
    for (const patch of cases) {
      expect(constraintResultToFact(resultOf({ ...patch, message }))).toHaveProperty('message', message);
      for (const absent of [{}, { message: undefined }, { message: '' }]) {
        expect(constraintResultToFact(resultOf({ ...patch, ...absent }))).not.toHaveProperty('message');
      }
    }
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

/**
 * CheckFact 判别联合的编译期钉（2026-12-12 rewrite §5.2 Phase 2 收紧）：
 * 每条 @ts-expect-error 都是一枚负钉——若非法组合哪天变得可编译，指令变 unused，
 * ts-jest 直接红。合法组合的正钉由上面运行时用例的 toEqual 精确形状兼任。
 */
describe('CheckFact 判别联合 — 非法组合编译期拒绝', () => {
  const base = { ruleId: 'r', required: true, evidence: [] as string[] };

  it('execution !== completed 时不允许 finding 轴', () => {
    const illegal: CheckFact[] = [
      // @ts-expect-error failed 时 finding 轴不存在（工具故障 ≠ 对象违规）
      { ...base, execution: 'failed', finding: 'fail', reasonCode: 'CheckerException' },
      // @ts-expect-error not_run 时 finding 轴不存在（没执行就没有判定轴）
      { ...base, execution: 'not_run', finding: 'unknown', reasonCode: 'ReadOnlyPolicy' },
    ];
    expect(illegal).toHaveLength(2);
  });

  it('finding !== fail 时不允许 severity 轴（SARIF §3.27.10 对齐）', () => {
    const illegal: CheckFact[] = [
      // @ts-expect-error pass 不带 severity
      { ...base, execution: 'completed', finding: 'pass', severity: 'error' },
      // @ts-expect-error unknown 不带 severity
      { ...base, execution: 'completed', finding: 'unknown', severity: 'warning', reasonCode: 'EvidenceMissing' },
      // @ts-expect-error not_applicable 不带 severity
      { ...base, execution: 'completed', finding: 'not_applicable', severity: 'info', reasonCode: 'ConventionAbsent' },
    ];
    expect(illegal).toHaveLength(3);
  });

  it("finding='fail' 时 severity 必填", () => {
    const illegal: CheckFact[] = [
      // @ts-expect-error fail 缺 severity
      { ...base, execution: 'completed', finding: 'fail' },
    ];
    expect(illegal).toHaveLength(1);
  });

  it('reasonCode 与各组 execution/finding 组合对齐', () => {
    const illegal: CheckFact[] = [
      // @ts-expect-error unknown 缺 reasonCode
      { ...base, execution: 'completed', finding: 'unknown' },
      // @ts-expect-error not_applicable 缺 reasonCode
      { ...base, execution: 'completed', finding: 'not_applicable' },
      // @ts-expect-error failed 不允许 not_run 组原因码
      { ...base, execution: 'failed', reasonCode: 'ReadOnlyPolicy' },
      // @ts-expect-error not_run 不允许故障组原因码
      { ...base, execution: 'not_run', reasonCode: 'CheckerException' },
      // @ts-expect-error unknown 不允许 not_applicable 组原因码
      { ...base, execution: 'completed', finding: 'unknown', reasonCode: 'ConventionAbsent' },
      // @ts-expect-error pass 不带 reasonCode
      { ...base, execution: 'completed', finding: 'pass', reasonCode: 'EvidenceMissing' },
      // @ts-expect-error fail 不带 reasonCode
      { ...base, execution: 'completed', finding: 'fail', severity: 'error', reasonCode: 'CheckerException' },
      // @ts-expect-error failed 缺 reasonCode
      { ...base, execution: 'failed' },
      // @ts-expect-error not_run 缺 reasonCode
      { ...base, execution: 'not_run' },
    ];
    expect(illegal).toHaveLength(9);
  });

  it('判别收窄：completed+fail 分支 severity 可直读；failed 分支 finding 恒 undefined', () => {
    const fact: CheckFact = {
      ...base,
      execution: 'completed',
      finding: 'fail',
      severity: 'error',
    };
    // 收窄后 severity 从「可选」变必填可读，finding 收窄为字面量 'fail'
    if (fact.execution === 'completed' && fact.finding === 'fail') {
      expect(fact.severity).toBe('error');
      expect(fact.finding).toBe('fail');
    }
    const failed: CheckFact = { ...base, execution: 'failed', reasonCode: 'ConfigInvalid' };
    if (failed.execution === 'failed') {
      expect(failed.finding).toBeUndefined();
      expect(failed.reasonCode).toBe('ConfigInvalid');
    }
  });
});
