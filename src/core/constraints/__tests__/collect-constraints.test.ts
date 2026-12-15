/**
 * collectConstraints — 收集模式（架构评审候选1）
 *
 * 与 checkConstraints 共享检查体，唯一差别是不 throw：
 * 铁律违规不抛、全量收进 ironLaws、guidelines 照常、passed 如实。
 * block 模式的 throw 契约由 checker-extra / iron-laws 既有用例钉住，这里只测 collect 侧。
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { ConstraintChecker } from '../checker';
import { collectConstraints as publicCollectConstraints, checkConstraints as publicCheckConstraints } from '../../../index';
import type { ConstraintContext, ConstraintResult } from '../../../types/constraint';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';

// 缺省 no-op trace 记录器：本套件不验 trace 面（trace 面由 trace-injection 套件钉住）
const checker = new ConstraintChecker();

/**
 * 证据夹具（harness#183：验证证据 = .harness/evidence 落盘，不再是 context flag）：
 * VIOLATING 项目无证据（只违 no_completion_without_verification，其余铁律满足）；
 * CLEAN 项目有证据（新鲜度无所依——无 changedFiles——有证据即过）
 */
let violatingDir: string;
let cleanDir: string;
let VIOLATING: ConstraintContext;
let CLEAN: ConstraintContext;

beforeAll(() => {
  violatingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-collect-violating-'));
  cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-collect-clean-'));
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

describe('collectConstraints（收集模式，不抛）', () => {
  it('铁律违规不抛 —— resolves 而非 rejects', async () => {
    await expect(checker.collectConstraints(VIOLATING)).resolves.toBeDefined();
  });

  it('违规铁律如实进 ironLaws：satisfied=false 且 passed=false', async () => {
    const result = await checker.collectConstraints(VIOLATING);
    const violated = result.errors.find((r: ConstraintResult) => r.id === 'no_completion_without_verification');
    expect(violated).toBeDefined();
    expect(violated!.satisfied).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('首个违规不截断：触发域内后续铁律照常评估', async () => {
    // 首条铁律（no_completion_without_verification）违规后，extraTriggers 带入的
    // no_test_simplification 仍须出现在收集结果里
    const result = await checker.collectConstraints({
      ...VIOLATING,
      extraTriggers: ['test_creation'],
    });
    const ids = result.errors.map((r: ConstraintResult) => r.id);
    expect(ids).toContain('no_completion_without_verification');
    expect(ids).toContain('no_test_simplification');
  });

  it('guidelines 照常执行，warningCount 与不满意条目同口径', async () => {
    // 触发域用 module_modification：32c07ed 把 no_hardcoded_credentials 升 error 级后，
    // code_implementation 域内已无 warning 级约束，原断言恒假
    const result = await checker.collectConstraints({ ...VIOLATING, operation: 'module_modification' });
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warningCount).toBe(result.warnings.filter((g: ConstraintResult) => !g.satisfied).length);
  });

  it('干净上下文对照：passed=true、ironLaws 全满意', async () => {
    const result = await checker.collectConstraints(CLEAN);
    expect(result.passed).toBe(true);
    expect(result.errors.every((r: ConstraintResult) => r.satisfied)).toBe(true);
  });
});

describe('包根公共出口 collectConstraints（harness#194，不抛出口上公共面）', () => {
  it('从包根可导入且为函数', () => {
    expect(typeof publicCollectConstraints).toBe('function');
  });

  it('error 级违规不抛：违规照进 errors、passed=false、全量跑完', async () => {
    const result = await publicCollectConstraints({
      ...VIOLATING,
      extraTriggers: ['test_creation'],
    });
    expect(result.passed).toBe(false);
    const ids = result.errors.map((r: ConstraintResult) => r.id);
    expect(ids).toContain('no_completion_without_verification');
    expect(ids).toContain('no_test_simplification');
  });

  it('options 签名与 checkConstraints 同形：onTrace 走 options 对象逐条回调', async () => {
    const traced: ConstraintResult[] = [];
    const result = await publicCollectConstraints(CLEAN, { onTrace: (r) => traced.push(r) });
    expect(result.passed).toBe(true);
    expect(traced.length).toBe(result.errors.length + result.warnings.length);
  });

  it('缺省加载项目 merged config（ADR-0044 假绿修复）：不再退化为裸内置 CONSTRAINTS', async () => {
    // 项目 config.yml 禁用 no_completion_without_verification：走裸内置集必失败
    // （无证据），走 merged 生效集则该约束不存在 → 通过
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-collect-merged-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
      fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.harness', 'config.yml'),
        'constraints:\n  no_completion_without_verification:\n    enabled: false\n'
      );
      const result = await publicCollectConstraints({
        operation: 'code_implementation',
        projectPath: dir,
        changedFiles: [],
      });
      expect(result.errors.some((r: ConstraintResult) => r.id === 'no_completion_without_verification')).toBe(false);
      expect(result.passed).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('onTrace 为执行中回调：block 模式抛错时已完成的回调不丢失（ADR-0044 trace 双轨收口）', async () => {
    const traced: ConstraintResult[] = [];
    // VIOLATING 触发 no_completion 查实违规 → block 模式 checkConstraints 抛错；
    // 执行中回调在抛错前已逐条发出（旧事后遍历实现在此断言下整批丢失）
    await expect(
      publicCheckConstraints(VIOLATING, { onTrace: (r) => traced.push(r) })
    ).rejects.toThrow();
    expect(traced.some((r: ConstraintResult) => r.id === 'no_completion_without_verification')).toBe(true);
  });

  it('required unknown 不保持 passed=true：changedFiles 未接线的 error 级项拉低 passed（假绿反证）', async () => {
    // 无 changedFiles（库调用方未接线）+ 有证据：no_completion 无法判定新鲜度
    // → ChangedFilesNotWired（unknown）→ passed 必须为 false
    const result = await publicCollectConstraints({
      operation: 'code_implementation',
      projectPath: cleanDir, // 有证据（新鲜度无所依即过），但 changedFiles 缺省未接线
    });
    const ncwv = result.errors.find((r: ConstraintResult) => r.id === 'no_completion_without_verification');
    expect(ncwv?.skipped).toBe(true);
    expect(ncwv?.reasonCode).toBe('ChangedFilesNotWired');
    expect(result.passed).toBe(false);
  });
});
