/**
 * usage-report 五轴分类与治理统计测试（ADR-0046）
 *
 * 覆盖：
 * - not_applicable / unknown / failed / not_run 分开统计；
 * - not_run 不进 evaluated 分母；trigger 未命中仍 zero_trigger（total=0 口径不被 N/A 污染）；
 * - 退休反证：unknown/failed/not_run 的约束进集成健康，永不产生 unevaluable 候选；
 * - 全 not_applicable/历史裸 skip 维持 unevaluable 候选（v1 行为兼容）；
 * - trace 基线按 schemaVersion / source 分开 + 真实 trace 字节数。
 */

import { createProjectFixture, writeProjectTraces } from '../../../test-setup/project-fixture';
import { buildConstraintsUsageReport } from '../usage-report';
import type { ExecutionTrace } from '../../../types/trace';

const TS = 1700000000000;

/** 一条 v2 trace 行（五轴字段齐全） */
function v2(
  constraintId: string,
  execution: 'completed' | 'not_run' | 'failed',
  opts: {
    finding?: 'pass' | 'fail' | 'not_applicable' | 'unknown';
    reasonCode?: ExecutionTrace['reasonCode'];
    source?: ExecutionTrace['source'];
    runId?: string;
  } = {},
  offset = 0,
): Partial<ExecutionTrace> {
  return {
    constraintId,
    severity: 'error',
    timestamp: TS + offset,
    result: execution === 'completed' ? (opts.finding === 'pass' ? 'pass' : opts.finding === 'fail' ? 'fail' : 'skip') : 'skip',
    schemaVersion: 2,
    execution,
    finding: opts.finding,
    reasonCode: opts.reasonCode,
    source: opts.source ?? 'cli',
    runId: opts.runId ?? 'run-1',
  };
}

describe('usage-report 五轴分类（ADR-0046）', () => {
  it('四类未评估/不可判分开计数，not_run 不进 evaluated 分母', () => {
    const root = createProjectFixture({ name: 'usage-v2-split' });
    writeProjectTraces(root, [
      v2('no_hardcoded_credentials', 'completed', { finding: 'pass' }, 0),
      v2('no_hardcoded_credentials', 'completed', { finding: 'fail' }, 1),
      v2('no_hardcoded_credentials', 'completed', { finding: 'not_applicable', reasonCode: 'ConventionAbsent' }, 2),
      v2('no_hardcoded_credentials', 'completed', { finding: 'unknown', reasonCode: 'EvidenceMissing' }, 3),
      v2('no_hardcoded_credentials', 'not_run', { reasonCode: 'ReadOnlyPolicy' }, 4),
      v2('no_hardcoded_credentials', 'failed', { reasonCode: 'CheckerException' }, 5),
    ]);

    const report = buildConstraintsUsageReport(root);
    const s = report.stats.find(x => x.id === 'no_hardcoded_credentials')!;

    expect(s.total).toBe(6);
    expect(s.pass).toBe(1);
    expect(s.fail).toBe(1);
    expect(s.notApplicable).toBe(1);
    expect(s.unknown).toBe(1);
    expect(s.notRun).toBe(1);
    expect(s.failed).toBe(1);
    // 兼容字段 skip = 非 pass/fail 行数
    expect(s.skip).toBe(4);
    // evaluated = pass + fail + unknown；not_applicable/not_run/failed 不进分母
    expect(s.evaluated).toBe(3);
    expect(s.failRate).toBeCloseTo(1 / 3);
  });

  it('v1 历史行（无五轴字段）与 v2 行同桶统计', () => {
    const root = createProjectFixture({ name: 'usage-v2-mixed' });
    writeProjectTraces(root, [
      { constraintId: 'no_hardcoded_credentials', severity: 'error', timestamp: TS, result: 'pass' },
      v2('no_hardcoded_credentials', 'completed', { finding: 'unknown', reasonCode: 'ChangedFilesNotWired' }, 1),
      { constraintId: 'no_hardcoded_credentials', severity: 'error', timestamp: TS + 2, result: 'skip' },
    ]);
    const s = buildConstraintsUsageReport(root).stats.find(x => x.id === 'no_hardcoded_credentials')!;
    expect(s.pass).toBe(1);
    expect(s.unknown).toBe(1);
    expect(s.notApplicable).toBe(1);
    expect(s.evaluated).toBe(2);
  });
});

describe('退休反证（ADR-0046）：unknown/failed 不产生 unevaluable 候选', () => {
  it('全部 unknown：进集成健康，不是退役候选', () => {
    const root = createProjectFixture({ name: 'usage-v2-unknown' });
    writeProjectTraces(root, [
      v2('no_completion_without_verification', 'completed', { finding: 'unknown', reasonCode: 'ChangedFilesNotWired' }, 0),
      v2('no_completion_without_verification', 'completed', { finding: 'unknown', reasonCode: 'ChangedFilesNotWired' }, 1),
    ]);

    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'no_completion_without_verification')).toBe(false);
    const health = report.integrationHealth.find(h => h.id === 'no_completion_without_verification')!;
    expect(health.unknown).toBe(2);
    expect(health.reasonCodes).toEqual({ ChangedFilesNotWired: 2 });
  });

  it('全部 failed：进集成健康，不是退役候选', () => {
    const root = createProjectFixture({ name: 'usage-v2-failed' });
    writeProjectTraces(root, [
      v2('docs_freshness', 'failed', { reasonCode: 'CheckerException' }, 0),
      v2('docs_freshness', 'failed', { reasonCode: 'CheckerException' }, 1),
    ]);

    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'docs_freshness')).toBe(false);
    expect(report.integrationHealth.find(h => h.id === 'docs_freshness')!.failed).toBe(2);
  });

  it('全部 not_run：进集成健康，不是退役候选', () => {
    const root = createProjectFixture({ name: 'usage-v2-notrun' });
    writeProjectTraces(root, [
      v2('capability_sync', 'not_run', { reasonCode: 'ReadOnlyPolicy' }, 0),
    ]);
    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'capability_sync')).toBe(false);
    expect(report.integrationHealth.find(h => h.id === 'capability_sync')!.notRun).toBe(1);
  });

  it('v1 带 unknown 组 reasonCode 的 skip 行同样退休反证（读取侧映射后判定）', () => {
    const root = createProjectFixture({ name: 'usage-v1-unknown' });
    writeProjectTraces(root, [
      { constraintId: 'no_completion_without_verification', severity: 'error', timestamp: TS, result: 'skip', reasonCode: 'EvidenceMissing' },
      { constraintId: 'no_completion_without_verification', severity: 'error', timestamp: TS + 1, result: 'skip', reasonCode: 'EvidenceMissing' },
    ]);
    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'no_completion_without_verification')).toBe(false);
    expect(report.integrationHealth.find(h => h.id === 'no_completion_without_verification')!.unknown).toBe(2);
  });

  it('v1 带 ConfigInvalid 的 skip 行（docs_freshness enabled-empty 产出形状）→ failed 组进集成健康，不产生 unevaluable 候选', async () => {
    const root = createProjectFixture({ name: 'usage-v1-config-invalid' });
    writeProjectTraces(root, [
      { constraintId: 'docs_freshness', severity: 'warning', timestamp: TS, result: 'skip', reasonCode: 'ConfigInvalid' },
    ]);
    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'docs_freshness')).toBe(false);
    const health = report.integrationHealth.find(h => h.id === 'docs_freshness')!;
    expect(health.failed).toBe(1);
    expect(health.reasonCodes).toEqual({ ConfigInvalid: 1 });
  });
});

describe('unknown/failed 只排除 unevaluable，不永久屏蔽有数据支撑的候选（review 回修）', () => {
  it('unknown + 样本足够的零拦截数据 → zero_intercept 观察名单照进（不被 unknown 屏蔽）', async () => {
    const root = createProjectFixture({ name: 'usage-v2-zi-with-unknown' });
    const traces = [
      // 50 次评估全 pass + 1 次 unknown（接线抖动）：evaluated=51 ≥ 50 且 fail=0
      ...Array.from({ length: 50 }, (_, i) =>
        v2('capability_sync', 'completed', { finding: 'pass' }, i)),
      v2('capability_sync', 'completed', { finding: 'unknown', reasonCode: 'EvidenceMissing' }, 50),
    ];
    writeProjectTraces(root, traces);

    const report = buildConstraintsUsageReport(root);
    // 不被永久屏蔽：零拦截诊断照跑（先进观察名单，期满才转候选）
    expect(report.watchlist.some(w => w.id === 'capability_sync')).toBe(true);
    expect(report.candidates.some(c => c.id === 'capability_sync')).toBe(false);
    // 同时留在集成健康修复面
    expect(report.integrationHealth.find(h => h.id === 'capability_sync')!.unknown).toBe(1);
  });

  it('failed + 高 fail 率数据 → high_noise 候选照进（不被 failed 屏蔽）', async () => {
    const root = createProjectFixture({ name: 'usage-v2-noise-with-failed' });
    const traces = [
      // 100 次评估：85 fail（fail 率 85% > 80%）+ 1 次 failed（工具故障）
      ...Array.from({ length: 85 }, (_, i) =>
        v2('no_hardcoded_credentials', 'completed', { finding: 'fail' }, i)),
      ...Array.from({ length: 15 }, (_, i) =>
        v2('no_hardcoded_credentials', 'completed', { finding: 'pass' }, 100 + i)),
      v2('no_hardcoded_credentials', 'failed', { reasonCode: 'CheckerException' }, 200),
    ];
    writeProjectTraces(root, traces);

    const report = buildConstraintsUsageReport(root);
    const c = report.candidates.find(x => x.id === 'no_hardcoded_credentials');
    expect(c?.kind).toBe('high_noise');
    // 工具故障行仍归集成健康
    expect(report.integrationHealth.find(h => h.id === 'no_hardcoded_credentials')!.failed).toBe(1);
  });

  it('全部 unknown（无评估数据）→ 仍只进集成健康，任何候选都不产生', async () => {
    const root = createProjectFixture({ name: 'usage-v2-only-unknown-still' });
    writeProjectTraces(root, [
      v2('no_completion_without_verification', 'completed', { finding: 'unknown', reasonCode: 'EvidenceMissing' }, 0),
      v2('no_completion_without_verification', 'completed', { finding: 'unknown', reasonCode: 'EvidenceMissing' }, 1),
    ]);
    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'no_completion_without_verification')).toBe(false);
    expect(report.integrationHealth.find(h => h.id === 'no_completion_without_verification')!.unknown).toBe(2);
  });

  it('全部 not_applicable（约定未采用）：维持 unevaluable 候选（v1 全 skip 行为兼容）', () => {
    const root = createProjectFixture({ name: 'usage-v2-na' });
    writeProjectTraces(root, [
      v2('capability_sync', 'completed', { finding: 'not_applicable', reasonCode: 'ConventionAbsent' }, 0),
      v2('capability_sync', 'completed', { finding: 'not_applicable', reasonCode: 'ConventionAbsent' }, 1),
    ]);
    const report = buildConstraintsUsageReport(root);
    const c = report.candidates.find(x => x.id === 'capability_sync');
    expect(c?.kind).toBe('unevaluable');
    // not_applicable 不进集成健康（无可修复的接线）
    expect(report.integrationHealth.some(h => h.id === 'capability_sync')).toBe(false);
  });

  it('trigger 未命中仍 zero_trigger：N/A 行不制造 total=0 污染', () => {
    const root = createProjectFixture({ name: 'usage-v2-zerotrigger' });
    // docs_freshness 从未出现在 trace → 仍是零触发候选；
    // 其他约束满是 not_applicable 也不影响该诊断
    writeProjectTraces(root, [
      v2('capability_sync', 'completed', { finding: 'not_applicable', reasonCode: 'ConventionAbsent' }, 0),
    ]);
    const report = buildConstraintsUsageReport(root);
    expect(report.candidates.some(c => c.id === 'docs_freshness' && c.kind === 'zero_trigger')).toBe(true);
  });
});

describe('trace 基线按 schemaVersion/source 分开（ADR-0046）', () => {
  it('v1/v2 行数、来源分布与真实字节数', () => {
    const root = createProjectFixture({ name: 'usage-v2-baseline' });
    writeProjectTraces(root, [
      { constraintId: 'docs_freshness', severity: 'warning', timestamp: TS, result: 'pass' },
      v2('docs_freshness', 'completed', { finding: 'pass', source: 'cli', runId: 'run-a' }, 1),
      v2('docs_freshness', 'completed', { finding: 'fail', source: 'mcp', runId: 'run-b' }, 2),
      v2('docs_freshness', 'not_run', { reasonCode: 'ReadOnlyPolicy', source: 'cli' }, 3),
    ]);

    const report = buildConstraintsUsageReport(root);
    expect(report.traceBaselines.bySchemaVersion).toEqual({ v1: 1, v2: 3 });
    expect(report.traceBaselines.bySource).toEqual({ unknown: 1, cli: 2, mcp: 1 });
    // 真实字节数 > 0（trace 文件存在且有内容）
    expect(report.traceBaselines.traceBytes).toBeGreaterThan(0);
  });

  it('无 trace 文件：基线全 0、字节 0（真值，不是采集失败）', () => {
    const root = createProjectFixture({ name: 'usage-v2-nobaseline' });
    const report = buildConstraintsUsageReport(root);
    expect(report.traceBaselines.bySchemaVersion).toEqual({ v1: 0, v2: 0 });
    expect(report.traceBaselines.bySource).toEqual({});
    expect(report.traceBaselines.traceBytes).toBe(0);
    expect(report.integrationHealth).toEqual([]);
  });
});
