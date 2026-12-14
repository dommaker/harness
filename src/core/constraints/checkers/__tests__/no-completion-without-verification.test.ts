/**
 * no_completion_without_verification（harness#183 证据源重构 + 2026-12-14 P0 修复）
 *
 * 旧证据源是语义循环：traces.log 尾部 pass 记录的唯一生产写入方是约束检查自身
 * ——「你验证过了吗」的回答是「你之前被检查过吗」。#183 把证据源换到
 * `.harness/evidence/` 独立链路，但仍只核文件存在性与 mtime——失败测试输出与
 * 成功证据同形（都是 test-*.log），失败日志被当成「已验证通过」（假绿）。
 *
 * P0 修复后本套件钉死新口径：
 *
 * - 成功证据 = 符合 core/verification 契约且 status='passed' 的结构化记录
 *   （顶层 *.json）；旧 .log 输出、失败诊断（failed/ 子目录）一律不算
 * - 新鲜度 = 最新 passed 记录 mtime 严格晚于全部可读变更文件；同刻等值 → 显式
 *   降级 skip（harness#195）；changedFiles undefined → 显式降级 skip
 * - 行为反例（P0）：失败命令留下输出后约束不得通过
 *
 * 端到端口径：一律经 ConstraintChecker.check 编排层进，不直调 evaluate。
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import { ConstraintChecker } from '../../checker';
import { CONSTRAINTS } from '../../definitions';
import { buildConstraintContext } from '../../context-builder';
import { getConstraintCheck } from '..';
import { PassesGate } from '../../../validators/passes-gate';
import { DEFAULT_TRACE_FILE } from '../../../../types/trace';
import { buildRecord, digestCommand, sanitizeCommand } from '../../../verification/evidence';
import type { VerificationEvidence } from '../../../verification/evidence';
import type { ConstraintContext } from '../../../../types/constraint';

const LAW = CONSTRAINTS['no_completion_without_verification'];
/** 缺省 no-op trace 记录器：本套件不验 trace 面 */
const checker = new ConstraintChecker();

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ncwv-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const T_OLD = new Date('2026-09-01T00:00:00Z');
const T_NEW = new Date('2026-09-02T00:00:00Z');

/** 造一个变更文件，mtime 钉到指定时刻（不等真实时钟） */
function writeChangedFile(rel: string, mtime: Date): string {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'export const x = 1;');
  fs.utimesSync(abs, mtime, mtime);
  return rel;
}

/** 造一条 status='passed' 的结构化验证记录（写方 buildRecord 的同形状），mtime 钉到指定时刻 */
function writePassedRecord(name: string, mtime: Date, command = 'npm test'): VerificationEvidence {
  const evidenceDir = path.join(dir, '.harness', 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const record = buildRecord({
    subject: {
      kind: 'local-execution',
      invocationId: `test-command:${digestCommand(sanitizeCommand(command))}`,
    },
    resolvedCommand: command,
    outcome: { status: 'passed', exitCode: 0 },
    executionPath: 'passes-gate',
    startedOn: mtime,
    finishedOn: mtime,
  });
  const abs = path.join(evidenceDir, name);
  fs.writeFileSync(abs, JSON.stringify(record, null, 2) + '\n');
  fs.utimesSync(abs, mtime, mtime);
  return record;
}

/** 造一条结构合法但状态非 passed 的记录（失败/未运行不得被当成通过） */
function writeNonPassingRecord(name: string, mtime: Date, status: 'failed' | 'not_run' | 'unavailable'): void {
  const evidenceDir = path.join(dir, '.harness', 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const record = buildRecord({
    subject: {
      kind: 'local-execution',
      invocationId: `test-command:${digestCommand(sanitizeCommand('npm test'))}`,
    },
    resolvedCommand: 'npm test',
    outcome: {
      status,
      exitCode: status === 'failed' ? 1 : null,
      reason: `${status} 原因`,
    },
    executionPath: 'passes-gate',
    startedOn: mtime,
    finishedOn: mtime,
  });
  const abs = path.join(evidenceDir, name);
  fs.writeFileSync(abs, JSON.stringify(record, null, 2) + '\n');
  fs.utimesSync(abs, mtime, mtime);
}

function contextOf(changedFiles?: string[]): ConstraintContext {
  return { operation: 'code_implementation', projectPath: dir, changedFiles };
}

describe('no_completion_without_verification（harness#183 + 2026-12-14 P0 修复）', () => {
  it('真实跑过验证且证据新鲜（证据晚于最新变更）→ pass', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writePassedRecord('test-2026-09-02.json', T_NEW);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });

  it('P0 反例：失败命令留下输出后约束不得通过（失败诊断不构成成功证据）', async () => {
    // 生产链路的最小真身：声明的验证命令真实跑失败——PassesGate 落的是
    // failed/ 诊断（旧 .log 形状），不是结构化成功记录
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "console.log(\'1 failed\'); process.exit(1)"' } })
    );
    writeChangedFile('src/a.ts', T_OLD);

    const run = await new PassesGate().runTests(dir);
    expect(run.passed).toBe(false);
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    expect(fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'))).toHaveLength(0);
    expect(fs.readdirSync(path.join(evidenceDir, 'failed')).some(f => f.startsWith('failed-'))).toBe(true);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
  });

  it('P0 反例：旧 .log 输出文件不再无限期充当成功证明', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    // #183 口径下这是一条「证据」；P0 修复后 .log 过不了结构校验，必须不认
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
    const abs = path.join(evidenceDir, 'test-2026-09-02.log');
    fs.writeFileSync(abs, 'Tests: 1 passed');
    fs.utimesSync(abs, T_NEW, T_NEW);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
  });

  it('非 passed 状态记录（failed/not_run/unavailable）在场也不放行，且不被描述成通过', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writeNonPassingRecord('test-failed.json', T_NEW, 'failed');

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
    const text = result.evidence?.join('\n') ?? '';
    expect(text).toContain('未通过验证');
  });

  it('手写 JSON 但结构不合法（缺字段/退出码非零）在场也不放行', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
    const abs = path.join(evidenceDir, 'test-fake.json');
    fs.writeFileSync(abs, JSON.stringify({ schemaVersion: 1, subject: 'test-command:x', outcome: { status: 'passed', exitCode: 1 } }));
    fs.utimesSync(abs, T_NEW, T_NEW);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.satisfied).toBe(false);
  });

  it('证据与最新变更同一时刻（等值不可判，harness#195）→ 显式降级 skip，不放行也不违规', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writePassedRecord('test-same-instant.json', T_OLD);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    // 时钟精度内「同刻」物理上无法区分先后：判 pass 是假绿灯，判 fail 又可能误杀
    // 正常时序（改完立刻验证落进同一毫秒）——不可判定态走显式降级，与「变更清单
    // 未接线」「mtime 均不可读」同一出口
    expect(result.skipped).toBe(true);
    expect(result.satisfied).toBe(true); // skip 不产生违规
    expect(result.skipReason).toContain('同刻');
    expect(result.skipReason).toContain('src/a.ts');
  });

  it('严格晚于证据的变更与同刻变更并存 → fail 优先（证据确定过期，不因同刻降级）', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writeChangedFile('src/b.ts', T_NEW);
    writePassedRecord('test-same-instant.json', T_OLD);

    const result = await checker.check(LAW, contextOf(['src/a.ts', 'src/b.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
    expect(result.evidence?.join('\n')).toContain('src/b.ts');
  });

  it('changedFiles 为 undefined（调用方未接线变更清单）→ 显式降级 skip，不放行', async () => {
    writePassedRecord('test-2026-09-02.json', T_NEW);

    const result = await checker.check(LAW, contextOf(undefined));

    // 新鲜度无所依 ≠ 合规：生产侧直调（跳过 context-builder）正是这形态，必须有声
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toContain('变更清单未接线');
  });

  it('空 changedFiles（真无变更）+ 有证据 → pass', async () => {
    writePassedRecord('test-2026-09-02.json', T_NEW);

    const result = await checker.check(LAW, contextOf([]));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });

  it('未跑验证（.harness/evidence 不存在）→ fail，证据行给出修复入口', async () => {
    writeChangedFile('src/a.ts', T_OLD);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
    expect(result.evidence?.join('\n')).toContain('.harness/evidence');
  });

  it('证据目录为空 → fail（等价未跑）', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    fs.mkdirSync(path.join(dir, '.harness', 'evidence'), { recursive: true });

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.satisfied).toBe(false);
  });

  it('证据过期（旧于最新变更）→ fail，点名晚于证据的变更文件', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writeChangedFile('src/b.ts', T_NEW);
    writePassedRecord('test-2026-09-01.json', T_OLD);

    const result = await checker.check(LAW, contextOf(['src/a.ts', 'src/b.ts']));

    expect(result.satisfied).toBe(false);
    const text = result.evidence?.join('\n') ?? '';
    expect(text).toContain('过期');
    expect(text).toContain('src/b.ts');
    expect(text).not.toContain('src/a.ts');
  });

  it('循环拆除：traces.log 里有 pass 记录但无证据目录 → 仍 fail', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    // 旧口径下这是一条「验证证据」；新口径必须不认
    const logsDir = path.dirname(path.join(dir, DEFAULT_TRACE_FILE));
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, DEFAULT_TRACE_FILE),
      JSON.stringify({ constraintId: 'x', severity: 'error', timestamp: Date.now(), result: 'pass' }) + '\n'
    );

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.satisfied).toBe(false);
  });

  it('证据位被占用但不是目录 → 显式降级 skip（带原因），不静默', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.harness', 'evidence'), 'not a directory');

    const result = await checker.check(LAW, contextOf(['src/a.ts']));

    expect(result.skipped).toBe(true);
    expect(result.satisfied).toBe(true); // skip 不产生违规
    expect(result.skipReason).toContain('.harness/evidence');
  });

  it('有证据但全部变更文件 mtime 不可读 → 显式降级 skip（无法判定新鲜度）', async () => {
    writePassedRecord('test-2026-09-02.json', T_NEW);

    const result = await checker.check(LAW, contextOf(['src/gone.ts']));

    expect(result.skipped).toBe(true);
    expect(result.skipReason).toContain('新鲜度');
  });

  it('部分变更文件不可读不降级：按可读文件判定（删除文件是常态）', async () => {
    writeChangedFile('src/a.ts', T_OLD);
    writePassedRecord('test-2026-09-02.json', T_NEW);

    const result = await checker.check(LAW, contextOf(['src/a.ts', 'src/deleted.ts']));

    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });

  it('flag 退役：不声明任何上下文证据标志输入契约（证据判定在 checker 体内）', () => {
    const check = getConstraintCheck('no_completion_without_verification');
    expect(check).toBeDefined();
    // contextFlags 契约面已整体删除；checker 只声明 git 证据需求
    expect(check!.needs?.evidence ?? []).toEqual([]);
  });

  it('端到端：PassesGate 真跑验证命令 → 结构化证据落盘 → checker pass', async () => {
    // 生产链路的最小真身：package.json 声明测试命令，PassesGate 真跑（退出码判定），
    // 结构化记录落 .harness/evidence/test-*.json，checker 读同一约定位放行
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "console.log(\'1 passed\')"' } })
    );
    writeChangedFile('src/a.ts', T_OLD);

    const run = await new PassesGate().runTests(dir);
    expect(run.passed).toBe(true);
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    expect(fs.readdirSync(evidenceDir).some(f => f.startsWith('test-') && f.endsWith('.json'))).toBe(true);

    const result = await checker.check(LAW, contextOf(['src/a.ts']));
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });
});

describe('真实 git 工作区的新鲜度反例与启发式边界（Phase 1）', () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });

  function initGitRepo(files: Record<string, string> = { 'src/a.ts': 'export const a = 1;\n' }): void {
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.com');
    git('config', 'user.name', 'Fixture');
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    git('add', '.');
    git('commit', '-q', '-m', 'baseline');
  }

  function writeAgo(rel: string, content: string, msAgo: number, stage = false): void {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    const when = new Date(Date.now() - msAgo);
    fs.utimesSync(abs, when, when);
    if (stage) git('add', '--', rel);
  }

  async function checkGitContext() {
    const context = buildConstraintContext({ projectPath: dir, staged: true });
    return { context, result: await checker.check(LAW, context) };
  }

  it('新增 untracked 代码文件使旧证据失效（经 GitEvidence → buildConstraintContext 接线）', async () => {
    initGitRepo();
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000);
    writePassedRecord('test-old.json', new Date(Date.now() - 30_000));
    fs.writeFileSync(path.join(dir, 'src', 'untracked.ts'), 'export const n = 1;\n');

    const { context, result } = await checkGitContext();
    expect(context.changedFiles).toContain('src/untracked.ts');
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
    expect(result.evidence?.join('\n')).toContain('src/untracked.ts');
  });

  it('.harness 证据落盘不自我失效：写入 passed 记录后 changedFiles 不含 .harness，约束通过', async () => {
    initGitRepo();
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000, true);
    // 证据时间故意早于落盘当下：若 .harness 未被 GitEvidence 排除，自身 mtime 会把证据判过期
    writePassedRecord('test-self.json', new Date(Date.now() - 5_000));

    const { context, result } = await checkGitContext();
    expect(context.changedFiles).toEqual(['src/a.ts']);
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });

  it('ignored 生成物（dist/、*.log）mtime 更新也不影响判定', async () => {
    initGitRepo({
      'src/a.ts': 'export const a = 1;\n',
      '.gitignore': 'dist/\n*.log\n',
    });
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000, true);
    writePassedRecord('test-ignored.json', new Date(Date.now() - 5_000));
    writeAgo('dist/bundle.js', 'compiled\n', 0);
    writeAgo('debug.log', 'noise\n', 0);

    const { context, result } = await checkGitContext();
    expect(context.changedFiles).toEqual(['src/a.ts']);
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });

  it('真实删除发生在证据前/后的边界：已删除文件无 mtime，两种时序均判过（启发式限度）', async () => {
    initGitRepo({ 'src/a.ts': 'export const a = 1;\n', 'src/gone.ts': 'export const g = 1;\n' });

    // 证据前删除：变更清单含 gone.ts，stat 不可读被跳过，靠可读文件判定
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000, true);
    git('rm', '-q', '--', 'src/gone.ts');
    writePassedRecord('test-after-delete.json', new Date());
    const before = await checkGitContext();
    expect(before.context.changedFiles).toContain('src/gone.ts');
    expect(before.result.satisfied).toBe(true);

    // 证据后删除：当前 mtime 启发式无法区分「验证前已删」与「验证后删了已验证文件」，同样判过。
    // 钉住此边界：no_completion_without_verification 不是代码主体证明，业务完成须由
    // 消费方同次受控执行与最终合并提交回执（mergeCommit）授权。
    initGitRepo({
      'src/a.ts': 'export const a = 1;\n',
      'src/gone2.ts': 'export const g = 1;\n',
    });
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000, true);
    writePassedRecord('test-before-delete.json', new Date(Date.now() - 5_000));
    git('rm', '-q', '--', 'src/gone2.ts');
    const after = await checkGitContext();
    expect(after.context.changedFiles).toContain('src/gone2.ts');
    expect(after.result.satisfied).toBe(true);
  });

  it('同路径验证后再次修改 → 证据过期 fail，点名该文件', async () => {
    initGitRepo();
    writeAgo('src/a.ts', 'export const a = 2;\n', 60_000, true);
    writePassedRecord('test-then-edit.json', new Date(Date.now() - 30_000));
    writeAgo('src/a.ts', 'export const a = 3;\n', 0, true);

    const { result } = await checkGitContext();
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(false);
    expect(result.evidence?.join('\n')).toContain('晚于证据的变更: src/a.ts');
  });

  it('启发式边界：验证执行期间改代码（mtime 早于证据落盘）仍判新鲜，不构成严格主体证明', async () => {
    initGitRepo();
    writeAgo('src/a.ts', 'export const a = 1;\n', 60_000);
    // 验证启动后、结束前修改了代码：证据文件落盘 mtime 晚于代码 mtime
    writeAgo('src/a.ts', 'export const a = 2;\n', 10_000, true);
    writePassedRecord('test-overlapping-edit.json', new Date());

    const { result } = await checkGitContext();
    expect(result.skipped).toBeUndefined();
    expect(result.satisfied).toBe(true);
  });
});
