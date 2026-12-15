/**
 * Phase 0 总验收：包根 collectConstraintFacts 与 CLI report/check 同受控输入对撞
 *
 * 同一项目根、同一受控 checker 输入下：
 * - report JSON 的 constraints 统计、violations 与 run 段直接由 factReport.items 汇总；
 * - 与包根 collectConstraintFacts（source='cli'）对 execution/finding/required/reasonCode 一致；
 * - 旧兼容输出（ConstraintResult / check 人读输出 / report JSON 字段集合）不改写事实。
 */

import { describe, it, expect, beforeEach, afterEach, afterAll } from '@jest/globals';
import * as path from 'path';
import { collectConstraintFacts } from '../../../core/constraints/quick';
import { createRun } from '../../../core/run-facts/run';
import { runConstraintChecks } from '../../../core/run-facts/constraint-run';
import { isUnevaluatedFact } from '../../../core/run-facts/facts';
import { TEMPLATES } from '../../../core/constraints/checkers';
import { report } from '../report';
import { check } from '../check';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';
import type { CheckFact } from '../../../types/run-facts';
import type { ExecutionTrace } from '../../../types/trace';

function parseJsonReport(output: string) {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  return JSON.parse(output.slice(start, end + 1));
}

describe('Phase 0 总验收：包根事实入口与 CLI report/check 同源', () => {
  let io: CapturingIO;
  const originalCI = process.env.CI;

  beforeEach(() => {
    io = captureIO();
    delete process.env.CI;
    TEMPLATES.set('parity-crash', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('parity-boom');
        },
      }),
    });
  });

  afterEach(() => {
    TEMPLATES.delete('parity-crash');
  });

  afterAll(() => {
    if (originalCI === undefined) delete process.env.CI;
    else process.env.CI = originalCI;
  });

  it('同受控输入：unknown / failed / fail / pass 与 report 统计逐项一致', async () => {
    TEMPLATES.set('parity-unknown', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => ({
          kind: 'unknown',
          reasonCode: 'EvidenceMissing',
          message: '受控证据未接线',
        }),
      }),
    });
    const root = createProjectFixture({
      name: 'report-fact-parity',
      config: 'governance:\n  context_files:\n    enabled: true\n',
      files: {
        'README.md': '# demo\n',
        'CAPABILITIES.md': '# Caps\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| a | README.md | ok |\n| 遗魂 | src/gone.ts | gone |\n',
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_unknown',
          '    rule: 证据未接线',
          '    checker: parity-unknown',
          '    severity: error',
          '    trigger: file_modification',
          '  - id: app_crash',
          '    rule: 崩溃项',
          '    checker: parity-crash',
          '    severity: error',
          '    trigger: file_modification',
          '  - id: app_ro_or_pass',
          '    rule: 恒过项',
          '    checker: file-exists',
          '    params:',
          '      path: README.md',
          '    severity: error',
          '    trigger: file_modification',
          '',
        ].join('\n'),
      },
    });
    writePassedVerificationEvidence(root);

    try {
      const facts = await collectConstraintFacts(
        { operation: 'file_modification', projectPath: root },
        { source: 'cli' }
      );
      await report({ format: 'json', projectPath: root }, io);
      const data = parseJsonReport(io.outText());
      const byId = new Map(facts.items.map(item => [item.ruleId, item]));

      // required unknown；崩溃 → failed（非违规）；CAPABILITIES 幽灵 → warning fail
      expect(byId.get('app_unknown')).toMatchObject({
        required: true,
        execution: 'completed',
        finding: 'unknown',
        reasonCode: 'EvidenceMissing',
      });
      expect(byId.get('app_crash')).toMatchObject({
        required: true,
        execution: 'failed',
        reasonCode: 'CheckerException',
      });
      expect(byId.get('app_ro_or_pass')).toMatchObject({
        required: true,
        execution: 'completed',
        finding: 'pass',
      });
      expect(byId.get('docs_freshness')).toMatchObject({
        required: false,
        execution: 'completed',
        finding: 'fail',
      });

      const count = (pred: (f: CheckFact) => boolean) => facts.items.filter(pred).length;
      expect(data.constraints.total).toBe(facts.items.length);
      expect(data.constraints.errors).toBe(count(f => f.required));
      expect(data.constraints.warnings).toBe(count(f => !f.required));
      expect(data.constraints.passed).toBe(count(f => f.finding === 'pass'));
      expect(data.constraints.failed).toBe(count(f => f.required && f.finding === 'fail'));
      expect(data.constraints.warningViolations).toBe(count(f => !f.required && f.finding === 'fail'));
      expect(data.constraints.violations.map((v: { id: string }) => v.id).sort()).toEqual(
        facts.items.filter(f => f.finding === 'fail').map(f => f.ruleId).sort()
      );
      expect(data.run.source).toBe(facts.source);
      expect(data.run.policyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(data.run.executionSuccessful).toBe(facts.executionSuccessful);
      expect(data.run.evaluationComplete).toBe(facts.evaluationComplete);
      // 普通模式字段集合不扩大
      expect(data.constraints).not.toHaveProperty('skipped');
      expect(data.constraints).not.toHaveProperty('skippedConstraints');
    } finally {
      TEMPLATES.delete('parity-unknown');
    }
  });

  it('read-only exec：runner 事实与 CLI report --read-only 一致，零执行', async () => {
    const root = createProjectFixture({
      name: 'report-fact-parity-ro',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_ro_exec',
          '    rule: 执行命令',
          '    checker: exec',
          '    params:',
          '      command: "node -e \\"process.exit(0)\\""',
          '    severity: error',
          '',
        ].join('\n'),
      },
    });
    const traces: ExecutionTrace[] = [];
    const run = createRun({
      projectPath: root,
      readOnly: true,
      source: 'cli',
      traceRecorder: { record: t => traces.push(t) },
    });
    const { report: facts } = await runConstraintChecks(run, {
      context: { operation: 'file_modification', projectPath: root },
      mode: 'collect',
    });
    const result = await report({ format: 'json', projectPath: root, readOnly: true }, io);
    const data = parseJsonReport(io.outText());

    expect(facts.items.find(f => f.ruleId === 'app_ro_exec')).toMatchObject({
      required: true,
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
    });
    expect(result.kind).toBe('skip');
    expect(data.run.executionSuccessful).toBe(facts.executionSuccessful);
    expect(data.run.evaluationComplete).toBe(false);
    expect(data.constraints.passed).toBe(facts.items.filter(f => f.finding === 'pass').length);
    const unevaluated = facts.items.filter(isUnevaluatedFact);
    expect(data.constraints.skipped).toBe(unevaluated.length);
    expect(data.constraints.skippedConstraints.map((s: { id: string }) => s.id)).toEqual(
      unevaluated.map(f => f.ruleId)
    );
    expect(traces.find(t => t.constraintId === 'app_ro_exec')).toMatchObject({
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
      result: 'skip',
    });
  });

  it('CLI check 在 required unknown + checker fault 同存下退出 fail，不产出「已检查」假绿', async () => {
    const root = createProjectFixture({
      name: 'check-fact-parity',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 崩溃项',
          '    checker: parity-crash',
          '    severity: error',
          '    trigger: test_creation',
          '',
        ].join('\n'),
      },
    });
    const ioCheck = captureIO();
    const result = await check({ staged: false, projectPath: root, trigger: 'test_creation' }, ioCheck);
    const out = ioCheck.outText();

    // 非 git 环境 → no_test_simplification required unknown（EvidenceMissing）；app_crash → failed
    expect(out).toContain('error 级约束未评估');
    expect(out).toContain('no_test_simplification');
    expect(out).toContain('error 级检查器故障');
    expect(out).toContain('app_crash');
    expect(out).not.toContain('✅ error 级约束: 全部通过');
    expect(out).not.toContain('✅ 约束检查通过');
    expect(result.kind).toBe('fail');
    if (result.kind === 'fail') {
      expect(result.reason).toContain('required constraints unevaluated');
    }
  });
});
