/**
 * 约束执行跑测试（ADR-0044）
 *
 * 统一事实层的执行语义：
 * - 新旧等价：事实 item 与旧形状结果一一对应（同一 run 双出口对撞）；
 * - 假绿反证：required（error 级）unknown/not_run → result.passed=false、
 *   evaluationComplete=false；ConventionAbsent（约定未采用）不拉低；
 * - trigger 未命中无 item；
 * - checker 崩溃隔离：execution='failed'、executionSuccessful=false、
 *   同 run 其余检查照常完成、异常不向上传播；
 * - block 模式首个 error 级查实违规照旧抛 ConstraintViolationError（#119 契约）。
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createRun } from '../run';
import { runConstraintChecks } from '../constraint-run';
import { TEMPLATES } from '../../constraints/checkers';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';
import { ConstraintViolationError } from '../../../types/constraint';

/** 有验证证据、changedFiles 显式 []（真无变更）的 git 项目：error 域全 pass */
function evidenceProject(name: string): string {
  const root = createProjectFixture({ name });
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'pipe' });
  writePassedVerificationEvidence(root);
  return root;
}

/** 真 git 仓库（无验证证据）——block 违规路径的确定性夹具 */
function gitRepoWithoutEvidence(name: string): string {
  const dir = createProjectFixture({
    name,
    files: { 'src/existing.ts': 'export const a = 1;\n', 'README.md': '# fixture\n' },
  });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.com');
  git('config', 'user.name', 'Fixture');
  git('add', '.');
  git('commit', '-q', '-m', 'baseline');
  fs.writeFileSync(path.join(dir, 'src', 'existing.ts'), 'export const a = 2;\n');
  git('add', '--', 'src/existing.ts');
  return dir;
}

const CREATED: string[] = [];
function track(root: string): string {
  CREATED.push(root);
  return root;
}
afterAll(() => {
  for (const dir of CREATED) fs.rmSync(dir, { recursive: true, force: true });
});

describe('runConstraintChecks — 新旧等价与事实面', () => {
  it('证据齐备 + 真无变更：双出口对撞（每个旧结果恰一个事实 item）', async () => {
    const root = track(evidenceProject('cr-clean'));
    const run = createRun({ projectPath: root, source: 'library' });
    const { result, report } = await runConstraintChecks(run, {
      context: { operation: 'code_implementation', changedFiles: [] },
      mode: 'collect',
    });

    const legacyIds = [...result.errors, ...result.warnings].map(r => r.id).sort();
    const factIds = report.items.map(i => i.ruleId).sort();
    expect(factIds).toEqual(legacyIds);
    expect(report.runId).toBe(run.runId);
    expect(report.policyHash).toBe(run.policyHash);
    expect(report.source).toBe('library');
    expect(report.schemaVersion).toBe(2);
    // error 域两条（no_completion / no_hardcoded）全 pass → 完整且成功
    expect(result.passed).toBe(true);
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(true);
    for (const item of report.items) {
      expect(item.execution).toBe('completed');
      if (item.finding === 'fail') expect(item.severity).toBeDefined();
      else expect(item.severity).toBeUndefined();
    }
  });

  it('防跨根错配：request.context.projectPath 与 run.projectPath 不同即抛配置错误，不产出报告', async () => {
    const rootA = track(evidenceProject('cr-root-a'));
    const rootB = track(evidenceProject('cr-root-b'));
    const run = createRun({ projectPath: rootA });

    await expect(
      runConstraintChecks(run, {
        context: { operation: 'code_implementation', projectPath: rootB, changedFiles: [] },
        mode: 'collect',
      })
    ).rejects.toThrow(/项目根不匹配/);
    await expect(
      runConstraintChecks(run, {
        context: { operation: 'code_implementation', projectPath: rootB, changedFiles: [] },
        mode: 'block',
      })
    ).rejects.toThrow(/项目根不匹配/);
  });

  it('context.projectPath 缺省或归一后同根（尾斜杠/相对段）保持正常行为', async () => {
    const root = track(evidenceProject('cr-same-root'));
    const run = createRun({ projectPath: root });
    const sameWithSlash = `${root}${path.sep}`;

    const omitted = await runConstraintChecks(run, {
      context: { operation: 'code_implementation', changedFiles: [] },
      mode: 'collect',
    });
    const same = await runConstraintChecks(run, {
      context: { operation: 'code_implementation', projectPath: sameWithSlash, changedFiles: [] },
      mode: 'collect',
    });
    expect(omitted.result.passed).toBe(true);
    expect(same.result.passed).toBe(true);
    expect(same.report.evaluationComplete).toBe(true);
  });

  it('相对路径与 .. 段解析后同根：不新增隐式 cwd 站点，path.relative 判空即放行', async () => {
    const root = track(evidenceProject('cr-relative-same-root'));
    const run = createRun({ projectPath: root });
    const relativeFromCwd = path.relative(process.cwd(), root);
    const withDotDot = path.join(root, 'nonexistent-subdir', '..');

    for (const candidate of [relativeFromCwd, withDotDot]) {
      const { result, report } = await runConstraintChecks(run, {
        context: { operation: 'code_implementation', projectPath: candidate, changedFiles: [] },
        mode: 'collect',
      });
      expect(result.passed).toBe(true);
      expect(report.evaluationComplete).toBe(true);
    }
  });

  it('不同根报错仍点名两个项目根（报错模板不制造伪相对路径默认值站点）', async () => {
    const rootA = track(evidenceProject('cr-err-root-a'));
    const rootB = track(evidenceProject('cr-err-root-b'));
    const run = createRun({ projectPath: rootA });
    const err = await runConstraintChecks(run, {
      context: { operation: 'code_implementation', projectPath: rootB, changedFiles: [] },
      mode: 'collect',
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('项目根不匹配');
    expect((err as Error).message).toContain(rootA);
    expect((err as Error).message).toContain(rootB);
  });

  it('假绿反证：changedFiles 未接线（error 级 required）→ passed=false、evaluationComplete=false', async () => {
    const root = track(evidenceProject('cr-unwired'));
    const run = createRun({ projectPath: root });
    const { result, report } = await runConstraintChecks(run, {
      // 库调用方未接线 changedFiles：no_completion 无法判定新鲜度 → ChangedFilesNotWired
      context: { operation: 'code_implementation' },
      mode: 'collect',
    });

    const fact = report.items.find(i => i.ruleId === 'no_completion_without_verification')!;
    expect(fact).toMatchObject({
      required: true,
      execution: 'completed',
      finding: 'unknown',
      reasonCode: 'ChangedFilesNotWired',
    });
    expect(result.passed).toBe(false); // 旧形状同步修复：required unknown 不得 passed=true
    expect(report.executionSuccessful).toBe(true); // 「没查成」不是工具故障
    expect(report.evaluationComplete).toBe(false); // 永不自动放行的机器可读表达
  });

  it('约定未采用（ConventionAbsent）不拉低 passed / evaluationComplete', async () => {
    // file_modification 域：docs_freshness（warning）无约定 → ConventionAbsent skip
    const root = track(createProjectFixture({ name: 'cr-absent' }));
    const run = createRun({ projectPath: root });
    const { result, report } = await runConstraintChecks(run, {
      context: { operation: 'file_modification', changedFiles: [] },
      mode: 'collect',
    });

    const fact = report.items.find(i => i.ruleId === 'docs_freshness')!;
    expect(fact).toMatchObject({ finding: 'not_applicable', reasonCode: 'ConventionAbsent' });
    expect(result.passed).toBe(true);
    expect(report.evaluationComplete).toBe(true);
  });

  it('trigger 未命中不生成 item（zero_trigger 统计不被 N/A 污染）', async () => {
    const root = track(evidenceProject('cr-trigger'));
    const run = createRun({ projectPath: root });
    const { report } = await runConstraintChecks(run, {
      context: { operation: 'design_request', changedFiles: [] },
      mode: 'collect',
    });
    expect(report.items).toHaveLength(0);
    expect(report.evaluationComplete).toBe(true);
  });

  it('read-only 策略跳过 exec 约束：not_run + evaluationComplete=false + 零执行', async () => {
    const root = track(createProjectFixture({
      name: 'cr-notrun',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_marker',
          '    rule: 写标记',
          '    checker: exec',
          '    params:',
          '      command: "echo should-not-run"',
          '    severity: error',
          '',
        ].join('\n'),
      },
    }));
    const execute = jest.fn();
    const run = createRun({ projectPath: root, readOnly: true, execute });
    const { result, report } = await runConstraintChecks(run, {
      context: { operation: 'manual', changedFiles: [] },
      mode: 'collect',
    });

    expect(execute).not.toHaveBeenCalled();
    expect(result.passed).toBe(false);
    const fact = report.items.find(i => i.ruleId === 'app_marker')!;
    expect(fact).toMatchObject({ execution: 'not_run', reasonCode: 'ReadOnlyPolicy' });
    expect(fact.finding).toBeUndefined();
    expect(report.evaluationComplete).toBe(false);
    expect(report.executionSuccessful).toBe(true);
  });

  it('checker 崩溃隔离：execution=failed 的事实面，同 run 其余检查照常，异常不传播', async () => {
    const root = track(createProjectFixture({
      name: 'cr-crash',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 必然崩溃',
          '    checker: crash-test',
          '    severity: error',
          '  - id: app_ok',
          '    rule: 正常通过',
          '    checker: file-exists',
          '    params:',
          '      path: README.md',
          '    severity: warning',
          '',
        ].join('\n'),
        'README.md': '# demo\n',
      },
    }));
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
    try {
      const run = createRun({ projectPath: root });
      const { result, report } = await runConstraintChecks(run, {
        context: { operation: 'manual', changedFiles: [] },
        mode: 'collect',
      });

      // 异常不传播：collect 全量跑完
      const crash = report.items.find(i => i.ruleId === 'app_crash')!;
      expect(crash).toMatchObject({
        required: true,
        execution: 'failed',
        reasonCode: 'CheckerException',
      });
      expect(crash.finding).toBeUndefined();
      expect(crash.evidence).toEqual(['boom']);
      // 工具/配置故障与对象违规分开：executionSuccessful 被拉低，但无查实违规
      expect(report.executionSuccessful).toBe(false);
      expect(report.items.some(i => i.finding === 'fail')).toBe(false);
      // 同 run 其余检查照常完成
      expect(report.items.find(i => i.ruleId === 'app_ok')).toMatchObject({
        execution: 'completed',
        finding: 'pass',
      });
      // 旧形状：故障 satisfied=false → passed=false，reasonCode 落结果面
      expect(result.passed).toBe(false);
      const legacyCrash = result.errors.find(r => r.id === 'app_crash')!;
      expect(legacyCrash.reasonCode).toBe('CheckerException');
      expect(legacyCrash.error).toBe('boom');
    } finally {
      TEMPLATES.delete('crash-test');
    }
  });

  it('block 模式：checker 崩溃（故障组）不抛 ConstraintViolationError、不中断后续检查', async () => {
    const root = track(createProjectFixture({
      name: 'cr-block-crash',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 必然崩溃',
          '    checker: crash-test',
          '    severity: error',
          '  - id: app_second',
          '    rule: 崩溃后仍须轮到',
          '    checker: file-exists',
          '    params:',
          '      path: README.md',
          '    severity: error',
          '',
        ].join('\n'),
        'README.md': '# demo\n',
      },
    }));
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
    try {
      const run = createRun({ projectPath: root });
      // 反证：block 模式对故障组同样不 throw——全量跑完、事实面表达
      const { result, report } = await runConstraintChecks(run, {
        context: { operation: 'manual', changedFiles: [] },
        mode: 'block',
      });

      expect(result.passed).toBe(false);
      expect(report.executionSuccessful).toBe(false);
      const crash = result.errors.find(r => r.id === 'app_crash')!;
      expect(crash.reasonCode).toBe('CheckerException');
      // 故障不中断后续检查：声明在崩溃项之后的 error 级约束照常评估
      const second = result.errors.find(r => r.id === 'app_second')!;
      expect(second.satisfied).toBe(true);
      expect(second.skipped).toBeUndefined();
      expect(report.items.find(i => i.ruleId === 'app_second')).toMatchObject({
        execution: 'completed',
        finding: 'pass',
      });
    } finally {
      TEMPLATES.delete('crash-test');
    }
  });

  it('block 模式：首个 error 级查实违规照旧抛 ConstraintViolationError（#119 契约不动）', async () => {
    const root = track(gitRepoWithoutEvidence('cr-block'));
    const run = createRun({ projectPath: root });
    await expect(
      runConstraintChecks(run, {
        context: { operation: 'code_implementation' },
        mode: 'block',
      })
    ).rejects.toThrow(ConstraintViolationError);
  });

  it('block 模式：查实违规抛错时，此前收进的故障结果随异常带出（异常路径不丢诊断）', async () => {
    const root = track(createProjectFixture({
      name: 'cr-block-faults',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 必然崩溃',
          '    checker: crash-test',
          '    severity: error',
          '  - id: app_violate',
          '    rule: 必违规',
          '    checker: file-exists',
          '    params:',
          '      path: MISSING.md',
          '    severity: error',
          '',
        ].join('\n'),
      },
    }));
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
    try {
      const run = createRun({ projectPath: root });
      const error = await runConstraintChecks(run, {
        context: { operation: 'manual', changedFiles: [] },
        mode: 'block',
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConstraintViolationError);
      const faults = (error as InstanceType<typeof ConstraintViolationError>).faults;
      expect(faults.map(r => r.id)).toEqual(['app_crash']);
      expect(faults[0].reasonCode).toBe('CheckerException');
    } finally {
      TEMPLATES.delete('crash-test');
    }
  });

  it('执行中 trace 回调：block 抛错时已完成的检查回调不丢失', async () => {
    const root = track(gitRepoWithoutEvidence('cr-trace'));
    const seen: string[] = [];
    const run = createRun({
      projectPath: root,
      traceRecorder: { record: (t) => seen.push(t.constraintId) },
    });
    await expect(
      runConstraintChecks(run, {
        context: { operation: 'code_implementation' },
        mode: 'block',
      })
    ).rejects.toThrow(ConstraintViolationError);
    // no_completion（error 级首条，查实违规抛错）的检查在抛错前已发生——
    // 执行中回调至少收到它；旧的事后遍历实现在此断言下丢失全部回调
    expect(seen).toContain('no_completion_without_verification');
  });
});
