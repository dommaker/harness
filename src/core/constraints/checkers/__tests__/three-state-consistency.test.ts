/**
 * context_files 三态对照测试（工单 84 / Phase 2）
 *
 * 同一组 fixture 同时跑 context_doc_sync 与 docs_freshness 两条约束，
 * 钉死 triage 裁决口径：未配置 / enabled:false → 双双 not_applicable（ConventionAbsent）；
 * enabled 但无目标 → 双双抛 ConfigInvalid 类型化故障（不借 skip 表达）；
 * enabled 且非空 → 两条约束按同一组 dirs 评估且判定一致。
 * 项目根由 src/test-setup/project-fixture 声明式构造（回收仍走 mkdtemp-cleanup）。
 */

import { describe, it, expect } from '@jest/globals';
import { contextDocSync } from '../context-doc-sync';
import { docsFreshness } from '../docs-freshness';
import { buildCheckEnv, normalizeCheckOutcome, type CheckOutcome } from '../types';
import { ConstraintCheckFaultError } from '../types';
import { collectSourceFiles } from '../../../../test-setup/source-files';
import { createProjectFixture } from '../../../../test-setup/project-fixture';
import type { ConstraintContext } from '../../../../types/constraint';

const TABLE_HEAD = '| 模块 | 文件 | 说明 |\n|------|------|------|\n';

interface Fixture {
  configYml?: string;
  contextMdDirs?: string[];
  files?: string[];
  capabilitiesBody?: string;
}

function setupDir(name: string, fixture: Fixture = {}): string {
  return createProjectFixture({
    name: `three-state-${name}`,
    config: fixture.configYml,
    files: {
      ...Object.fromEntries((fixture.files ?? []).map(f => [f, 'export const x = 1;'])),
      ...Object.fromEntries((fixture.contextMdDirs ?? []).map(d => [`${d}/CONTEXT.md`, `# ${d}\n`])),
      ...(fixture.capabilitiesBody === undefined
        ? {}
        : { 'CAPABILITIES.md': `# Capabilities\n\n${fixture.capabilitiesBody}` }),
    },
  });
}

const CTX_FILES = (enabled: boolean, dirs?: string[]) =>
  `governance:\n  context_files:\n    enabled: ${enabled}\n` +
  (dirs ? `    required_dirs: [${dirs.map(d => `'${d}'`).join(', ')}]\n` : '');

function evalContextDocSync(dir: string) {
  const context: ConstraintContext = { operation: 'module_modification', projectPath: dir };
  return contextDocSync.evaluate(buildCheckEnv(context, 'none'));
}

function evalDocsFreshness(dir: string) {
  const context: ConstraintContext = { operation: 'file_modification', projectPath: dir };
  return docsFreshness.evaluate(
    buildCheckEnv(context, {
      stagedDiff: async () => '',
      stagedDiffNames: async () => '',
      srcScan: (root: string) => collectSourceFiles(dir, [root]),
      available: () => true,
    })
  );
}

/** 三态判定（比较判定结论本身，不比较返回形状——harness#119 后 checker 可带回证据） */
function verdictOf(outcome: CheckOutcome): true | false | 'skip' {
  const normalized = normalizeCheckOutcome(outcome);
  return normalized.skipped ? 'skip' : normalized.satisfied;
}

/** 同一 fixture 上两条约束的判定必须一致（对照断言） */
async function expectBoth(dir: string, verdict: true | false | 'skip'): Promise<void> {
  expect(verdictOf(await evalContextDocSync(dir))).toBe(verdict);
  expect(verdictOf(await evalDocsFreshness(dir))).toBe(verdict);
}

describe('context_files 三态对照 — context_doc_sync vs docs_freshness（工单 84）', () => {
  it('未配置（无 config.yml）→ 双双 skip', async () => {
    await expectBoth(setupDir('no-config'), 'skip');
  });

  it('governance.context_files 段缺失 → 双双 skip', async () => {
    await expectBoth(setupDir('no-section', { configYml: 'preset: standard\n' }), 'skip');
  });

  it('enabled: false（约定未采用）→ 双双 skip', async () => {
    await expectBoth(setupDir('disabled', { configYml: CTX_FILES(false, ['src']) }), 'skip');
  });

  it.each([
    ['no-dirs', CTX_FILES(true)],
    ['empty-dirs', CTX_FILES(true, [])],
    ['dirty-dirs', 'governance:\n  context_files:\n    enabled: true\n    required_dirs: [1, null]\n'],
  ])('enabled 但无目标（%s）→ 双双抛 ConfigInvalid 故障（不借 skip 表达）', async (name, configYml) => {
    const dir = setupDir(name, { configYml });
    await expect(Promise.resolve(evalContextDocSync(dir))).rejects.toMatchObject({
      name: 'ConstraintCheckFaultError',
      reasonCode: 'ConfigInvalid',
    });
    await expect(evalDocsFreshness(dir)).rejects.toMatchObject({
      name: 'ConstraintCheckFaultError',
      reasonCode: 'ConfigInvalid',
    });
  });

  it('enabled 且非空 + CONTEXT.md 齐全 → 双双 pass（同一组 dirs 同一判定）', async () => {
    await expectBoth(
      setupDir('all-present', {
        configYml: CTX_FILES(true, ['src', 'bin']),
        contextMdDirs: ['src', 'bin'],
      }),
      true
    );
  });

  it('enabled 且非空 + CONTEXT.md 缺失 → 双双 fail', async () => {
    await expectBoth(
      setupDir('missing-doc', { configYml: CTX_FILES(true, ['src', 'bin']) }),
      false
    );
  });
});

describe('docs_freshness 评估段配置故障（工单 84 + Phase 2：类型化 ConfigInvalid，不借 skip）', () => {
  const expectConfigInvalid = async (dir: string) => {
    const err = await Promise.resolve(evalDocsFreshness(dir)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConstraintCheckFaultError);
    expect((err as ConstraintCheckFaultError).reasonCode).toBe('ConfigInvalid');
    expect((err as Error).message).toContain('required_dirs 为空');
  };

  it('doc_freshness.checks 已配 + enabled 但 required_dirs 缺失 → 抛 ConfigInvalid 故障', async () => {
    await expectConfigInvalid(
      setupDir('checks-plus-empty', {
        configYml:
          'governance:\n  doc_freshness:\n    checks:\n      - type: changelog_version\n  context_files:\n    enabled: true\n',
      })
    );
  });

  it('enabled 但空 + CAPABILITIES.md 健康 → 抛 ConfigInvalid 故障', async () => {
    await expectConfigInvalid(
      setupDir('caps-healthy', {
        configYml: CTX_FILES(true),
        files: ['src/module.ts'],
        capabilitiesBody: `${TABLE_HEAD}| module | src/module.ts | module |`,
      })
    );
  });

  it('enabled 但空且无其他 freshness 目标 → 仍是 ConfigInvalid（存在性探测不因 enabled-empty 吞成未采用）', async () => {
    await expectConfigInvalid(setupDir('only-enabled-empty', { configYml: CTX_FILES(true) }));
  });

  it('enabled 但空 + CAPABILITIES.md 幽灵条目 → 仍 fail（Step 1 文件表判定不因 context_files 受影响）', async () => {
    const dir = setupDir('caps-ghost', {
      configYml: CTX_FILES(true),
      files: ['src/old.ts'],
      capabilitiesBody: `${TABLE_HEAD}| old | src/old.ts | 活 |\n| 遗魂 | src/gone/ | 已删 |`,
    });
    const outcome = await evalDocsFreshness(dir);
    expect(verdictOf(outcome)).toBe(false);
    expect(normalizeCheckOutcome(outcome).evidence.join('\n')).toContain('src/gone/');
  });
});
