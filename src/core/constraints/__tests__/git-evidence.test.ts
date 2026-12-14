/**
 * git 证据适配器测试（架构评审 #87）
 *
 * 覆盖：
 * - 真 git adapter 在三类证据（staged diff / 变更名 / HEAD 目录）上的取证正确性
 * - 命令失败语义：diff → ''、ls-tree → null（全部视为新目录）
 * - memo 落在实例层：同一实例内每条 git 命令至多执行一次
 * - context-builder 与 checker 共用同一实例 → 一次 run 内无重复 git 命令
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync } from 'child_process';

import {
  createGitEvidence,
  parseHeadDirs,
  realGitCommandRunner,
  splitFileNames,
  type GitCommandRunner,
  type GitEvidence,
} from '../git-evidence';
import { buildConstraintContext } from '../context-builder';
import { ConstraintChecker } from '../checker';
import { CONSTRAINTS } from '../definitions';
import type { MergedConstraintsConfig } from '../../../types/project-config';

/** 建一个真 git fixture：committed src/existing.ts + 一个 staged 修改 */
function makeRepo(options: { stagedChange?: boolean } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-evidence-'));
  execSync('git init -q', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.email "test@example.com"', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.name "Test"', { cwd: dir, stdio: 'pipe' });
  fs.mkdirSync(path.join(dir, 'src', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'existing.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'nested', 'deep.ts'), 'export const b = 1;\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  execSync('git add .', { cwd: dir, stdio: 'pipe' });
  execSync('git commit -q -m init', { cwd: dir, stdio: 'pipe' });
  if (options.stagedChange !== false) {
    fs.writeFileSync(path.join(dir, 'src', 'existing.ts'), 'export const a = 2;\n');
    execSync('git add src/existing.ts', { cwd: dir, stdio: 'pipe' });
  }
  return dir;
}

/** 记录每条实际执行的 git 命令，执行本身委托真 adapter */
function countingRunner(): { runner: GitCommandRunner; commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    runner: (command, cwd) => {
      commands.push(command);
      return realGitCommandRunner(command, cwd);
    },
  };
}

/** 包住一份证据实例，记录「哪个 phase 调了哪个证据方法」（取证是否同源的可观测面） */
function recordingEvidence(
  source: GitEvidence,
  phase: () => string,
  calls: string[]
): GitEvidence {
  return {
    projectPath: source.projectPath,
    stagedDiff: () => {
      calls.push(`${phase()}:stagedDiff`);
      return source.stagedDiff();
    },
    changedFileNames: (staged: boolean) => {
      calls.push(`${phase()}:changedFileNames`);
      return source.changedFileNames(staged);
    },
    headDirs: () => {
      calls.push(`${phase()}:headDirs`);
      return source.headDirs();
    },
    stagedDiffAvailable: () => source.stagedDiffAvailable(),
    changedFileNamesAvailable: (staged: boolean) => source.changedFileNamesAvailable(staged),
    untrackedFileNames: () => source.untrackedFileNames(),
    untrackedFileNamesIncludingHarness: () => source.untrackedFileNamesIncludingHarness(),
    untrackedFileNamesAvailable: () => source.untrackedFileNamesAvailable(),
  };
}

describe('git 证据适配器（#87）', () => {
  describe('真 git adapter 取证', () => {
    it('stagedDiff 返回 staged 全量 diff；changedFileNames 按 staged 选择命令', () => {
      const dir = makeRepo();
      const evidence = createGitEvidence(dir);

      expect(evidence.stagedDiff()).toContain('+export const a = 2;');
      expect(evidence.changedFileNames(true)).toBe('src/existing.ts');
      // 无未暂存变更 → unstaged diff 为空
      expect(evidence.changedFileNames(false)).toBe('');

      fs.writeFileSync(path.join(dir, 'src', 'existing.ts'), 'export const a = 3;\n');
      expect(evidence.changedFileNames(false)).toBe(''); // 实例已 memo，取同一快照
      expect(createGitEvidence(dir).changedFileNames(false)).toBe('src/existing.ts');
    });

    it('headDirs 覆盖已提交目录，未提交目录不在集合内', () => {
      const dir = makeRepo();
      const dirs = createGitEvidence(dir).headDirs();

      expect(dirs).not.toBeNull();
      expect(dirs!.has('src')).toBe(true);
      expect(dirs!.has('src/nested')).toBe(true);
      fs.mkdirSync(path.join(dir, 'src', 'brand-new'), { recursive: true });
      expect(createGitEvidence(dir).headDirs()!.has('src/brand-new')).toBe(false);
    });

    it('子目录 cwd 路径锚定：diff / untracked / headDirs 统一相对 projectPath，不与仓根相对路径混用', () => {
      const repo = makeRepo({ stagedChange: false });
      const sub = path.join(repo, 'src');
      fs.writeFileSync(path.join(sub, 'existing.ts'), 'export const a = 2;\n');
      execSync('git add src/existing.ts', { cwd: repo, stdio: 'pipe' });
      fs.writeFileSync(path.join(sub, 'new.ts'), 'export const n = 1;\n');
      // 仓内子目录之外的改动不应串进子目录 projectPath 的证据清单
      fs.writeFileSync(path.join(repo, 'README.md'), '# outside\n');

      const evidence = createGitEvidence(sub);
      expect(splitFileNames(evidence.changedFileNames(true))).toEqual(['existing.ts']);
      expect(splitFileNames(evidence.changedFileNames(false))).toEqual([]);
      expect(splitFileNames(evidence.untrackedFileNames())).toEqual(['new.ts']);
      expect(evidence.headDirs()!.has('nested')).toBe(true);
      expect(evidence.headDirs()!.has('src/nested')).toBe(false);
      expect(evidence.stagedDiff()).toContain('diff --git a/existing.ts b/existing.ts');

      const context = buildConstraintContext({ projectPath: sub, staged: true });
      expect(context.changedFiles).toEqual(['existing.ts', 'new.ts']);
    });

    it('非 git 目录：diff 类证据为空串，headDirs 为 null（不重试、不抛错）', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-evidence-'));
      const { runner, commands } = countingRunner();
      const evidence = createGitEvidence(dir, runner);

      expect(evidence.stagedDiff()).toBe('');
      expect(evidence.changedFileNames(true)).toBe('');
      expect(evidence.headDirs()).toBeNull();
      // 失败结果同样 memo：重复调用不再 spawn
      expect(evidence.headDirs()).toBeNull();
      expect(evidence.changedFileNames(true)).toBe('');
      expect(commands.length).toBe(3);
    });

    it('取证成败透出（harness#182）：失败 → available=false；成功 → true；与同一份 memo 共用不重跑', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-evidence-'));
      const { runner, commands } = countingRunner();
      const evidence = createGitEvidence(dir, runner);

      expect(evidence.stagedDiffAvailable()).toBe(false);
      expect(evidence.changedFileNamesAvailable(true)).toBe(false);
      // availability 与取值共用同一条 memo 记录：available + 取值只 spawn 一次
      expect(evidence.stagedDiff()).toBe('');
      expect(evidence.stagedDiffAvailable()).toBe(false);
      expect(commands.filter(c => c === 'git diff --cached --relative').length).toBe(1);

      const repo = makeRepo();
      const ok = createGitEvidence(repo);
      expect(ok.stagedDiffAvailable()).toBe(true);
      expect(ok.changedFileNamesAvailable(true)).toBe(true);
    });
  });

  describe('未跟踪文件清单（2026-12-12 评估 §4.1/§5.4 Phase 1）', () => {
    /** tracked 修改 + untracked 新增 + ignored + .harness 内部产物的混合仓库 */
    function makeDirtyRepo(): string {
      const dir = makeRepo();
      fs.writeFileSync(path.join(dir, 'src', 'existing.ts'), 'export const a = 3;\n'); // 未暂存修改
      fs.writeFileSync(path.join(dir, 'new-file.ts'), 'export const fresh = 1;\n'); // untracked
      fs.mkdirSync(path.join(dir, '.harness', 'evidence'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.harness', 'evidence', 'test-run.log'), 'output\n'); // 内部产物
      fs.writeFileSync(path.join(dir, '.harness', 'state.json'), '{}\n'); // 内部产物
      fs.writeFileSync(path.join(dir, 'debug.log'), 'noise\n'); // ignored（.gitignore）
      fs.writeFileSync(path.join(dir, '.gitignore'), 'debug.log\n');
      execSync('git add .gitignore', { cwd: dir, stdio: 'pipe' });
      return dir;
    }

    it('tracked 修改 + untracked 新增：只列出 untracked 新文件', () => {
      const dir = makeDirtyRepo();
      const evidence = createGitEvidence(dir);

      expect(splitFileNames(evidence.untrackedFileNames())).toEqual(['new-file.ts']);
      // diff 类命令照旧看不到 untracked（这正是补清单的动机）
      expect(evidence.changedFileNames(false)).toBe('src/existing.ts');
      expect(evidence.untrackedFileNamesAvailable()).toBe(true);
    });

    it('ignored 文件不进入清单', () => {
      const dir = makeDirtyRepo();
      const names = createGitEvidence(dir).untrackedFileNames();

      expect(names).not.toContain('debug.log');
      expect(names).not.toContain('.gitignore'); // 已 stage，不是 untracked
    });

    it('.harness/ 内部产物按口径排除；全量变体才包含', () => {
      const dir = makeDirtyRepo();
      const evidence = createGitEvidence(dir);

      expect(evidence.untrackedFileNames()).not.toContain('.harness/');
      const all = splitFileNames(evidence.untrackedFileNamesIncludingHarness());
      expect(all).toContain('.harness/evidence/test-run.log');
      expect(all).toContain('.harness/state.json');
      // 全量变体也不含 ignored
      expect(all).not.toContain('debug.log');
    });

    it('命令失败：空串 + available=false，失败结果同样 memo 不重试', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-evidence-'));
      const { runner, commands } = countingRunner();
      const evidence = createGitEvidence(dir, runner);

      expect(evidence.untrackedFileNames()).toBe('');
      expect(evidence.untrackedFileNamesAvailable()).toBe(false);
      expect(evidence.untrackedFileNames()).toBe('');
      expect(commands.filter(c => c.startsWith('git ls-files')).length).toBe(1);
    });

    it('memo：取值与 available 共用一份结果，至多 spawn 一次', () => {
      const dir = makeDirtyRepo();
      const { runner, commands } = countingRunner();
      const evidence = createGitEvidence(dir, runner);

      const first = evidence.untrackedFileNames();
      expect(evidence.untrackedFileNames()).toBe(first);
      expect(evidence.untrackedFileNamesAvailable()).toBe(true);
      expect(commands.filter(c => c === "git ls-files --others --exclude-standard -- . ':!.harness'")).toHaveLength(1);
    });
  });

  describe('parseHeadDirs', () => {
    it('逐层展开文件路径的父目录', () => {
      const dirs = parseHeadDirs('src/a/b.ts\nREADME.md\n');
      expect([...dirs].sort()).toEqual(['src', 'src/a']);
    });
  });

  describe('memo 落在实例层', () => {
    it('同一实例内同类 git 命令至多执行一次', () => {
      const dir = makeRepo();
      const { runner, commands } = countingRunner();
      const evidence = createGitEvidence(dir, runner);

      const first = evidence.stagedDiff();
      const stagedNames = evidence.changedFileNames(true);
      const unstagedNames = evidence.changedFileNames(false);
      const dirs = evidence.headDirs();

      expect(evidence.stagedDiff()).toBe(first);
      expect(evidence.changedFileNames(true)).toBe(stagedNames);
      expect(evidence.changedFileNames(false)).toBe(unstagedNames);
      expect(evidence.headDirs()).toEqual(dirs);

      expect(commands).toEqual([
        'git diff --cached --relative',
        'git diff --cached --name-only --relative',
        'git diff --name-only --relative',
        'git ls-tree -r --name-only HEAD',
      ]);
      expect(new Set(commands).size).toBe(commands.length);
    });

    it('两个实例 = 两次取证（memo 不是隐式全局）', () => {
      const dir = makeRepo();
      const { runner, commands } = countingRunner();

      createGitEvidence(dir, runner).stagedDiff();
      createGitEvidence(dir, runner).stagedDiff();

      expect(commands.filter(c => c === 'git diff --cached --relative')).toHaveLength(2);
    });
  });

  describe('context-builder 与 checker 共用同一证据来源（#87 验收）', () => {
    it('一次 check run 内同类 git 命令至多执行一次', async () => {
      const dir = makeRepo();
      fs.writeFileSync(
        path.join(dir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| existing | src/existing.ts | 条目 |\n'
      );
      const { runner, commands } = countingRunner();
      const shared = createGitEvidence(dir, runner);
      // 记录器：哪个消费者（phase）调了哪个证据方法
      const phase = { current: 'context' };
      const calls: string[] = [];
      const evidence = recordingEvidence(shared, () => phase.current, calls);

      const context = await buildConstraintContext({ projectPath: dir, staged: true, evidence });
      // capability_sync 经 CheckEnv.stagedDiffNames() 取同一份 git 证据
      const merged: MergedConstraintsConfig = {
        constraints: { capability_sync: CONSTRAINTS['capability_sync'] },
        disabled: [],
        unknownIds: [],
      };
      const checker = new ConstraintChecker({ record: () => undefined });
      phase.current = 'checker';
      const runResult = await checker.checkConstraints(context, merged, evidence);

      // capability_sync 确实被评估（非 skip）→ 它经 env.stagedDiffNames() 取过证据
      expect(runResult.warnings.map(r => r.id)).toEqual(['capability_sync']);
      expect(runResult.warnings[0].skipped).toBeUndefined();
      // 两个消费者都从注入的这一份实例取证据（checker 没有另起炉灶）
      expect(calls).toContain('context:changedFileNames');
      expect(calls).toContain('checker:changedFileNames');
      // 两侧各自需要同一份 staged 名单，合计只 spawn 一次
      expect(commands).toEqual([
        'git diff --cached --name-only --relative',
        "git ls-files --others --exclude-standard -- . ':!.harness'",
        'git ls-tree -r --name-only HEAD',
      ]);
    });
  });
});
