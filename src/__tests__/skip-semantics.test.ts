/**
 * skip 三态语义测试（ADR-0001 P4）
 *
 * 覆盖：
 * - 三条存在性探测（capability_sync / context_doc_sync / docs_freshness）有/无约定两路
 * - error 级 skip 不阻断 checkConstraints
 * - detectTrigger 代码文件 → 附加 code_implementation 推断
 * - trace 记录 result: 'skip'；TraceAnalyzer 的 pass/fail 率分母不计 skip
 *
 * harness#183：flag 型 error 约束（hasVerificationEvidence 三态）随证据源重构退役，
 * no_completion_without_verification 改为 checker 体内读 .harness/evidence；
 * 「error 级 skip 不阻断」的钉子和 trace skip 形态改用 docs_freshness 的存在性探测承载。
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { ConstraintChecker } from '../core/constraints/checker';
import { detectTrigger, buildConstraintContext } from '../core/constraints/context-builder';
import { summarizeTraces } from '../monitoring/trace-analyzer';
import type { Constraint, ConstraintContext } from '../types/constraint';
import type { ExecutionTrace } from '../types/trace';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';

/** 套件共用 checker：显式 no-op 记录器（trace 断言的用例自带记录器实例） */
const checker = new ConstraintChecker({ record: () => undefined });

function makeConstraint(
  id: string,
  severity: 'error' | 'warning',
  trigger: string = 'commit'
): Constraint {
  return { id, severity, rule: 'TEST', message: 'test', trigger, enforcement: 'test' };
}

describe('skip 三态语义（ADR-0001）', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-test-skip-semantics-'));
    execSync('git init', { cwd: tempDir });
    execSync('git config user.email "test@test.com"', { cwd: tempDir });
    execSync('git config user.name "Test"', { cwd: tempDir });
    fs.writeFileSync(path.join(tempDir, 'initial.txt'), 'initial');
    execSync('git add .', { cwd: tempDir });
    execSync('git commit -m "init"', { cwd: tempDir });
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe('capability_sync 存在性探测', () => {
    it('无 CAPABILITIES.md（未采用约定）→ skip，不计 fail', async () => {
      const dir = path.join(tempDir, 'cap-skip');
      fs.mkdirSync(dir, { recursive: true });

      const result = await checker.check(makeConstraint('capability_sync', 'warning'), {
        operation: 'commit',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBe(true);
      expect(result.satisfied).toBe(true); // fail-open：skip 不产生违规

      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('有 CAPABILITIES.md（采用约定）→ 正常评估，非 skip', async () => {
      const dir = path.join(tempDir, 'cap-adopted');
      fs.mkdirSync(dir, { recursive: true });
      // 散文文档（无表格）历史放行；此处只验证"进入评估"而非 skip
      fs.writeFileSync(path.join(dir, 'CAPABILITIES.md'), '# Capabilities\n\n- Feature: test');

      const result = await checker.check(makeConstraint('capability_sync', 'warning'), {
        operation: 'commit',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBeUndefined();
      expect(result.satisfied).toBe(true);

      fs.rmSync(dir, { recursive: true, force: true });
    });
  });

  describe('context_doc_sync 存在性探测', () => {
    it('无 context_files 配置（未采用约定）→ skip', async () => {
      const dir = path.join(tempDir, 'ctx-skip');
      fs.mkdirSync(dir, { recursive: true });

      const result = await checker.check(makeConstraint('context_doc_sync', 'warning'), {
        operation: 'module_modification',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBe(true);
      expect(result.satisfied).toBe(true);

      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('配置了 required_dirs 且缺少 CONTEXT.md → fail（非 skip）', async () => {
      const dir = path.join(tempDir, 'ctx-fail');
      fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

      const yaml = require('../utils/yaml');
      fs.writeFileSync(
        path.join(dir, '.harness', 'config.yml'),
        yaml.dump({ governance: { context_files: { enabled: true, required_dirs: ['src'] } } })
      );

      const result = await checker.check(makeConstraint('context_doc_sync', 'warning'), {
        operation: 'module_modification',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBeUndefined();
      expect(result.satisfied).toBe(false);

      fs.rmSync(dir, { recursive: true, force: true });
    });
  });

  describe('docs_freshness 存在性探测', () => {
    it('无任何 freshness 配置/目标 → skip', async () => {
      const dir = path.join(tempDir, 'fresh-skip');
      fs.mkdirSync(dir, { recursive: true });

      const result = await checker.check(makeConstraint('docs_freshness', 'error', 'file_modification'), {
        operation: 'file_modification',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBe(true);
      expect(result.satisfied).toBe(true);

      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('有 CAPABILITIES.md 目标 → 正常评估（幽灵条目仍 fail，非 skip）', async () => {
      const dir = path.join(tempDir, 'fresh-adopted');
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| ghost | src/ghost.ts | 不存在 |'
      );

      const result = await checker.check(makeConstraint('docs_freshness', 'error', 'file_modification'), {
        operation: 'file_modification',
        projectPath: dir,
      } as ConstraintContext);

      expect(result.skipped).toBeUndefined();
      expect(result.satisfied).toBe(false);

      fs.rmSync(dir, { recursive: true, force: true });
    });
  });

  describe('约束的 skip / fail 语义', () => {
    it('warning 级 skip 不阻断 checkConstraints（docs_freshness 存在性探测承载）', async () => {
      // 无任何 freshness 约定/目标的空目录：docs_freshness skip（harness#183 前由
      // no_completion_without_verification 的 flag 未接线承载该语义；
      // ADR-0032 起 docs_freshness 降 warning 级，skip 落 warnings 桶而非 errors 桶）
      const result = await checker.checkConstraints({
        operation: 'file_modification',
        projectPath: path.join(tempDir, 'empty'),
      });

      expect(result.passed).toBe(true);
      const skippedIds = result.warnings.filter(r => r.skipped).map(r => r.id);
      expect(skippedIds).toEqual(
        expect.arrayContaining(['docs_freshness'])
      );
    });

    it('无验证证据仍按 fail 阻断（skip 语义不改变 fail-closed）', async () => {
      await expect(
        checker.checkConstraints({
          operation: 'code_implementation',
          projectPath: path.join(tempDir, 'empty'),
        })
      ).rejects.toThrow();
    });
  });

  describe('detectTrigger 补 code_implementation 推断', () => {
    let triggerDir: string;

    beforeAll(() => {
      triggerDir = path.join(tempDir, 'trigger-probe');
      // src/ 下有已提交 .ts 文件 → detectSourceRoots 命中 'src'
      fs.mkdirSync(path.join(triggerDir, 'src', '__tests__'), { recursive: true });
      fs.writeFileSync(path.join(triggerDir, 'src', 'existing.ts'), 'export const x = 1;');
      fs.writeFileSync(path.join(triggerDir, 'src', '__tests__', 'existing.test.ts'), 'test("x", () => {});');
      execSync('git init', { cwd: triggerDir });
      execSync('git config user.email "test@test.com"', { cwd: triggerDir });
      execSync('git config user.name "Test"', { cwd: triggerDir });
      execSync('git add .', { cwd: triggerDir });
      execSync('git commit -m "init"', { cwd: triggerDir });
    });

    it('源码根内代码变更 → [module_modification, code_implementation]', () => {
      const result = detectTrigger(['src/existing.ts'], { projectPath: triggerDir });
      expect(result).toEqual(['module_modification', 'code_implementation']);
    });

    it('纯文档/配置变更 → 仅 file_modification，不附加 code_implementation', () => {
      const result = detectTrigger(['README.md', 'docs/design.md', '.harness/config.yml'], {
        projectPath: triggerDir,
      });
      expect(result).toBe('file_modification');
    });

    it('源码根外的代码文件 → file_modification + code_implementation', () => {
      const result = detectTrigger(['scripts/build.js'], { projectPath: triggerDir });
      expect(result).toEqual(['file_modification', 'code_implementation']);
    });

    it('仅测试变更 → test_creation + code_implementation', () => {
      const result = detectTrigger(['src/__tests__/existing.test.ts'], { projectPath: triggerDir });
      expect(result).toEqual(['test_creation', 'code_implementation']);
    });

    it('混合源码 + 测试变更 → 保留主操作 module_modification，叠加 test_creation（不重复）', () => {
      const result = detectTrigger(['src/existing.ts', 'src/__tests__/existing.test.ts'], {
        projectPath: triggerDir,
      });
      expect(result).toEqual(['module_modification', 'code_implementation', 'test_creation']);
    });

    it('新目录源码 + 测试变更 → module_creation + code_implementation + test_creation', () => {
      const result = detectTrigger(['src/brand-new/mod.ts', 'src/brand-new/mod.test.ts'], {
        projectPath: triggerDir,
      });
      expect(result).toEqual(['module_creation', 'code_implementation', 'test_creation']);
    });

    it('显式 trigger 优先，不做推断', () => {
      const result = detectTrigger(['src/existing.ts'], {
        trigger: 'design_request',
        projectPath: triggerDir,
      });
      expect(result).toBe('design_request');
    });

    it('buildConstraintContext：代码变更 → operation 主推断 + extraTriggers 携带 code_implementation', async () => {
      execSync('git add src/existing.ts', { cwd: triggerDir });
      fs.writeFileSync(path.join(triggerDir, 'src', 'existing.ts'), 'export const x = 2;');
      execSync('git add src/existing.ts', { cwd: triggerDir });

      const ctx = await buildConstraintContext({ projectPath: triggerDir, staged: true });

      expect(ctx.operation).toBe('module_modification');
      expect(ctx.extraTriggers).toEqual(['code_implementation']);
    });
  });

  describe('trace 的 skip 形态', () => {
    it('recordTrace：skip 记录为 result: skip', async () => {
      const records: ExecutionTrace[] = [];
      const recording = new ConstraintChecker({ record: (t) => records.push(t) });

      // skip 形态由 docs_freshness 存在性探测承载（harness#183 前是 flag 未接线的
      // no_completion_without_verification）
      await recording.checkConstraints({
        operation: 'file_modification',
        projectPath: path.join(tempDir, 'empty'),
      });

      const skipTraces = records.filter(t => t.result === 'skip');
      expect(skipTraces.map(t => t.constraintId)).toEqual(
        expect.arrayContaining(['docs_freshness'])
      );
    });

    it('summarizeTraces：skip 单独计数，不计入 pass/fail 率分母', () => {
      const traces: ExecutionTrace[] = [
        { constraintId: 'c1', severity: 'error', timestamp: 1, result: 'pass' },
        { constraintId: 'c1', severity: 'error', timestamp: 2, result: 'skip' },
        { constraintId: 'c1', severity: 'error', timestamp: 3, result: 'skip' },
        { constraintId: 'c1', severity: 'error', timestamp: 4, result: 'fail' },
      ];

      const [summary] = summarizeTraces(traces);
      expect(summary.totalChecks).toBe(4);
      expect(summary.skipCount).toBe(2);
      // 分母 = 4 - 2 = 2（仅实际评估次数）
      expect(summary.passRate).toBe(0.5);
      expect(summary.failRate).toBe(0.5);
    });
  });
});
