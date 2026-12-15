/**
 * 包根快捷函数兼容 Adapter 测试（2026-12-12 架构评估 Phase 2「收口真实实现分叉」）
 *
 * 快捷函数经 createRun 装配后，钉住：
 * - customConfig 仍生效（含 null 旧语义 = 回落项目 merged config）；
 * - onTrace 仍逐条执行中回调（collect 全量、block 抛错前已完成的不丢）；
 * - block 模式 throw ConstraintViolationError 契约不变；collect 模式不抛。
 *
 * 既有契约覆盖（merged config 缺省、onTrace 计数、回调不丢）由
 * collect-constraints.test.ts 从包根出口继续钉住，本文件不重复。
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { checkConstraints, collectConstraints, collectConstraintFacts } from '../quick';
import { CONSTRAINTS } from '../definitions';
import { ConstraintViolationError } from '../../../types/constraint';
import type { ConstraintContext, ConstraintResult } from '../../../types/constraint';
import type { TraceRecorder } from '../../../index';
import type { ExecutionTrace } from '../../../types/trace';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';

let violatingDir: string;
let cleanDir: string;
let VIOLATING: ConstraintContext;
let CLEAN: ConstraintContext;

beforeAll(() => {
  violatingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quick-violating-'));
  cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quick-clean-'));
  execFileSync('git', ['init', '-q'], { cwd: cleanDir, stdio: 'pipe' });
  writePassedVerificationEvidence(cleanDir);

  VIOLATING = {
    operation: 'code_implementation',
    projectPath: violatingDir,
    taskDescription: 'single focused change',
  };
  CLEAN = {
    operation: 'code_implementation',
    projectPath: cleanDir,
    changedFiles: [],
    taskDescription: 'single focused change',
  };
});

afterAll(() => {
  fs.rmSync(violatingDir, { recursive: true, force: true });
  fs.rmSync(cleanDir, { recursive: true, force: true });
});

describe('collectConstraintFacts 公共事实入口', () => {
  const completionOnly = {
    customConfig: {
      constraints: { no_completion_without_verification: CONSTRAINTS.no_completion_without_verification },
      disabled: [],
    },
  };

  async function expectFactsMatchLegacy(context: ConstraintContext) {
    const result = await collectConstraints(context, completionOnly);
    const report = await collectConstraintFacts(context, completionOnly);
    const legacyItems = [...result.errors, ...result.warnings];

    expect(report.items).toHaveLength(legacyItems.length);
    for (const item of legacyItems) {
      const fact = report.items.find(candidate => candidate.ruleId === item.id);
      expect(fact).toEqual({
        ruleId: item.id,
        required: item.severity === 'error',
        execution: 'completed',
        finding: item.satisfied ? 'pass' : 'fail',
        ...(item.satisfied ? {} : { severity: item.severity }),
        ...(item.message ? { message: item.message } : {}),
        evidence: item.evidence ?? [],
      });
    }
    return { result, report };
  }

  it('正常 pass/fail 与旧 collect 结果逐项同源（含 message）', async () => {
    const clean = await expectFactsMatchLegacy(CLEAN);
    expect(clean.result.passed).toBe(true);
    expect(clean.report.items[0].finding).toBe('pass');
    expect(clean.report.items[0]).not.toHaveProperty('message');

    const violating = await expectFactsMatchLegacy(VIOLATING);
    expect(violating.result.passed).toBe(false);
    expect(violating.report.items[0]).toMatchObject({
      finding: 'fail',
      severity: 'error',
      message: violating.result.errors[0].message,
    });
    expect(violating.report.items[0].message).toBeTruthy();
    expect(violating.report.evaluationComplete).toBe(true);
  });

  it('ConventionAbsent → completed + not_applicable，人读 message 保留', async () => {
    const report = await collectConstraintFacts(
      { ...CLEAN, operation: 'file_modification' },
      { customConfig: { constraints: { docs_freshness: CONSTRAINTS.docs_freshness }, disabled: [] } }
    );
    const fact = report.items.find(item => item.ruleId === 'docs_freshness')!;
    expect(fact).toMatchObject({
      required: false,
      execution: 'completed',
      finding: 'not_applicable',
      reasonCode: 'ConventionAbsent',
    });
    expect(fact.message).toContain('docs_freshness');
    expect(fact.message).toContain('跳过评估');
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(true);
  });

  it('app customConfig + 未注册 checker：execution=failed、CheckerUnregistered、无 finding fail，人读 message 保留', async () => {
    const report = await collectConstraintFacts(
      { operation: 'manual', projectPath: cleanDir, changedFiles: [] },
      {
        customConfig: {
          constraints: {
            app_unregistered: {
              id: 'app_unregistered',
              source: 'app',
              channel: 'gate',
              checker: 'ghost-template',
              rule: '引用未注册模板',
              message: '不应静默通过',
              severity: 'error',
              enforcement: 'register-checker',
            },
          },
          disabled: [],
        },
      }
    );
    expect(report.executionSuccessful).toBe(false);
    expect(report.evaluationComplete).toBe(false);
    expect(report.items.some(item => item.finding === 'fail')).toBe(false);
    const fact = report.items.find(item => item.ruleId === 'app_unregistered')!;
    expect(fact).toMatchObject({
      required: true,
      execution: 'failed',
      reasonCode: 'CheckerUnregistered',
    });
    expect(fact.finding).toBeUndefined();
    expect(fact.severity).toBeUndefined();
    expect(fact.evidence).toHaveLength(1);
    expect(fact.message).toBe(
      `约束 app_unregistered 检查器故障（CheckerUnregistered）：${fact.evidence[0]}`
    );
    expect(fact.message).toContain('ghost-template');
  });

  it('source 缺省 library，可由 Adapter 指定；核心不返回放行字段', async () => {
    const empty = await collectConstraintFacts({ ...CLEAN, operation: 'design_request' });
    expect(empty).toMatchObject({ schemaVersion: 2, source: 'library', items: [], evaluationComplete: true });
    expect(empty).not.toHaveProperty('allowed');
    expect(empty).not.toHaveProperty('canProceed');

    const http = await collectConstraintFacts(CLEAN, { ...completionOnly, source: 'http' });
    expect(http.source).toBe('http');
  });

  it('required unknown 在公共入口保持 evaluationComplete=false', async () => {
    const report = await collectConstraintFacts({ ...CLEAN, changedFiles: undefined }, completionOnly);
    expect(report.items[0]).toMatchObject({
      ruleId: 'no_completion_without_verification',
      required: true,
      execution: 'completed',
      finding: 'unknown',
      reasonCode: 'ChangedFilesNotWired',
    });
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(false);
  });

  it('customConfig、null 回落与 onTrace 沿用旧快捷入口语义', async () => {
    const empty = await collectConstraintFacts(VIOLATING, {
      customConfig: { constraints: {}, disabled: [] },
    });
    expect(empty.items).toEqual([]);

    const withNull = await collectConstraintFacts(CLEAN, { customConfig: null });
    const withDefault = await collectConstraintFacts(CLEAN);
    const ids = (items: Array<{ ruleId: string }>) => items.map(item => item.ruleId).sort();
    expect(ids(withNull.items)).toEqual(ids(withDefault.items));

    const traced: ConstraintResult[] = [];
    const report = await collectConstraintFacts(CLEAN, {
      ...completionOnly,
      onTrace: result => traced.push(result),
    });
    expect(traced.map(result => result.id)).toEqual(report.items.map(item => item.ruleId));
  });

  it('traceRecorder：harness 直接写 v2 trace（runId/source/execution/finding），无需消费方手转 v1', async () => {
    const traces: ExecutionTrace[] = [];
    const recorder: TraceRecorder = { record: trace => traces.push(trace) };

    const unknown = await collectConstraintFacts(
      { ...CLEAN, changedFiles: undefined },
      { ...completionOnly, source: 'http', traceRecorder: recorder }
    );
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      schemaVersion: 2,
      runId: unknown.runId,
      source: 'http',
      constraintId: 'no_completion_without_verification',
      execution: 'completed',
      finding: 'unknown',
      reasonCode: 'ChangedFilesNotWired',
      result: 'skip',
    });

    traces.length = 0;
    const pass = await collectConstraintFacts(CLEAN, { ...completionOnly, traceRecorder: recorder });
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      schemaVersion: 2,
      runId: pass.runId,
      source: 'library',
      execution: 'completed',
      finding: 'pass',
      result: 'pass',
    });

    traces.length = 0;
    const fail = await collectConstraintFacts(VIOLATING, { ...completionOnly, traceRecorder: recorder });
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      schemaVersion: 2,
      runId: fail.runId,
      source: 'library',
      execution: 'completed',
      finding: 'fail',
      result: 'fail',
    });
  });

  it('traceRecorder 与 onTrace 并存：v2 trace 与旧 ConstraintResult 回调各走各路', async () => {
    const traces: ExecutionTrace[] = [];
    const legacy: ConstraintResult[] = [];
    const report = await collectConstraintFacts(CLEAN, {
      ...completionOnly,
      traceRecorder: { record: trace => traces.push(trace) },
      onTrace: result => legacy.push(result),
    });
    expect(traces.map(t => [t.constraintId, t.execution, t.finding])).toEqual([
      ['no_completion_without_verification', 'completed', 'pass'],
    ]);
    expect(traces[0].runId).toBe(report.runId);
    expect(legacy.map(r => [r.id, r.satisfied])).toEqual([
      ['no_completion_without_verification', true],
    ]);
  });

  it('缺省加载项目 merged config', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-facts-merged-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
      fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.harness', 'config.yml'),
        'constraints:\n  no_completion_without_verification:\n    enabled: false\n'
      );
      const report = await collectConstraintFacts({
        operation: 'code_implementation',
        projectPath: dir,
        changedFiles: [],
      });
      expect(report.items.some(item => item.ruleId === 'no_completion_without_verification')).toBe(false);
      expect(report.evaluationComplete).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('customConfig 兼容（Phase 2：经 createRun 装配仍生效）', () => {
  it('显式 customConfig 覆盖生效集：空约束集 = 零检查全过', async () => {
    const result = await collectConstraints(VIOLATING, {
      customConfig: { constraints: {}, disabled: [] },
    });
    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
    expect(result.passed).toBe(true);
  });

  it('显式 customConfig 只评调用方给的约束', async () => {
    const customConfig = {
      constraints: { no_completion_without_verification: CONSTRAINTS.no_completion_without_verification },
      disabled: [],
    };
    const violating = await collectConstraints(VIOLATING, { customConfig });
    expect(violating.errors.map((r: ConstraintResult) => r.id)).toEqual(['no_completion_without_verification']);
    expect(violating.passed).toBe(false);

    const clean = await collectConstraints(CLEAN, { customConfig });
    expect(clean.passed).toBe(true);
  });

  it('customConfig 显式 null = 旧语义回落项目 merged config（与缺省 options 同一执法集）', async () => {
    const withNull = await collectConstraints(CLEAN, { customConfig: null });
    const withDefault = await collectConstraints(CLEAN);
    const ids = (rs: ConstraintResult[]) => rs.map((r: ConstraintResult) => r.id).sort();
    expect(ids(withNull.errors)).toEqual(ids(withDefault.errors));
    expect(ids(withNull.warnings)).toEqual(ids(withDefault.warnings));
  });
});

describe('onTrace 兼容（Phase 2：执行中回调不丢）', () => {
  it('collect 模式逐条回调，条数与评估结果同口径', async () => {
    const traced: ConstraintResult[] = [];
    const result = await collectConstraints(CLEAN, { onTrace: (r) => traced.push(r) });
    expect(traced.length).toBe(result.errors.length + result.warnings.length);
  });

  it('block 模式抛错时已完成的回调不丢失', async () => {
    const traced: string[] = [];
    await expect(
      checkConstraints(VIOLATING, { onTrace: (r) => traced.push(r.id) })
    ).rejects.toThrow(ConstraintViolationError);
    expect(traced.length).toBeGreaterThan(0);
  });
});

describe('block/collect 异常契约不变（#119）', () => {
  it('block 模式首个 error 级违规抛 ConstraintViolationError', async () => {
    await expect(checkConstraints(VIOLATING)).rejects.toThrow(ConstraintViolationError);
    // 异常实例带出违规结果（ConstraintViolationError 语义面）
    const error = await checkConstraints(VIOLATING).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConstraintViolationError);
  });

  it('collect 模式不抛：违规照进 errors、passed=false', async () => {
    const result = await collectConstraints(VIOLATING);
    expect(result.passed).toBe(false);
    expect(result.errors.some((r: ConstraintResult) => r.id === 'no_completion_without_verification')).toBe(true);
  });

  it('block 模式干净上下文正常通过', async () => {
    const result = await checkConstraints(CLEAN);
    expect(result.passed).toBe(true);
  });
});
