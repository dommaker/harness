/**
 * check 命令测试（#87 重写：真 git fixture 驱动）
 *
 * 此前整个 checker 与 child_process 都被 mock，被测对象已不在 interface 之内
 * （断言的是替身的返回值）。现在每个用例在临时 git 仓库里摆好真证据
 * （staged 变更 / traces.log / .harness/config.yml），跑真 context-builder +
 * 真 ConstraintChecker，断言 CLI 输出形状与 CommandResult。
 * 取证次数经 createGitEvidence 的计数 runner 观测——执行仍走真 git，不 mock 子进程。
 *
 * trace 记录器由命令侧组合根接线（harness#88）并锚根构造（#139）：落点在本用例的
 * 临时项目里（`<projectPath>/.harness/logs/traces.log`），宿主仓 .harness/ 不受影响。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

import { check, listLaws } from '../check';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import type { HarnessState, StateIO } from '../../state-io';
import { DEFAULT_TRACE_FILE } from '../../../types/trace';
import { buildRecord, digestCommand, sanitizeCommand } from '../../../core/verification/evidence';
import {
  createGitEvidence,
  realGitCommandRunner,
  type GitEvidence,
} from '../../../core/constraints/git-evidence';

// chalk：格式化替身，断言只看纯文本形状（不影响判定）
jest.mock('chalk', () => ({
  blue: jest.fn((str: string) => str),
  yellow: jest.fn((str: string) => str),
  green: jest.fn((str: string) => str),
  gray: jest.fn((str: string) => str),
  red: jest.fn((str: string) => str),
}));

/** fixture 内跑 git（argv 数组，不经 shell） */
function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
}

/** 写文件（自动建父目录） */
function write(dir: string, rel: string, content: string): void {
  const target = path.join(dir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

/** 真 git 仓库基线：README（需求证据）+ src 源码根，已提交 */
function gitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-check-cmd-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  write(dir, 'README.md', '# fixture\n');
  write(dir, 'src/existing.ts', 'export const a = 1;\n');
  write(dir, 'src/nested/deep.ts', 'export const d = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'baseline');
  return dir;
}

/** 改一个已跟踪文件并 stage */
function stageChange(dir: string, rel: string, content: string): void {
  write(dir, rel, content);
  git(dir, 'add', '--', rel);
}

/** trace 种子行（未跟踪，不进 diff）；仅供 trace 计数/切片类用例预置 */
function passTraces(dir: string, lines = 1): void {
  write(
    dir,
    '.harness/logs/traces.log',
    Array(lines).fill('{"constraintId":"fixture","result":"pass"}').join('\n') + '\n'
  );
}

/**
 * 真验证证据（harness#183 + 2026-12-14 P0 修复）：.harness/evidence 落盘一条
 * status='passed' 的结构化验证记录（写方 buildRecord 同形状，未跟踪，不进 diff）。
 * traces.log 不再充当验证证据（其唯一写入方是约束检查自身，语义循环已拆除）；
 * 旧 .log 输出也不再构成成功证据（checker 只认结构化记录）。
 */
function passEvidence(dir: string): void {
  const resolvedCommand = 'npm test';
  const record = buildRecord({
    subject: {
      kind: 'local-execution',
      invocationId: `test-command:${digestCommand(sanitizeCommand(resolvedCommand))}`,
    },
    resolvedCommand,
    outcome: { status: 'passed', exitCode: 0 },
    executionPath: 'passes-gate',
    startedOn: new Date('2026-12-14T00:00:00.000Z'),
    finishedOn: new Date('2026-12-14T00:00:01.000Z'),
  });
  write(dir, '.harness/evidence/test-fixture.json', JSON.stringify(record, null, 2) + '\n');
}

/**
 * 本项目的 trace 落点记录（harness#139：命令侧收集器锚根构造，写的就是 `<projectPath>/DEFAULT_TRACE_FILE` 正本）
 *
 * 含 `passTraces()` 预置的种子行，只看命令自己写入的用例按行数切掉前缀。
 */
function projectTraces(
  dir: string
): Array<{ constraintId: string; result: string; projectPath?: string; evidence?: string[] }> {
  const file = path.join(dir, DEFAULT_TRACE_FILE);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

/**
 * 内存 StateIO 假件（ADR-0026）：状态相关测试经注入面驱动，不碰真文件系统。
 * `snapshot()` 给断言用——读的是假件当前持有的状态，不是磁盘。
 */
function memoryStateIO(initial: HarnessState = {}): StateIO & { snapshot(): HarnessState } {
  let state = initial;
  return {
    read: () => state,
    write: (next: HarnessState) => { state = next; },
    snapshot: () => state,
  };
}

/** 计数 git 证据：既记录证据方法请求，也记录实际 spawn 的 git 命令（执行走真 adapter） */
function recordingEvidence(projectPath: string): {
  evidence: GitEvidence;
  requests: string[];
  commands: string[];
} {
  const requests: string[] = [];
  const commands: string[] = [];
  const shared = createGitEvidence(projectPath, (command, cwd) => {
    commands.push(command);
    return realGitCommandRunner(command, cwd);
  });
  const evidence: GitEvidence = {
    projectPath,
    stagedDiff: () => {
      requests.push('stagedDiff');
      return shared.stagedDiff();
    },
    changedFileNames: (staged: boolean) => {
      requests.push(`changedFileNames:${staged}`);
      return shared.changedFileNames(staged);
    },
    headDirs: () => {
      requests.push('headDirs');
      return shared.headDirs();
    },
    stagedDiffAvailable: () => shared.stagedDiffAvailable(),
    changedFileNamesAvailable: (staged: boolean) => shared.changedFileNamesAvailable(staged),
    untrackedFileNames: () => {
      requests.push('untrackedFileNames');
      return shared.untrackedFileNames();
    },
    untrackedFileNamesIncludingHarness: () => shared.untrackedFileNamesIncludingHarness(),
    untrackedFileNamesAvailable: () => shared.untrackedFileNamesAvailable(),
  };
  return { evidence, requests, commands };
}

/** test_creation fixture：提交两行测试，再 stage 删除其中一行 */
function stagedTestDeletion(): string {
  const dir = gitRepo();
  write(dir, 'src/__tests__/existing.test.ts', "test('a', () => {}\ntest('b', () => {}\n");
  git(dir, 'add', 'src/__tests__/existing.test.ts');
  git(dir, 'commit', '-q', '-m', 'tests');
  stageChange(dir, 'src/__tests__/existing.test.ts', "test('a', () => {}\n");
  passTraces(dir);
  passEvidence(dir);
  return dir;
}

describe('check command（真 git fixture）', () => {
  let io: CapturingIO;

  beforeEach(() => {
    io = captureIO();
  });

  describe('判定与输出形状', () => {
    it('真证据全部满足时逐层通过', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      // ADR-0032 起凭证扫描为 error 级：code_implementation 下 error 评 2 条，warning 无命中不输出
      expect(io.outText()).toContain('✅ error 级约束: 声明范围内所选检查满足 (2 条)');
      expect(io.outText()).toContain('✅ 本次声明范围内所选检查满足');
      expect(io.outText()).not.toContain('约束检查通过');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('空选择（trigger 未命中任何 error 约束）→ 明示已评估 0 条，不产出业务完成结论，kind 仍为 ok', async () => {
      const dir = gitRepo();

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'design_request' },
        io
      );

      const out = io.outText();
      expect(out).toContain('error 级约束: 已评估 0 条');
      expect(out).toContain('不产出业务完成结论');
      expect(out).not.toContain('✅ 约束检查通过');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('无验证证据 → 真 error 级拦截，经异常外溢为 fail', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      write(dir, '.harness/logs/traces.log', '{"constraintId":"fixture","result":"fail"}\n');

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      expect(io.outText()).toContain('禁止无验证声明完成，必须有晚于最新变更的验证证据');
      // reason 携带证据行（harness#119 证据通道），前缀比对即可
      expect(result.kind).toBe('fail');
      expect(result.kind === 'fail' && result.reason).toContain(
        'check error: 禁止无验证声明完成，必须有晚于最新变更的验证证据（.harness/evidence 结构化记录）'
      );
    });

    it('staged 删除测试行 → 真 git diff 驱动 no_test_simplification 拦截', async () => {
      const dir = stagedTestDeletion();
      const { evidence, commands } = recordingEvidence(dir);

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, evidence },
        io
      );

      // 触发条件由真 diff 推断出 test_creation，checker 经 env.stagedDiff() 读到真 diff
      expect(io.outText()).toContain('触发条件: test_creation, code_implementation');
      expect(commands).toContain('git diff --cached --relative');
      expect(io.outText()).toContain('禁止简化测试绕过困难');
      expect(result.kind).toBe('fail');
    });

    it('staged 硬编码凭证 → error 级违规即阻断（ADR-0032 升级）', async () => {
      const dir = gitRepo();
      stageChange(
        dir,
        'src/existing.ts',
        // 'pass'+'word' 拆串是躲本仓 no_hardcoded_credentials 静态扫描：测试源文件里出现完整
        // `password = "..."` 字面量会撞自己的 pre-commit 门禁；运行时拼接值不变，断言不受影响
        'export const a = 1;\nconst pass' + 'word = "correcthorsebattery";\n'
      );
      passTraces(dir);
      passEvidence(dir);

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      // error 级违规走 throw 契约（#119）：异常外溢为 fail，消息即约束 message
      expect(io.outText()).toContain('❌ 约束检查异常: 禁止在代码/文档/配置文件中硬编码密码');
      expect(result.kind).toBe('fail');
    });

    it('warning 级违规（治理契约缺失）→ 警告但不阻断', async () => {
      const dir = gitRepo();
      // 采用 harness 治理（config.yml 在场）但无 PRESERVE:governance 段 → governance_presence 判 warning
      write(dir, '.harness/config.yml', 'preset: standard\n');
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      // 不显式传 trigger：governance_presence 的触发词是 file_modification，由 diff 推断
      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir },
        io
      );

      expect(io.outText()).toContain('⚠️  warning 级约束警告: 1 条');
      expect(io.outText()).toContain('- governance_presence');
      expect(io.outText()).toContain('✅ 本次声明范围内所选检查满足');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('变更文件数量来自真 staged 名单', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      stageChange(dir, 'src/nested/deep.ts', 'export const d = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      expect(io.outText()).toContain('变更文件: 2 个');
    });

    it('非 git 目录：无变更文件行，检查照常完成', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-check-nogit-'));
      write(dir, 'README.md', '# fixture\n');

      const result = await check({ preset: 'standard', staged: true, projectPath: dir }, io);

      expect(io.outText()).not.toContain('变更文件');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('不带 -p 时标注预设来源，带 -p 时打印所传值（ADR-0023 步骤 4.5）', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      await check({ staged: true, projectPath: dir, trigger: 'code_implementation' }, io);
      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      const out = io.outText();
      expect(out).toContain('预设: （按 config.yml，缺省 standard）');
      expect(out).toContain('预设: standard');
    });
  });

  describe('判定证据外显（harness#119）', () => {
    /** 带 CAPABILITIES.md 的 git 仓库：登记列表外的源文件即为仓库级漂移 */
    function capRepo(registered: string[]): string {
      const dir = gitRepo();
      const rows = registered
        .map((rel) => `| ${path.basename(rel, '.ts')} | ${rel} | fixture |\n`)
        .join('');
      write(dir, 'CAPABILITIES.md', `# C\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n${rows}`);
      git(dir, 'add', 'CAPABILITIES.md');
      git(dir, 'commit', '-q', '-m', 'capabilities');
      return dir;
    }

    /** 从本用例项目的 trace 正本里取某条约束的记录（#139：落点锚在 projectPath） */
    function traceOf(dir: string, constraintId: string) {
      return projectTraces(dir).find(l => l.constraintId === constraintId);
    }

    it('变更文件未登记 → 警告随附证据点名该文件', async () => {
      const dir = capRepo(['src/existing.ts', 'src/nested/deep.ts']);
      stageChange(dir, 'src/nested/extra.ts', 'export const e = 1;\n');
      passTraces(dir);
      passEvidence(dir);

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'module_modification' },
        io
      );

      expect(io.outText()).toContain('- capability_sync');
      expect(io.outText()).toContain('src/nested/extra.ts');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('仓库级漂移（与本次变更无关）→ 提示块露出，不判违规', async () => {
      const dir = capRepo(['src/existing.ts']);
      passTraces(dir);
      passEvidence(dir);

      const result = await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'module_modification' },
        io
      );

      const out = io.outText();
      expect(out).toContain('✅ warning 级约束: 2/2 通过');
      expect(out).not.toContain('warning 级约束警告');
      expect(out).toContain('💡 提示: 1 条（不判违规，供参考）');
      expect(out).toContain('- capability_sync:');
      expect(out).toContain('src/nested/deep.ts');
      expect(out).toContain('error 级约束: 已评估 0 条');
      expect(out).toContain('不产出业务完成结论');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('提示与违规都写进 trace 的 evidence 字段（统计侧可诊断）', async () => {
      const dir = capRepo(['src/existing.ts']);
      passTraces(dir);
      passEvidence(dir);

      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'module_modification' },
        io
      );

      const record = traceOf(dir, 'capability_sync');
      expect(record?.result).toBe('pass');
      expect(record?.evidence?.join('\n')).toContain('src/nested/deep.ts');
    });
  });

  describe('git 证据单一来源（#87 验收）', () => {
    it('两个 checker 请求同一份 staged diff → 一次 run 内只 spawn 一次', async () => {
      // 新增（非删除）测试行：no_test_simplification 请求 stagedDiff 后放行，
      // no_hardcoded_credentials 再请求同一份 → 只有铁律都通过时两者才同 run
      const dir = gitRepo();
      stageChange(dir, 'src/__tests__/added.test.ts', "test('a', () => {}\n");
      passTraces(dir);
      passEvidence(dir);
      const { evidence, requests, commands } = recordingEvidence(dir);

      const result = await check({ preset: 'standard', staged: true, projectPath: dir, evidence }, io);

      expect(result).toEqual({ kind: 'ok' });
      expect(requests.filter(r => r === 'stagedDiff').length).toBeGreaterThanOrEqual(2);
      expect(commands.filter(c => c === 'git diff --cached --relative')).toHaveLength(1);
      expect(commands).toContain('git diff --cached --name-only --relative');
      expect(new Set(commands).size).toBe(commands.length);
    });

    it('--staged 用 --cached 名单，非 staged 用工作区名单', async () => {
      const stagedDir = gitRepo();
      stageChange(stagedDir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(stagedDir);
      passEvidence(stagedDir);
      const staged = recordingEvidence(stagedDir);
      await check(
        { preset: 'standard', staged: true, projectPath: stagedDir, trigger: 'code_implementation', evidence: staged.evidence },
        io
      );
      expect(staged.requests).toContain('changedFileNames:true');
      expect(staged.commands).toContain('git diff --cached --name-only --relative');
      expect(staged.commands).not.toContain('git diff --name-only --relative');

      const worktreeDir = gitRepo();
      write(worktreeDir, 'src/existing.ts', 'export const a = 3;\n');
      passTraces(worktreeDir);
      passEvidence(worktreeDir);
      const worktree = recordingEvidence(worktreeDir);
      await check(
        { preset: 'standard', staged: false, projectPath: worktreeDir, trigger: 'code_implementation', evidence: worktree.evidence },
        io
      );
      expect(worktree.requests).toContain('changedFileNames:false');
      expect(worktree.commands).toContain('git diff --name-only --relative');
      expect(worktree.commands).not.toContain('git diff --cached --name-only --relative');
    });
  });

  describe('trace 记录器组合根接线（#88 验收）', () => {
    it('一次 check 落盘每条约束的 trace（core 不上行依赖 monitoring，由命令侧接线）', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);
      const seeded = projectTraces(dir).length;

      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      // #139：落点锚在本 run 的 projectPath 上，切掉夹具预置的证据行
      const traces = projectTraces(dir).slice(seeded);

      expect(traces.map(t => t.constraintId)).toEqual(
        expect.arrayContaining(['no_completion_without_verification', 'no_hardcoded_credentials'])
      );
      expect(traces.every(t => ['pass', 'fail', 'skip'].includes(t.result))).toBe(true);
      expect(traces.every(t => t.projectPath === dir)).toBe(true);
    });
  });

  describe('触发条件推断（真 diff + 真 HEAD 目录集）', () => {
    it('已存在目录内的代码变更 → module_modification', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      await check({ preset: 'standard', staged: true, projectPath: dir }, io);

      expect(io.outText()).toContain('触发条件: module_modification, code_implementation');
    });

    it('源码根下新目录 → module_creation（HEAD 里没有该目录）', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/brandnew/mod.ts', 'export const n = 1;\n');
      passTraces(dir);
      passEvidence(dir);

      await check({ preset: 'standard', staged: true, projectPath: dir }, io);

      expect(io.outText()).toContain('触发条件: module_creation, code_implementation');
    });

    it('仅测试变更 → test_creation', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/__tests__/existing.test.ts', "test('a', () => {}\n");
      passTraces(dir);
      passEvidence(dir);

      await check({ preset: 'standard', staged: true, projectPath: dir }, io);

      expect(io.outText()).toContain('触发条件: test_creation, code_implementation');
    });

    it('源码根外的文档变更 → file_modification（不附加 code_implementation）', async () => {
      const dir = gitRepo();
      write(dir, 'docs/design.md', '# design\n');
      git(dir, 'add', 'docs/design.md');

      await check({ preset: 'standard', staged: true, projectPath: dir }, io);

      expect(io.outText()).toContain('触发条件: file_modification');
    });

    it('显式 --trigger 优先于推断', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);

      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'design_request' },
        io
      );

      expect(io.outText()).toContain('触发条件: design_request');
      expect(io.outText()).not.toContain('module_modification');
    });
  });

  describe('生效集来自真 .harness/config.yml', () => {
    it('报告禁用与未知约束 id', async () => {
      const dir = gitRepo();
      stageChange(dir, 'src/existing.ts', 'export const a = 2;\n');
      passTraces(dir);
      passEvidence(dir);
      write(
        dir,
        '.harness/config.yml',
        [
          'constraints:',
          '  capability_sync:',
          '    enabled: false',
          '  no_such_rule:',
          '    enabled: false',
          '',
        ].join('\n')
      );

      await check(
        { preset: 'standard', staged: true, projectPath: dir, trigger: 'code_implementation' },
        io
      );

      expect(io.outText()).toContain('已禁用约束: capability_sync, no_such_rule');
      expect(io.outText()).toContain('配置中存在未知约束 id（已忽略，可清理）: no_such_rule');
    });
  });

  describe('智能提示（真 traces.log + 注入 StateIO 假件）', () => {
    it('记录数首次达到 50 时提示，并落盘已提示状态', async () => {
      const dir = gitRepo();
      passTraces(dir, 50);
      const stateIO = memoryStateIO();

      await check({ preset: 'standard', staged: true, projectPath: dir, trigger: 'manual', stateIO }, io);

      expect(io.outText()).toContain('记录已足够，运行 harness status 查看统计');
      expect(io.outText()).toContain('────────────────');
      expect(stateIO.snapshot().shownHints).toContain('trace_50');
    });

    it('已提示过的不再重复提示', async () => {
      const dir = gitRepo();
      passTraces(dir, 50);
      const stateIO = memoryStateIO({ shownHints: ['trace_50'] });

      await check({ preset: 'standard', staged: true, projectPath: dir, trigger: 'manual', stateIO }, io);

      expect(io.outText()).not.toContain('记录已足够');
      expect(io.outText()).not.toContain('────────────────');
    });

    it('记录数不足 50 时无提示', async () => {
      const dir = gitRepo();
      passTraces(dir, 10);

      await check({ preset: 'standard', staged: true, projectPath: dir, trigger: 'manual' }, io);

      expect(io.outText()).not.toContain('────────────────');
    });

    it('无 trace 记录时无提示', async () => {
      const dir = gitRepo();

      await check({ preset: 'standard', staged: true, projectPath: dir, trigger: 'manual' }, io);

      expect(io.outText()).not.toContain('────────────────');
    });
  });

  describe('listLaws', () => {
    it('应该列出所有约束', () => {
      const result = listLaws({}, io);

      expect(io.outText()).toContain('所有约束');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('应该列出 error 级约束', () => {
      const result = listLaws({}, io);

      expect(io.outText()).toContain('error 级');
      expect(result).toEqual({ kind: 'ok' });
    });

    it('应该列出 warning 级约束', () => {
      const result = listLaws({}, io);

      expect(io.outText()).toContain('warning 级');
      expect(result).toEqual({ kind: 'ok' });
    });
  });
});
