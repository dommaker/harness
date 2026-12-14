/**
 * governance_presence 检查器旁测（ADR 2026-08-21 落点模型）
 *
 * 在场守护：PRESERVE 只保「存在」不保「在场」——治理契约段被删除/掏空后
 * sync-docs 重新生成会静默丢失，本 checker 在 harness check 时校验在场性。
 * 测试面 = evaluate(env)（架构评审候选4，自 src/__tests__/ 就近迁入）。
 * 根由 src/test-setup/project-fixture 构造；本套件是 cwd 锚定用例，经
 * parentDir: process.cwd() **显式** opt-out 保持原语义（harness#90 前置约束）。
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import {
  governancePresence,
  hasGovernancePreserveBlock,
  hasClaudeGovernance,
} from '../governance-presence';
import { createProjectFixture, writeProjectConfig } from '../../../../test-setup/project-fixture';
import { normalizeCheckOutcome, type CheckEnv } from '../types';
import { createRunEnv } from '../../run-env';

function makeEnv(projectPath: string): CheckEnv {
  return {
    ...createRunEnv(projectPath),
    context: { operation: 'commit', projectPath },
    stagedDiff: async () => '',
    stagedDiffNames: async () => '',
    srcScan: () => [],
    evidenceAvailable: () => true,
  };
}

const GOVERNANCE_BLOCK = [
  '<!-- PRESERVE:governance -->',
  '## Governance Rules',
  '',
  '<!-- HARNESS_CONSTRAINTS_START -->',
  '- **law_a**: 描述 a',
  '<!-- HARNESS_CONSTRAINTS_END -->',
  '<!-- /PRESERVE:governance -->',
].join('\n');

describe('governance_presence checker', () => {
  let tempDir: string;
  let errorSpy: jest.SpiedFunction<typeof console.error>;

  const writeConfig = () => writeProjectConfig(tempDir, 'preset: standard\n');

  beforeEach(() => {
    tempDir = createProjectFixture({
      name: 'temp-test-gov-presence',
      parentDir: process.cwd(),
    });
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('未采用 harness 治理（无 .harness/config.yml）→ 带原因的 skip（harness#182）', async () => {
    const outcome = normalizeCheckOutcome(await governancePresence.evaluate(makeEnv(tempDir)));
    expect(outcome.skipped).toBe(true);
    expect(outcome.skipReason).toContain('未采用 harness 治理');
  });

  it('config.yml YAML 损坏 → 仍按「已采用」评估（harness#182：不再恰在配置出问题时闭嘴）', async () => {
    fs.mkdirSync(path.join(tempDir, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.harness', 'config.yml'), 'preset: [broken\n  - {unclosed');
    // 两处都没有治理契约 → fail（旧行为：解析抛错被吞 → 误判未采用 → skip）
    const outcome = normalizeCheckOutcome(await governancePresence.evaluate(makeEnv(tempDir)));
    expect(outcome.skipped).toBe(false);
    expect(outcome.satisfied).toBe(false);
    expect(outcome.evidence.join('\n')).toContain('治理契约');
  });

  it('config.yml YAML 损坏 + AGENTS.md 有 PRESERVE:governance → pass（损坏配置不影响在场判定）', async () => {
    fs.mkdirSync(path.join(tempDir, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.harness', 'config.yml'), 'preset: [broken\n  - {unclosed');
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), `# AGENTS.md\n\n${GOVERNANCE_BLOCK}\n`);
    const outcome = normalizeCheckOutcome(await governancePresence.evaluate(makeEnv(tempDir)));
    expect(outcome.skipped).toBe(false);
    expect(outcome.satisfied).toBe(true);
  });

  it('新模型：AGENTS.md 有非空 PRESERVE:governance 段 → pass', async () => {
    writeConfig();
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), `# AGENTS.md\n\n${GOVERNANCE_BLOCK}\n`);
    expect(await governancePresence.evaluate(makeEnv(tempDir))).toEqual({ kind: 'pass', evidence: [] });
  });

  it('旧模型豁免：CLAUDE.md 有 Governance Rules 块（无 AGENTS.md）→ pass', async () => {
    writeConfig();
    fs.writeFileSync(path.join(tempDir, 'CLAUDE.md'), '# CLAUDE.md\n\n## Governance Rules\n\n条款\n');
    expect(await governancePresence.evaluate(makeEnv(tempDir))).toEqual({ kind: 'pass', evidence: [] });
  });

  it('旧模型豁免：CLAUDE.md 标题双空格变体也认（宽松谓词，fail-open）→ pass', async () => {
    writeConfig();
    fs.writeFileSync(path.join(tempDir, 'CLAUDE.md'), '# CLAUDE.md\n\n##  Governance Rules\n\n条款\n');
    expect(await governancePresence.evaluate(makeEnv(tempDir))).toEqual({ kind: 'pass', evidence: [] });
  });

  it('旧模型豁免：CLAUDE.md 有 HARNESS_CONSTRAINTS 标记 → pass', async () => {
    writeConfig();
    fs.writeFileSync(path.join(tempDir, 'CLAUDE.md'), '<!-- HARNESS_CONSTRAINTS_START -->\nx\n');
    expect(await governancePresence.evaluate(makeEnv(tempDir))).toEqual({ kind: 'pass', evidence: [] });
  });

  /** 判定与证据的统一读法（harness#119/ADR-0016：布尔与 CheckDetail 两种形状同一断言） */
  const outcomeOf = async (projectPath: string) =>
    normalizeCheckOutcome(await governancePresence.evaluate(makeEnv(projectPath)));

  it('两处都没有治理契约 → fail，证据点名两处落点与修复入口（不再走 stderr 侧信道）', async () => {
    writeConfig();
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# AGENTS.md\n\n只有机器生成内容\n');
    fs.writeFileSync(path.join(tempDir, 'CLAUDE.md'), '# CLAUDE.md\n\n@AGENTS.md\n');
    const outcome = await outcomeOf(tempDir);
    expect(outcome.satisfied).toBe(false);
    expect(outcome.evidence.join('\n')).toContain('治理契约');
    expect(outcome.evidence.join('\n')).toContain('PRESERVE:governance');
    // ADR-0016：证据只有一个出口。侧信道留着会让 CLI 结构化输出与 trace 两头口径不一致
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('PRESERVE:governance 段为空（被掏空）且 CLAUDE.md 无治理块 → fail', async () => {
    writeConfig();
    fs.writeFileSync(
      path.join(tempDir, 'AGENTS.md'),
      '# AGENTS.md\n\n<!-- PRESERVE:governance -->\n\n<!-- /PRESERVE:governance -->\n'
    );
    expect((await outcomeOf(tempDir)).satisfied).toBe(false);
  });

  it('PRESERVE:governance 标记未闭合视为不在场 → fail', async () => {
    writeConfig();
    fs.writeFileSync(
      path.join(tempDir, 'AGENTS.md'),
      '# AGENTS.md\n\n<!-- PRESERVE:governance -->\n## Governance Rules\n内容\n'
    );
    expect((await outcomeOf(tempDir)).satisfied).toBe(false);
  });
});

describe('hasGovernancePreserveBlock / hasClaudeGovernance 判定函数', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = createProjectFixture({
      name: 'temp-test-gov-helpers',
      parentDir: process.cwd(),
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('文件不存在 → false', () => {
    expect(hasGovernancePreserveBlock(path.join(tempDir, 'AGENTS.md'))).toBe(false);
    expect(hasClaudeGovernance(path.join(tempDir, 'CLAUDE.md'))).toBe(false);
  });

  it('块体仅空白/注释外无内容 → false；有内容 → true', () => {
    const p = path.join(tempDir, 'AGENTS.md');
    fs.writeFileSync(p, '<!-- PRESERVE:governance -->\n   \n<!-- /PRESERVE:governance -->\n');
    expect(hasGovernancePreserveBlock(p)).toBe(false);
    fs.writeFileSync(p, `<!-- PRESERVE:governance -->\n条款一\n<!-- /PRESERVE:governance -->\n`);
    expect(hasGovernancePreserveBlock(p)).toBe(true);
  });

  it('结束标记嵌在行中 = 畸形块 → false（显式收紧，#83：按契约丢失报警）', () => {
    const p = path.join(tempDir, 'AGENTS.md');
    fs.writeFileSync(
      p,
      '<!-- PRESERVE:governance -->\n条款一 <!-- /PRESERVE:governance --> 尾注\n'
    );
    expect(hasGovernancePreserveBlock(p)).toBe(false);
  });
});
