/**
 * VerificationEvidence 契约测试（2026-12-14 P0 修复）
 *
 * 钉死三件事：
 * - runAndRecord 是唯一能生成成功记录的写方：退出码来自执行器自己的观察
 *   （真跑子进程），判过写 test-*.json，判负只写 failed/ 诊断、零成功记录
 * - reader 只读校验是全有或全无的：字段缺失、status != 'passed'、exitCode
 *   非零、subject 形状非法、executionPath 非法、时序倒挂——一律不过
 * - sanitizeCommand 最小脱敏：敏感旗标/环境变量的值打码，digest 按脱敏口径算
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  buildRecord,
  digestCommand,
  sanitizeCommand,
  VERIFICATION_EVIDENCE_SCHEMA_VERSION,
  type VerificationEvidence,
} from '../evidence';
import { runAndRecord } from '../record';
import { readVerificationEvidence, validateVerificationEvidence } from '../reader';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-verification-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const T0 = new Date('2026-12-14T00:00:00.000Z');
const T1 = new Date('2026-12-14T00:00:01.000Z');

/** 造一条全合法的 passed 记录（写方 buildRecord 的同形状） */
function makePassedRecord(command = 'npm test'): VerificationEvidence {
  const sanitized = sanitizeCommand(command);
  return buildRecord({
    subject: {
      kind: 'local-execution',
      invocationId: `test-command:${digestCommand(sanitized)}`,
    },
    resolvedCommand: command,
    outcome: { status: 'passed', exitCode: 0 },
    executionPath: 'passes-gate',
    startedOn: T0,
    finishedOn: T1,
  });
}

describe('sanitizeCommand（命令最小化脱敏）', () => {
  it('敏感旗标的值被打码，普通命令原样保留', () => {
    expect(sanitizeCommand('npm test')).toBe('npm test');
    const fakeToken = ['ghp', '_', 'abc123'].join('');
    const fakeApiKey = ['x', 'y', 'z'].join('');
    expect(sanitizeCommand(`run --token=${fakeToken} --api-key:${fakeApiKey}`)).toBe('run --token=*** --api-key:***');
    const fakePassword = ['p', '@', 'ss'].join('');
    expect(sanitizeCommand(`run --password=${fakePassword}`)).toBe('run --password=***');
  });

  it('环境注入键值对的值被打码，键名保留', () => {
    const fakeEnv = ['s', 'h', 'h', 'h'].join('');
    expect(sanitizeCommand(`API_TOKEN=${fakeEnv} run deploy`)).toBe('API_TOKEN=*** run deploy');
    expect(sanitizeCommand('PATH=/bin:/usr/bin run')).toBe('PATH=/bin:/usr/bin run');
  });

  it('digest 按脱敏后口径计算（同一脱敏命令同一 digest）', () => {
    const a = digestCommand(sanitizeCommand('run --token=abc'));
    const b = digestCommand(sanitizeCommand('run --token=xyz'));
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('runAndRecord（唯一成功记录写方）', () => {
  it('真跑命令判过：写结构化 JSON 记录，exitCode 来自执行观察', async () => {
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    const run = await runAndRecord({
      command: 'echo "1 passed"',
      cwd: dir,
      evidenceDir,
    });

    expect(run.passed).toBe(true);
    expect(run.exitCode).toBe(0);
    expect(run.recordPath).toBeDefined();
    expect(path.basename(run.recordPath!)).toMatch(/^test-.*\.json$/);

    const read = readVerificationEvidence(run.recordPath!);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.record.outcome.status).toBe('passed');
      expect(read.record.invocation.resolvedCommand).toBe('echo "1 passed"');
      expect(read.record.executionPath).toBe('passes-gate');
      expect(read.record.subject.kind).toBe('local-execution');
    }
  });

  it('受控执行器判过：记录实际执行路径，不另起 shell 命令', async () => {
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    let calls = 0;
    const run = await runAndRecord({
      command: 'pnpm exec vitest run',
      cwd: dir,
      evidenceDir,
      executionPath: 'studio-wu',
      execute: async () => {
        calls++;
        return { stdout: 'sandbox passed', stderr: '' };
      },
    });

    expect(calls).toBe(1);
    expect(run.passed).toBe(true);
    const read = readVerificationEvidence(run.recordPath!);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.record.executionPath).toBe('studio-wu');
      expect(read.record.invocation.resolvedCommand).toBe('pnpm exec vitest run');
    }
  });

  it('同一毫秒连续成功也保留两条独立记录', async () => {
    jest.useFakeTimers().setSystemTime(T1);
    try {
      const evidenceDir = path.join(dir, '.harness', 'evidence');
      const execute = async () => ({ stdout: 'passed', stderr: '' });
      await runAndRecord({ command: 'check one', cwd: dir, evidenceDir, execute });
      await runAndRecord({ command: 'check two', cwd: dir, evidenceDir, execute });

      expect(fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'))).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('best-effort 落盘失败不篡改执行结论，也不伪报记录路径', async () => {
    const evidenceDir = path.join(dir, 'blocked');
    fs.writeFileSync(evidenceDir, 'not-a-directory');

    const run = await runAndRecord({
      command: 'pnpm exec vitest run',
      cwd: dir,
      evidenceDir,
      executionPath: 'studio-wu',
      evidenceWritePolicy: 'best-effort',
      execute: async () => ({ stdout: 'passed', stderr: '' }),
    });

    expect(run.passed).toBe(true);
    expect(run.recordPath).toBeUndefined();
    expect(run.writeError).toBeDefined();
  });

  it('真跑命令判负：只写失败诊断（failed/ 子目录），零成功记录', async () => {
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    const run = await runAndRecord({
      command: 'echo "1 failed"; exit 1',
      cwd: dir,
      evidenceDir,
    });

    expect(run.passed).toBe(false);
    expect(run.exitCode).toBe(1);
    expect(run.recordPath).toBeUndefined();
    expect(run.diagnosticPath).toBeDefined();
    expect(path.dirname(run.diagnosticPath!)).toBe(path.join(evidenceDir, 'failed'));
    expect(fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'))).toHaveLength(0);

    // 失败诊断里带退出码与输出，供人审排查
    const diagnostic = fs.readFileSync(run.diagnosticPath!, 'utf8');
    expect(diagnostic).toContain('exitCode: 1');
    expect(diagnostic).toContain('1 failed');
  });

  it('执行器无法启动或超时：只落含原因的诊断，不产生成功记录', async () => {
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    const run = await runAndRecord({
      command: 'pnpm exec vitest run',
      cwd: dir,
      evidenceDir,
      executionPath: 'studio-wu',
      execute: async () => { throw new Error('command timed out'); },
    });

    expect(run.passed).toBe(false);
    expect(run.exitCode).toBe(1);
    expect(fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'))).toHaveLength(0);
    expect(fs.readFileSync(run.diagnosticPath!, 'utf8')).toContain('command timed out');
  });

  it('非零退出但输出无失败计数：照样只落诊断，不产生成功记录', async () => {
    const evidenceDir = path.join(dir, '.harness', 'evidence');
    const run = await runAndRecord({
      command: 'echo noise; exit 3',
      cwd: dir,
      evidenceDir,
    });

    expect(run.passed).toBe(false);
    expect(fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'))).toHaveLength(0);
  });
});

describe('reader 只读校验（全有或全无）', () => {
  function expectReject(candidate: unknown, reasonPart: string) {
    const result = validateVerificationEvidence(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reasonPart);
  }

  it('合法 passed 记录通过', () => {
    const result = validateVerificationEvidence(makePassedRecord());
    expect(result.ok).toBe(true);
  });

  it('字段缺失：无 outcome / 无 invocation / 无时间戳 → 不过', () => {
    const full = makePassedRecord() as unknown as Record<string, unknown>;
    expectReject({ ...full, outcome: undefined }, 'outcome');
    expectReject({ ...full, invocation: undefined }, 'invocation');
    expectReject({ ...full, startedOn: undefined }, 'startedOn');
    expectReject({ ...full, executionPath: undefined }, 'executionPath');
  });

  it('非零退出：status=passed 但 exitCode=1 → 不过（不得被描述成通过）', () => {
    const record = makePassedRecord();
    expectReject({ ...record, outcome: { status: 'passed', exitCode: 1 } }, 'exitCode');
    expectReject({ ...record, outcome: { status: 'passed', exitCode: null } }, 'exitCode');
  });

  it('status != passed：failed / not_run / unavailable 一律不过', () => {
    const record = makePassedRecord();
    expectReject({ ...record, outcome: { status: 'failed', exitCode: 1 } }, 'passed');
    expectReject({ ...record, outcome: { status: 'not_run', exitCode: null } }, 'passed');
    expectReject({ ...record, outcome: { status: 'unavailable', exitCode: null } }, 'passed');
  });

  it('status 与退出码矛盾：failed 配 exitCode=0、not_run 配非空退出 → 不过', () => {
    const record = makePassedRecord();
    expectReject({ ...record, outcome: { status: 'failed', exitCode: 0 } }, '矛盾');
    expectReject({ ...record, outcome: { status: 'not_run', exitCode: 1 } }, '矛盾');
  });

  it('subject 冒名：digest 与 resolvedCommand 对不上 → 不过', () => {
    const record = makePassedRecord('npm test');
    const otherDigest = digestCommand(sanitizeCommand('npm run other'));
    expectReject(
      { ...record, invocation: { ...record.invocation, executionDefinitionDigest: otherDigest } },
      '不自洽',
    );
  });

  it('subject 形状非法 → 不过', () => {
    const record = makePassedRecord();
    expectReject({ ...record, subject: 'test-command:abc' }, 'subject');
    expectReject({ ...record, subject: { kind: 'unknown-kind' } }, 'subject');
    expectReject({ ...record, subject: { kind: 'local-execution' } }, 'subject');
  });

  it('expectedSubject 收窄：subject 不匹配 → 不过', () => {
    const file = path.join(dir, 'test-x.json');
    fs.writeFileSync(file, JSON.stringify(makePassedRecord('npm test')));
    const read = readVerificationEvidence(file, {
      expectedSubject: { kind: 'local-execution', invocationId: 'test-command:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' },
    });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toContain('subject 不匹配');
  });

  it('旧 .log 输出 / 非 JSON 内容 → 不过（旧证据源不得无限期充当成功证明）', () => {
    const file = path.join(dir, 'test-legacy.log');
    fs.writeFileSync(file, 'Tests: 1 passed');
    const read = readVerificationEvidence(file);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toContain('JSON');
  });

  it('非法 executionPath / 时序倒挂 / 非法 status → 不过', () => {
    const record = makePassedRecord();
    expectReject({ ...record, executionPath: '/root/secret-project' }, 'executionPath');
    expectReject({ ...record, startedOn: T1.toISOString(), finishedOn: T0.toISOString() }, '倒挂');
    expectReject({ ...record, outcome: { status: 'green', exitCode: 0 } }, '非法');
  });

  it('schemaVersion 不符 → 不过', () => {
    const record = makePassedRecord() as unknown as Record<string, unknown>;
    expectReject({ ...record, schemaVersion: 2 }, 'schemaVersion');
    expect({ ...makePassedRecord() }.schemaVersion).toBe(VERIFICATION_EVIDENCE_SCHEMA_VERSION);
  });
});
