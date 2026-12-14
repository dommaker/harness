/**
 * 包根快捷函数兼容 Adapter 测试（2026-12-12 架构评估 Phase 2「收口真实实现分叉」）
 *
 * 快捷函数内部改经 RunFactory 装配（与 ProjectHarness 同一工厂）后，钉住：
 * - 同一输入下快捷函数（旧形状 ConstraintCheckResult）与 ProjectHarness
 *   （五轴 RunFactReport）核心事实一致（ruleId/severity/finding）；
 * - customConfig 仍生效（含 null 旧语义 = 回落项目 merged config）；
 * - onTrace 仍逐条执行中回调（collect 全量、block 抛错前已完成的不丢）；
 * - block 模式 throw ConstraintViolationError 契约不变；collect 模式不抛。
 *
 * 既有契约覆盖（merged config 缺省、onTrace 计数、回调不丢）由
 * collect-constraints.test.ts 从包根出口继续钉住，本文件不重复。
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { checkConstraints, collectConstraints } from '../quick';
import { createProjectHarness } from '../../run-facts/project-harness';
import { CONSTRAINTS } from '../definitions';
import { ConstraintViolationError } from '../../../types/constraint';
import type { ConstraintContext, ConstraintResult } from '../../../types/constraint';
import type { CheckFact, RunFactReport } from '../../../types/run-facts';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

let violatingDir: string;
let cleanDir: string;
let VIOLATING: ConstraintContext;
let CLEAN: ConstraintContext;

beforeAll(() => {
  violatingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quick-violating-'));
  cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quick-clean-'));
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

function factIndex(report: RunFactReport): Map<string, CheckFact> {
  return new Map(report.items.map(item => [item.ruleId, item]));
}

/** 旧形状结果与五轴事实对撞：ruleId 集合一致 + severity/finding 逐条同口径 */
async function expectConsistentWithHarness(context: ConstraintContext) {
  const result = await collectConstraints(context);
  const report = await createProjectHarness({
    projectPath: context.projectPath || process.cwd(),
  }).checkConstraints({ context, mode: 'collect' });

  const resultIds = [...result.errors, ...result.warnings].map((r: ConstraintResult) => r.id).sort();
  const factIds = report.items.map(item => item.ruleId).sort();
  expect(resultIds).toEqual(factIds);

  const facts = factIndex(report);
  for (const r of [...result.errors, ...result.warnings]) {
    const fact = facts.get(r.id)!;
    // severity 轴：error 级 = required
    expect(fact.required).toBe(r.severity === 'error');
    // finding 轴：非 skipped 的结果必须 pass/fail 与 satisfied 同口径
    if (!r.skipped) {
      expect(fact.finding).toBe(r.satisfied ? 'pass' : 'fail');
    }
  }
  return result;
}

describe('快捷函数 × ProjectHarness 同输入事实一致（Phase 2 收口验收）', () => {
  it('干净上下文：ruleId/severity/finding 逐条一致', async () => {
    const result = await expectConsistentWithHarness(CLEAN);
    expect(result.passed).toBe(true);
  });

  it('违规上下文：ruleId/severity/finding 逐条一致', async () => {
    const result = await expectConsistentWithHarness(VIOLATING);
    expect(result.passed).toBe(false);
  });

  it('report 的 source 为 library（快捷函数入口缺省来源）', async () => {
    const report = await createProjectHarness({ projectPath: cleanDir }).checkConstraints({
      context: CLEAN,
      mode: 'collect',
    });
    expect(report.source).toBe('library');
  });
});

describe('customConfig 兼容（Phase 2：经 RunFactory 装配仍生效）', () => {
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
