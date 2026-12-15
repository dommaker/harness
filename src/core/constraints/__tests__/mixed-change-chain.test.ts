/**
 * 变更集 → 触发 → 适用约束 → 执行结果 端到端反例（2026-12-15 架构评估 §4 P0）
 *
 * 公共边界 = 包根 collectConstraintFacts + buildConstraintContext，真实 Git 取证。
 * 假凭证一律拼接构造，避免测试源文件自身被凭证扫描命中。
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { describe, it, expect } from '@jest/globals';
import {
  CONSTRAINTS,
  buildCheckEnv,
  collectConstraintFacts,
  type MergedConstraintsConfig,
} from '../../../index';
import { buildConstraintContext } from '../context-builder';
import { noHardcodedCredentials } from '../checkers/no-hardcoded-credentials';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import { writePassedVerificationEvidence } from '../../../test-setup/verification-evidence';

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
}

function onlyConstraints(...ids: Array<keyof typeof CONSTRAINTS>): MergedConstraintsConfig {
  return {
    constraints: Object.fromEntries(ids.map(id => [id, CONSTRAINTS[id]])),
    disabled: [],
  };
}

function initRepo(name: string, files: Record<string, string>): string {
  const dir = createProjectFixture({ name, files });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'baseline');
  return dir;
}

describe('P0：凭证扫描并集与证据降级（变更集 → 包根 collectConstraintFacts）', () => {
  it('staged 干净变更有新增行 + untracked 假凭证：不短路，untracked 文件内容命中 fail', async () => {
    const dir = initRepo('cred-mixed-staged-untracked', {
      'src/clean.ts': 'export const value = 1;\n',
    });
    fs.writeFileSync(path.join(dir, 'src/clean.ts'), 'export const value = 2;\n');
    git(dir, 'add', '--', 'src/clean.ts');

    const fakeValue = 'ghp_' + '1234567890abcdefghijklmnopqrst';
    fs.writeFileSync(
      path.join(dir, 'src/untracked-secret.ts'),
      'const to' + 'ken = "' + fakeValue + '";\n'
    );

    const context = buildConstraintContext({ projectPath: dir, staged: true });
    expect(context.changedFiles).toEqual(
      expect.arrayContaining(['src/clean.ts', 'src/untracked-secret.ts'])
    );

    const report = await collectConstraintFacts(context, {
      customConfig: onlyConstraints('no_hardcoded_credentials'),
    });
    const fact = report.items.find(item => item.ruleId === 'no_hardcoded_credentials');

    expect(fact).toMatchObject({
      execution: 'completed',
      finding: 'fail',
      severity: 'error',
    });
    expect(fact?.evidence).toEqual(
      expect.arrayContaining([expect.stringContaining('src/untracked-secret.ts:1')])
    );
    expect(fact?.evidence.join('\n')).not.toContain(fakeValue);
  });

  it('staged 与 untracked 全干净：正常 pass，不误报 unknown', async () => {
    const dir = initRepo('cred-clean-mixed', {
      'src/clean.ts': 'export const value = 1;\n',
    });
    fs.writeFileSync(path.join(dir, 'src/clean.ts'), 'export const value = 2;\n');
    git(dir, 'add', '--', 'src/clean.ts');
    fs.writeFileSync(path.join(dir, 'src/new.ts'), 'export const fresh = 1;\n');

    const context = buildConstraintContext({ projectPath: dir, staged: true });
    const report = await collectConstraintFacts(context, {
      customConfig: onlyConstraints('no_hardcoded_credentials'),
    });

    expect(report.items).toHaveLength(1);
    expect(report.items[0]).toMatchObject({
      ruleId: 'no_hardcoded_credentials',
      execution: 'completed',
      finding: 'pass',
    });
    expect(report.evaluationComplete).toBe(true);
  });

  it('非 Git 目录无证据：staged diff 与变更清单均不可得 → unknown + EvidenceMissing', async () => {
    const dir = createProjectFixture({
      name: 'cred-non-git',
      files: { 'src/a.ts': 'export const a = 1;\n' },
    });

    const context = buildConstraintContext({ projectPath: dir, staged: true, trigger: 'commit' });
    const report = await collectConstraintFacts(context, {
      customConfig: onlyConstraints('no_hardcoded_credentials'),
    });
    const fact = report.items.find(item => item.ruleId === 'no_hardcoded_credentials');

    expect(fact).toMatchObject({
      execution: 'completed',
      finding: 'unknown',
      reasonCode: 'EvidenceMissing',
    });
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(false);
  });

  it('非 Git 目录显式传入 changedFiles：仍按文件内容正常扫描（命中 fail / 干净 pass）', async () => {
    const dir = createProjectFixture({
      name: 'cred-non-git-explicit',
      files: {
        'src/secret.ts': 'const api' + 'Key = "abcdef123456789";\n',
        'src/clean.ts': 'export const a = 1;\n',
      },
    });

    const hit = await collectConstraintFacts(
      { operation: 'commit', projectPath: dir, changedFiles: ['src/secret.ts'] },
      { customConfig: onlyConstraints('no_hardcoded_credentials') }
    );
    expect(hit.items[0]).toMatchObject({ finding: 'fail', severity: 'error' });

    const clean = await collectConstraintFacts(
      { operation: 'commit', projectPath: dir, changedFiles: ['src/clean.ts'] },
      { customConfig: onlyConstraints('no_hardcoded_credentials') }
    );
    expect(clean.items[0]).toMatchObject({ finding: 'pass' });
    expect(clean.evaluationComplete).toBe(true);
  });

  it('显式空 diff + 空 changedFiles（证据可用）：按正常无变更 pass', async () => {
    const dir = createProjectFixture({ name: 'cred-explicit-empty', files: {} });
    const env = buildCheckEnv(
      { operation: 'commit', projectPath: dir, changedFiles: [] },
      {
        stagedDiff: async () => '',
        stagedDiffNames: async () => '',
        srcScan: () => [],
        available: () => true,
      }
    );
    expect(await noHardcodedCredentials.evaluate(env)).toEqual({ kind: 'pass', evidence: [] });
  });
});

describe('P0：混合源码 + 测试变更触发链（变更集 → 触发 → 适用约束 → 执行结果）', () => {
  it('源码与测试断言净删除同时 staged：保留 module_modification，no_test_simplification 进 items 且 fail', async () => {
    const dir = initRepo('mixed-trigger-net-delete', {
      'src/app.ts': 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
      'src/__tests__/app.test.ts': [
        'test("add", () => {',
        '  expect(add(1, 2)).toBe(3);',
        '  expect(add(0, 0)).toBe(0);',
        '});',
        '',
      ].join('\n'),
    });
    fs.writeFileSync(
      path.join(dir, 'src/app.ts'),
      'export function add(a: number, b: number) {\n  return a + b;\n}\nexport const version = 2;\n'
    );
    fs.writeFileSync(
      path.join(dir, 'src/__tests__/app.test.ts'),
      'test("add", () => {\n  expect(add(1, 2)).toBe(3);\n});\n'
    );
    git(dir, 'add', '--', 'src/app.ts', 'src/__tests__/app.test.ts');
    writePassedVerificationEvidence(dir);

    const context = buildConstraintContext({ projectPath: dir, staged: true });
    expect(context.operation).toBe('module_modification');
    expect(context.extraTriggers).toEqual(['code_implementation', 'test_creation']);

    const report = await collectConstraintFacts(context);
    const fact = report.items.find(item => item.ruleId === 'no_test_simplification');

    expect(fact).toMatchObject({
      execution: 'completed',
      finding: 'fail',
      severity: 'error',
    });
    expect(fact?.evidence).toEqual(
      expect.arrayContaining([expect.stringContaining('src/__tests__/app.test.ts: 净删除断言 1 条')])
    );
  });

  it('混合源码 + 测试配对改写（删增等量）：no_test_simplification 进 items 且 pass', async () => {
    const dir = initRepo('mixed-trigger-paired', {
      'src/app.ts': 'export const value = 1;\n',
      'src/__tests__/app.test.ts': [
        'test("value", () => {',
        '  expect(value).toBe(1);',
        '  expect(value + 1).toBe(2);',
        '});',
        '',
      ].join('\n'),
    });
    fs.writeFileSync(path.join(dir, 'src/app.ts'), 'export const value = 10;\n');
    fs.writeFileSync(
      path.join(dir, 'src/__tests__/app.test.ts'),
      [
        'test("value renamed", () => {',
        '  expect(value).toBe(10);',
        '  expect(value / 2).toBe(5);',
        '});',
        '',
      ].join('\n')
    );
    git(dir, 'add', '--', 'src/app.ts', 'src/__tests__/app.test.ts');
    writePassedVerificationEvidence(dir);

    const context = buildConstraintContext({ projectPath: dir, staged: true });
    const report = await collectConstraintFacts(context);
    const fact = report.items.find(item => item.ruleId === 'no_test_simplification');

    expect(fact).toMatchObject({
      ruleId: 'no_test_simplification',
      execution: 'completed',
      finding: 'pass',
    });
  });
});
