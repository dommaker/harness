/**
 * Phase 2 内部 checker 结果收窄测试
 *
 * - CheckerOutcome 判别联合（pass/fail + evidence；not_applicable/unknown + 精确 reasonCode + message）
 * - normalizeCheckOutcome 兼容旧公共 SDK 形状（boolean / 'skip' / CheckSkip / CheckDetail）
 * - ConfigInvalid / CheckerUnregistered / CommandSpawnFailed / CommandTimedOut 走带码类型化故障，
 *   不再借 skip 或中文正则猜分类
 * - exec read-only 由 runner 在 evaluate 前统一产生 not_run（零执行）
 */

import { describe, it, expect } from '@jest/globals';
import * as path from 'path';
import {
  ConstraintCheckFaultError,
  degradeForMissingInputs,
  normalizeCheckOutcome,
  type CheckerOutcome,
  type ConstraintCheck,
} from '../types';
import { getConstraintCheck } from '../index';
import { buildCheckEnv } from '../types';
import { noTestSimplification } from '../no-test-simplification';
import { docsFreshness } from '../docs-freshness';
import { governancePresence } from '../governance-presence';
import { capabilitySync } from '../capability-sync';
import { contextDocSync } from '../context-doc-sync';
import { noHardcodedCredentials } from '../no-hardcoded-credentials';
import { noCompletionWithoutVerification } from '../no-completion-without-verification';
import { execScript } from '../templated/exec';
import { regexScan } from '../templated/regex-scan';
import { fileExists } from '../templated/file-exists';
import { ConstraintChecker } from '../../checker';
import { createCommandExecutionPolicy } from '../../../command-execution-policy';
import { createProjectFixture } from '../../../../test-setup/project-fixture';
import { writePassedVerificationEvidence } from '../../../../test-setup/verification-evidence';
import { createRun } from '../../../run-facts/run';
import { runConstraintChecks } from '../../../run-facts/constraint-run';
import type { Constraint, ConstraintContext } from '../../../../types/constraint';
import type { ExecutionTrace } from '../../../../types/trace';

const CTX: ConstraintContext = { operation: 'manual', projectPath: '/nonexistent' };

describe('normalizeCheckOutcome — CheckerOutcome 与旧公共形状归一', () => {
  it.each([
    [{ kind: 'pass', evidence: [] }, { satisfied: true, skipped: false, evidence: [] }],
    [{ kind: 'pass', evidence: ['hint'] }, { satisfied: true, skipped: false, evidence: ['hint'] }],
    [{ kind: 'fail', evidence: ['a.ts:1'] }, { satisfied: false, skipped: false, evidence: ['a.ts:1'] }],
  ] as Array<[CheckerOutcome, ReturnType<typeof normalizeCheckOutcome>]>)(
    '新形状 %j → 归一 %j',
    (input, expected) => {
      expect(normalizeCheckOutcome(input)).toEqual(expected);
    }
  );

  it('not_applicable / unknown：reasonCode 精确分组 + message 进 skipReason，evidence 恒空', () => {
    expect(
      normalizeCheckOutcome({
        kind: 'not_applicable',
        reasonCode: 'ConventionAbsent',
        message: '未采用约定',
      })
    ).toEqual({
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: '未采用约定',
      reasonCode: 'ConventionAbsent',
    });
    expect(
      normalizeCheckOutcome({
        kind: 'unknown',
        reasonCode: 'MtimeTie',
        message: '同刻不可判',
      })
    ).toEqual({
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: '同刻不可判',
      reasonCode: 'MtimeTie',
    });
  });

  it('旧公共 SDK 形状仍兼容（@deprecated 不裸删）', () => {
    expect(normalizeCheckOutcome(true)).toEqual({ satisfied: true, skipped: false, evidence: [] });
    expect(normalizeCheckOutcome(false)).toEqual({ satisfied: false, skipped: false, evidence: [] });
    expect(normalizeCheckOutcome('skip')).toEqual({
      satisfied: true,
      skipped: true,
      evidence: [],
      reasonCode: 'ConventionAbsent',
    });
    expect(normalizeCheckOutcome({ pass: false, evidence: ['x'] })).toEqual({
      satisfied: false,
      skipped: false,
      evidence: ['x'],
    });
    expect(normalizeCheckOutcome({ skip: true, reason: '旧原因' })).toEqual({
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: '旧原因',
      reasonCode: 'ConventionAbsent',
    });
    expect(normalizeCheckOutcome({ skip: true, reason: '只读', reasonCode: 'ReadOnlyPolicy' })).toEqual({
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: '只读',
      reasonCode: 'ReadOnlyPolicy',
    });
  });

  it('旧 SDK CheckSkip 携带全故障组 reasonCode → runner 归 execution=failed，与 constraintResultToFact 一致', async () => {
    const { classifyCheckOutcome, constraintResultToFact } = await import('../../../run-facts/facts');
    const { FAILURE_REASON_CODES, NOT_RUN_REASON_CODES, UNKNOWN_REASON_CODES } = await import('../../../../types/run-facts');
    const constraint: Constraint = {
      id: 'app_legacy_skip',
      severity: 'error',
      rule: 'r',
      message: 'm',
      enforcement: 'e',
    };

    for (const reasonCode of FAILURE_REASON_CODES) {
      const outcome = normalizeCheckOutcome({ skip: true, reason: `旧式故障：${reasonCode}`, reasonCode });
      const { fact, legacy } = classifyCheckOutcome(constraint, outcome);
      expect(fact).toMatchObject({
        ruleId: 'app_legacy_skip',
        required: true,
        execution: 'failed',
        reasonCode,
      });
      expect(fact.finding).toBeUndefined();
      expect(fact.severity).toBeUndefined();
      expect(legacy.satisfied).toBe(false);
      expect(legacy.reasonCode).toBe(reasonCode);
      expect(constraintResultToFact(legacy)).toMatchObject({ execution: 'failed', reasonCode });
    }

    // NotRun / Unknown / NotApplicable 分组保持精确，不误入 failed
    for (const reasonCode of NOT_RUN_REASON_CODES) {
      const { fact } = classifyCheckOutcome(constraint, normalizeCheckOutcome({ skip: true, reason: 'r', reasonCode }));
      expect(fact).toMatchObject({ execution: 'not_run', reasonCode });
      expect(fact.finding).toBeUndefined();
    }
    for (const reasonCode of UNKNOWN_REASON_CODES) {
      const { fact } = classifyCheckOutcome(constraint, normalizeCheckOutcome({ skip: true, reason: 'r', reasonCode }));
      expect(fact).toMatchObject({ execution: 'completed', finding: 'unknown', reasonCode });
    }
    const { fact: naFact } = classifyCheckOutcome(
      constraint,
      normalizeCheckOutcome({ skip: true, reason: '未采用', reasonCode: 'ConventionAbsent' })
    );
    expect(naFact).toMatchObject({ execution: 'completed', finding: 'not_applicable', reasonCode: 'ConventionAbsent' });
  });

  it('缺输入统一降级为 unknown + EvidenceMissing', () => {
    const env = buildCheckEnv(CTX, {
      stagedDiff: async () => '',
      stagedDiffNames: async () => '',
      srcScan: () => [],
      available: () => false,
    });
    const degraded = degradeForMissingInputs(noTestSimplification, env);
    expect(degraded).toEqual({
      kind: 'unknown',
      reasonCode: 'EvidenceMissing',
      message: 'staged diff 不可得（git 取证失败或未接线）',
    });
    expect(normalizeCheckOutcome(degraded!)).toMatchObject({
      satisfied: true,
      skipped: true,
      reasonCode: 'EvidenceMissing',
    });
  });
});

describe('内置 checker 与模板全部返回 CheckerOutcome', () => {
  it('7 个内置 checker 直接返回新形状（不带旧 pass/skip 键）', async () => {
    const root = createProjectFixture({
      name: 'checker-outcome-builtin',
      files: { 'README.md': '# demo\n' },
    });
    writePassedVerificationEvidence(root);
    const env = buildCheckEnv(
      { operation: 'file_modification', projectPath: root, changedFiles: [] },
      {
        stagedDiff: async () => '',
        stagedDiffNames: async () => '',
        srcScan: () => [],
        available: () => true,
      }
    );
    const outcomes = await Promise.all([
      noCompletionWithoutVerification.evaluate(env),
      noTestSimplification.evaluate(env),
      docsFreshness.evaluate(env),
      noHardcodedCredentials.evaluate(env),
      capabilitySync.evaluate(env),
      contextDocSync.evaluate(env),
      governancePresence.evaluate(env),
    ]);
    for (const outcome of outcomes) {
      expect(outcome).toHaveProperty('kind');
      expect(outcome).not.toHaveProperty('pass');
      expect(outcome).not.toHaveProperty('skip');
      expect(outcome).not.toHaveProperty('satisfied');
    }
    expect(outcomes[0]).toEqual({ kind: 'pass', evidence: [] });
    expect(outcomes[1]).toEqual({ kind: 'pass', evidence: [] });
    expect(outcomes[2]).toMatchObject({ kind: 'not_applicable', reasonCode: 'ConventionAbsent' });
    expect(outcomes[3]).toEqual({ kind: 'pass', evidence: [] });
    expect(outcomes[4]).toMatchObject({ kind: 'not_applicable', reasonCode: 'ConventionAbsent' });
    expect(outcomes[5]).toMatchObject({ kind: 'not_applicable', reasonCode: 'ConventionAbsent' });
    expect(outcomes[6]).toMatchObject({ kind: 'not_applicable', reasonCode: 'ConventionAbsent' });
  });

  it('3 个模板（regex-scan / file-exists / exec）返回 pass/fail 新形状', async () => {
    const root = createProjectFixture({ name: 'checker-outcome-tpl', files: { 'a.txt': 'hello\n' } });
    const env = buildCheckEnv(
      { operation: 'manual', projectPath: root, changedFiles: ['a.txt'] },
      {
        stagedDiff: async () => '',
        stagedDiffNames: async () => '',
        srcScan: () => [],
        available: () => true,
      }
    );
    expect(await fileExists.create('t1', { path: 'a.txt' }).evaluate(env)).toEqual({ kind: 'pass', evidence: [] });
    expect(await fileExists.create('t2', { path: 'gone.txt' }).evaluate(env)).toMatchObject({
      kind: 'fail',
      evidence: expect.any(Array),
    });
    expect(await regexScan.create('t3', { pattern: 'hello', scope: 'content' }).evaluate(env)).toMatchObject({
      kind: 'fail',
    });
    expect(await execScript.create('t4', { command: 'exit 0' }).evaluate(env)).toEqual({ kind: 'pass', evidence: [] });
  });
});

describe('类型化故障（删除中文正则猜分类）', () => {
  it('docs_freshness：context_files enabled-empty 抛 ConfigInvalid 故障而非 skip', async () => {
    const root = createProjectFixture({
      name: 'checker-outcome-config-invalid',
      config: 'governance:\n  context_files:\n    enabled: true\n',
    });
    const env = buildCheckEnv({ operation: 'file_modification', projectPath: root }, 'none');
    await expect(docsFreshness.evaluate(env)).rejects.toMatchObject({
      name: 'ConstraintCheckFaultError',
      reasonCode: 'ConfigInvalid',
    });
  });

  it('未注册模板与未注册 gate / 非 gate 分发抛带码 ConstraintCheckFaultError', () => {
    const unregisteredApp: Constraint = {
      id: 'app_ghost',
      source: 'app',
      channel: 'gate',
      checker: 'ghost-template',
      rule: 'r',
      message: 'm',
      severity: 'error',
      enforcement: 'e',
    };
    expect(() => getConstraintCheck(unregisteredApp)).toThrow(ConstraintCheckFaultError);
    try {
      getConstraintCheck(unregisteredApp);
    } catch (err) {
      expect((err as ConstraintCheckFaultError).reasonCode).toBe('CheckerUnregistered');
    }
  });

  it('单条 check()：非 gate → ConfigInvalid；gate 未注册 → CheckerUnregistered', async () => {
    const checker = new ConstraintChecker();
    const nonGate: Constraint = {
      id: 'disc',
      channel: 'discipline',
      rule: 'r',
      message: 'm',
      severity: 'warning',
      enforcement: 'e',
    };
    await expect(checker.check(nonGate, CTX)).rejects.toMatchObject({
      name: 'ConstraintCheckFaultError',
      reasonCode: 'ConfigInvalid',
    });
    await expect(checker.check({ ...nonGate, id: 'g1', channel: 'gate' }, CTX)).rejects.toMatchObject({
      name: 'ConstraintCheckFaultError',
      reasonCode: 'CheckerUnregistered',
    });
  });

  it('exec：超时 → CommandTimedOut 故障；spawn 失败 → CommandSpawnFailed 故障（均非对象违规）', async () => {
    const root = createProjectFixture({ name: 'checker-outcome-exec-fault' });
    const env = buildCheckEnv({ operation: 'manual', projectPath: root }, 'none');

    await expect(
      execScript.create('app_slow', {
        command: 'node -e "setInterval(() => {}, 1000)"',
        timeoutMs: 300,
      }).evaluate(env)
    ).rejects.toMatchObject({ name: 'ConstraintCheckFaultError', reasonCode: 'CommandTimedOut' });

    const spawnEnv = buildCheckEnv({ operation: 'manual', projectPath: root }, 'none');
    spawnEnv.commandPolicy = createCommandExecutionPolicy({
      execute: async () => ({
        code: null,
        signal: null,
        timedOut: false,
        spawnError: 'shell unavailable',
        stdout: '',
        stderr: '',
        truncated: false,
      }),
    });
    await expect(
      execScript.create('app_spawn', { command: 'echo hi' }).evaluate(spawnEnv)
    ).rejects.toMatchObject({ name: 'ConstraintCheckFaultError', reasonCode: 'CommandSpawnFailed' });

    const report = await runConstraintChecks(createRun({ projectPath: root }), {
      context: { operation: 'manual', changedFiles: [] },
      mode: 'collect',
    });
    expect(report.report.executionSuccessful).toBe(true);

    const failingRun = createRun({
      projectPath: root,
      customConfig: {
        constraints: {
          app_spawn: {
            id: 'app_spawn',
            source: 'app',
            channel: 'gate',
            checker: 'exec',
            params: { command: 'echo hi' },
            rule: 'r',
            message: 'm',
            severity: 'error',
            enforcement: 'e',
          },
        },
        disabled: [],
      },
      execute: async () => ({
        code: null,
        signal: null,
        timedOut: false,
        spawnError: 'shell unavailable',
        stdout: '',
        stderr: '',
        truncated: false,
      }),
    });
    const failed = await runConstraintChecks(failingRun, {
      context: { operation: 'manual', changedFiles: [] },
      mode: 'collect',
    });
    expect(failed.report.executionSuccessful).toBe(false);
    expect(failed.report.items[0]).toMatchObject({
      ruleId: 'app_spawn',
      required: true,
      execution: 'failed',
      reasonCode: 'CommandSpawnFailed',
    });
    expect(failed.report.items[0].finding).toBeUndefined();
  });

  it('exec read-only 由 runner 在 evaluate 前统一产生 not_run + ReadOnlyPolicy，零调用', async () => {
    const root = createProjectFixture({ name: 'checker-outcome-readonly' });
    const execute = jest.fn();
    const run = createRun({
      projectPath: root,
      readOnly: true,
      execute,
      customConfig: {
        constraints: {
          app_ro: {
            id: 'app_ro',
            source: 'app',
            channel: 'gate',
            checker: 'exec',
            params: { command: 'npm test' },
            rule: 'r',
            message: 'm',
            severity: 'error',
            enforcement: 'e',
          },
        },
        disabled: [],
      },
    });
    const traces: ExecutionTrace[] = [];
    run.checker = new ConstraintChecker(
      { record: t => traces.push(t) },
      run.commandPolicy,
      undefined,
      { runId: run.runId, source: run.source }
    );
    const { result, report } = await runConstraintChecks(run, {
      context: { operation: 'manual', changedFiles: [] },
      mode: 'collect',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(report.items[0]).toMatchObject({
      ruleId: 'app_ro',
      required: true,
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
    });
    expect(report.items[0].finding).toBeUndefined();
    expect(report.evaluationComplete).toBe(false);
    expect(result.passed).toBe(false);
    expect(traces[0]).toMatchObject({
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
      result: 'skip',
    });
  });

  it('外部旧式 SDK checker（返回 CheckDetail / boolean）经 runner 仍正确分类', async () => {
    const legacyCheck: ConstraintCheck = {
      id: 'app_legacy',
      evaluate: () => ({ pass: false, evidence: ['legacy-evidence'] }),
    };
    void legacyCheck;
    const root = createProjectFixture({ name: 'checker-outcome-legacy-sdk' });
    const { TEMPLATES } = await import('../index');
    TEMPLATES.set('legacy-sdk-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: (env: Parameters<ConstraintCheck['evaluate']>[0]) => {
          void env;
          return { pass: false, evidence: ['legacy-evidence'] };
        },
      }),
    });
    try {
      const run = createRun({
        projectPath: path.resolve(root),
        customConfig: {
          constraints: {
            app_legacy: {
              id: 'app_legacy',
              source: 'app',
              channel: 'gate',
              checker: 'legacy-sdk-test',
              rule: 'r',
              message: '旧式违规',
              severity: 'error',
              enforcement: 'e',
            },
          },
          disabled: [],
        },
      });
      const { report } = await runConstraintChecks(run, {
        context: { operation: 'manual', changedFiles: [] },
        mode: 'collect',
      });
      expect(report.items[0]).toMatchObject({
        ruleId: 'app_legacy',
        execution: 'completed',
        finding: 'fail',
        severity: 'error',
        evidence: ['legacy-evidence'],
      });
    } finally {
      TEMPLATES.delete('legacy-sdk-test');
    }
  });
});
