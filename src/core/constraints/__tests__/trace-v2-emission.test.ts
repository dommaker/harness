/**
 * trace v2 落盘形状测试（ADR-0046）
 *
 * 覆盖：
 * - 新 trace 行带 schemaVersion=2、runId/source（RunFactory 元数据盖章）与
 *   五轴 execution/finding/reasonCode；旧字段（result/skipReason）保留兼容；
 * - checker 崩溃（故障组）旧字段记 'skip' 带故障详情（ADR-0044 口径），
 *   v2 字段 execution='failed'；
 * - block 模式抛 ConstraintViolationError 时，已完成检查的 trace 全部落盘
 *   （异常路径不丢——ADR-0044 trace 双轨收口的反证用例）；
 * - changedFilesCount 反激励信号：接线时携带（含显式空数组 = 0），
 *   未接线不携带。
 */

import { ConstraintChecker } from '../checker';
import { CONSTRAINTS } from '../definitions';
import { ConstraintViolationError } from '../../../types/constraint';
import type { Constraint } from '../../../types/constraint';
import type { MergedConstraintsConfig } from '../../../types/project-config';
import type { ExecutionTrace } from '../../../types/trace';
import type { ReasonCode } from '../../../types/run-facts';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';

/** app 约束（file-exists 模板：确定性 pass/fail，不依赖 git） */
function fileExistsConstraint(id: string, rel: string, severity: 'error' | 'warning' = 'error'): Constraint {
  return {
    id,
    source: 'app',
    checker: 'file-exists',
    params: { path: rel },
    channel: 'gate',
    rule: `file ${rel} must exist`,
    message: `文件 ${rel} 必须存在`,
    severity,
    enforcement: 'keep-file',
  };
}

function configWith(...constraints: Constraint[]): MergedConstraintsConfig {
  return { constraints: Object.fromEntries(constraints.map(c => [c.id, c])), disabled: [] };
}

function makeRecorder(traces: ExecutionTrace[]) {
  return { record: (t: ExecutionTrace) => traces.push(t) };
}

const RUN_META = { runId: 'run-test-1', source: 'cli' as const };

describe('trace v2 落盘形状（ADR-0046）', () => {
  it('pass/fail/skip(unknown)/failed 四种结局写出五轴字段 + 兼容旧字段', async () => {
    // .harness/evidence 有证据 + changedFiles 未接线 → 走 ChangedFilesNotWired 降级 skip
    const root = createProjectFixture({
      name: 'trace-v2-mixed',
      files: { 'README.md': '# x\n' },
    });
    writePassedVerificationEvidence(root);
    const traces: ExecutionTrace[] = [];
    const checker = new ConstraintChecker(makeRecorder(traces), undefined, undefined, RUN_META);

    const config = configWith(
      // 没查成：changedFiles 未接线 → skip + ChangedFilesNotWired（error 级 trigger code_implementation）
      { ...CONSTRAINTS.no_completion_without_verification },
      fileExistsConstraint('v2_pass', 'README.md'),
      fileExistsConstraint('v2_fail', 'MISSING.md'),
      // checker 崩溃：模板未注册 → CheckerUnregistered 故障结果
      { ...fileExistsConstraint('v2_crash', 'README.md'), checker: 'ghost-template' },
    );

    const context = { operation: 'code_implementation', projectPath: root };
    await checker.collectConstraints(context, config);

    expect(traces.length).toBe(4);
    const byId = new Map(traces.map(t => [t.constraintId, t]));

    // 每行都是 v2：schemaVersion=2 + runId/source 盖章
    for (const t of traces) {
      expect(t.schemaVersion).toBe(2);
      expect(t.runId).toBe('run-test-1');
      expect(t.source).toBe('cli');
    }

    // pass：completed + pass；旧字段 result='pass'
    const pass = byId.get('v2_pass')!;
    expect(pass.execution).toBe('completed');
    expect(pass.finding).toBe('pass');
    expect(pass.result).toBe('pass');
    expect(pass.reasonCode).toBeUndefined();

    // fail：completed + fail；旧字段 result='fail'
    const fail = byId.get('v2_fail')!;
    expect(fail.execution).toBe('completed');
    expect(fail.finding).toBe('fail');
    expect(fail.result).toBe('fail');
    expect(fail.evidence!.length).toBeGreaterThan(0);

    // 没查成：completed + unknown + ChangedFilesNotWired；旧字段 result='skip'
    const unknown = byId.get('no_completion_without_verification')!;
    expect(unknown.execution).toBe('completed');
    expect(unknown.finding).toBe('unknown');
    expect(unknown.reasonCode).toBe('ChangedFilesNotWired');
    expect(unknown.result).toBe('skip');
    expect(unknown.skipReason).toBeDefined();

    // 故障：failed（finding 缺省）+ CheckerUnregistered；旧字段记 'skip' 带故障详情
    const crash = byId.get('v2_crash')!;
    expect(crash.execution).toBe('failed');
    expect(crash.finding).toBeUndefined();
    expect(crash.reasonCode).toBe('CheckerUnregistered');
    expect(crash.result).toBe('skip');
    expect(crash.skipReason).toContain('ghost-template');
  });

  it('未注入 run 元数据的裸构造：v2 字段照写，runId/source 缺省（读取侧归 unknown 源）', async () => {
    const root = createProjectFixture({ name: 'trace-v2-nometa', files: { 'README.md': '# x\n' } });
    const traces: ExecutionTrace[] = [];
    const checker = new ConstraintChecker(makeRecorder(traces));

    await checker.collectConstraints(
      { operation: 'code_implementation', projectPath: root },
      configWith(fileExistsConstraint('v2_pass', 'README.md')),
    );

    expect(traces.length).toBe(1);
    expect(traces[0].schemaVersion).toBe(2);
    expect(traces[0].execution).toBe('completed');
    expect(traces[0].runId).toBeUndefined();
    expect(traces[0].source).toBeUndefined();
  });

  it('changedFilesCount：接线时携带（显式空数组 = 0），未接线不携带', async () => {
    const root = createProjectFixture({ name: 'trace-v2-cf', files: { 'README.md': '# x\n' } });

    // 未接线：字段缺省
    const t1: ExecutionTrace[] = [];
    await new ConstraintChecker(makeRecorder(t1)).collectConstraints(
      { operation: 'code_implementation', projectPath: root },
      configWith(fileExistsConstraint('v2_pass', 'README.md')),
    );
    expect(t1[0].changedFilesCount).toBeUndefined();

    // 显式空数组：0 是真值信号（反激励观测：changedFiles=[] 占比）
    const t2: ExecutionTrace[] = [];
    await new ConstraintChecker(makeRecorder(t2)).collectConstraints(
      { operation: 'code_implementation', projectPath: root, changedFiles: [] },
      configWith(fileExistsConstraint('v2_pass', 'README.md')),
    );
    expect(t2[0].changedFilesCount).toBe(0);

    // 接线两个文件：2
    const t3: ExecutionTrace[] = [];
    await new ConstraintChecker(makeRecorder(t3)).collectConstraints(
      { operation: 'code_implementation', projectPath: root, changedFiles: ['a.ts', 'b.ts'] },
      configWith(fileExistsConstraint('v2_pass', 'README.md')),
    );
    expect(t3[0].changedFilesCount).toBe(2);
  });

  it('block 异常路径：抛 ConstraintViolationError 时已完成的 trace 全部落盘', async () => {
    const root = createProjectFixture({ name: 'trace-v2-block', files: { 'README.md': '# x\n' } });
    const traces: ExecutionTrace[] = [];
    const checker = new ConstraintChecker(makeRecorder(traces), undefined, undefined, RUN_META);

    // error 级按插入序执行：v2_pass 先完成落 trace，v2_fail 触发 block 抛错
    const config = configWith(
      fileExistsConstraint('v2_pass', 'README.md'),
      fileExistsConstraint('v2_fail', 'MISSING.md'),
      fileExistsConstraint('v2_never', 'ALSO_MISSING.md'),
    );

    await expect(
      checker.checkConstraints({ operation: 'code_implementation', projectPath: root }, config)
    ).rejects.toThrow(ConstraintViolationError);

    // 关键反证：抛错时已完成的 v2_pass trace 没丢；未轮到的 v2_never 无 trace（fail-fast 语义）
    expect(traces.map(t => t.constraintId)).toEqual(['v2_pass', 'v2_fail']);
    expect(traces[0].execution).toBe('completed');
    expect(traces[1].finding).toBe('fail');
  });

  it('读取侧归一与写入侧五轴口径一致（v2 行原样、新旧不打架）', async () => {
    const root = createProjectFixture({ name: 'trace-v2-roundtrip', files: { 'README.md': '# x\n' } });
    const traces: ExecutionTrace[] = [];
    await new ConstraintChecker(makeRecorder(traces), undefined, undefined, RUN_META).collectConstraints(
      { operation: 'code_implementation', projectPath: root },
      configWith(
        fileExistsConstraint('v2_pass', 'README.md'),
        fileExistsConstraint('v2_fail', 'MISSING.md'),
      ),
    );

    // 写入侧分类 vs 读取侧 normalizeTraceOutcome：同一行两口径必须一致
    const { normalizeTraceOutcome } = await import('../../../types/trace');
    for (const t of traces) {
      const n = normalizeTraceOutcome(t);
      expect(n.execution).toBe(t.execution);
      expect(n.finding).toBe(t.finding);
      expect(n.reasonCode).toBe(t.reasonCode as ReasonCode | undefined);
    }
  });
});
