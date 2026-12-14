/**
 * 检查点验证跑测试（ADR-0044）
 *
 * 复用 CheckpointValidator（判定语义不变）+ 统一装配（commandPolicy 经 RunContext）。
 * 加载口径：默认 .harness/checkpoints.yml、显式列表、显式文件路径；
 * fail-fast：缺失 = 合法空、损坏 = 抛错。
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createRun } from '../run';
import {
  runCheckpointValidation,
  loadCheckpointsFile,
  DEFAULT_CHECKPOINTS_FILE,
} from '../checkpoint-run';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import type { Checkpoint } from '../../../types/checkpoint';

const CREATED: string[] = [];
function track(root: string): string {
  CREATED.push(root);
  return root;
}
afterAll(() => {
  for (const dir of CREATED) fs.rmSync(dir, { recursive: true, force: true });
});

const CP_YML = [
  'checkpoints:',
  '  - id: cp-1',
  '    checks:',
  '      - id: c-1',
  '        type: file_exists',
  '        config: { path: README.md }',
  '',
].join('\n');

describe('loadCheckpointsFile', () => {
  it('文件缺失（ENOENT）= 合法空', async () => {
    const root = track(createProjectFixture({ name: 'cpr-missing' }));
    await expect(loadCheckpointsFile(path.join(root, DEFAULT_CHECKPOINTS_FILE))).resolves.toEqual([]);
  });

  it('YAML 损坏 = 抛错（fail-fast：损坏 ≠ 缺失）', async () => {
    const root = track(createProjectFixture({
      name: 'cpr-broken',
      files: { [DEFAULT_CHECKPOINTS_FILE]: 'checkpoints: [broken' },
    }));
    await expect(loadCheckpointsFile(path.join(root, DEFAULT_CHECKPOINTS_FILE))).rejects.toThrow();
  });

  it('形状不合法（check 缺 type）= 加载期抛错指名字段', async () => {
    const root = track(createProjectFixture({
      name: 'cpr-shape',
      files: { [DEFAULT_CHECKPOINTS_FILE]: 'checkpoints:\n  - id: cp-1\n    checks:\n      - id: c-1\n' },
    }));
    await expect(loadCheckpointsFile(path.join(root, DEFAULT_CHECKPOINTS_FILE))).rejects.toThrow(/type/);
  });

  it('合法文件：解析为 Checkpoint 列表', async () => {
    const root = track(createProjectFixture({
      name: 'cpr-ok',
      files: { [DEFAULT_CHECKPOINTS_FILE]: CP_YML, 'README.md': '# demo\n' },
    }));
    const checkpoints = await loadCheckpointsFile(path.join(root, DEFAULT_CHECKPOINTS_FILE));
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({ id: 'cp-1' });
  });
});

describe('runCheckpointValidation', () => {
  it('默认加载 .harness/checkpoints.yml 并验证通过', async () => {
    const root = track(createProjectFixture({
      name: 'cpr-default',
      files: { [DEFAULT_CHECKPOINTS_FILE]: CP_YML, 'README.md': '# demo\n' },
    }));
    const { checkpoints, results } = await runCheckpointValidation(createRun({ projectPath: root }));
    expect(checkpoints).toHaveLength(1);
    expect(results[0]).toMatchObject({
      checkpointId: 'cp-1',
      passed: true,
      checks: [{ checkId: 'c-1', passed: true }],
    });
  });

  it('显式 checkpoints 传入：跳过文件加载', async () => {
    const root = track(createProjectFixture({ name: 'cpr-explicit' }));
    const explicit: Checkpoint[] = [
      { id: 'cp-x', checks: [{ id: 'c-x', type: 'file_exists', config: { path: 'nope.txt' } }] },
    ];
    const { results } = await runCheckpointValidation(createRun({ projectPath: root }), { checkpoints: explicit });
    expect(results[0].passed).toBe(false);
    expect(results[0].checks[0]).toMatchObject({
      checkId: 'c-x',
      passed: false,
      message: expect.stringContaining('nope.txt'),
    });
  });

  it('read-only：声明命令零执行，检查项明确跳过', async () => {
    const root = track(createProjectFixture({ name: 'cpr-ro' }));
    const execute = jest.fn();
    const run = createRun({ projectPath: root, readOnly: true, execute });
    const { results } = await runCheckpointValidation(run, {
      checkpoints: [
        {
          id: 'cp-ro',
          checks: [{ id: 'c-ro', type: 'command_success', config: { command: 'echo hi' } }],
        },
      ],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(results[0].skipped).toBe(true);
    expect(results[0].checks[0]).toMatchObject({ checkId: 'c-ro', skipped: true });
  });

  it('普通模式：checkpoint 命令族经策略执行缝（注入替身被真实调用，不再各自 spawn）', async () => {
    const root = track(createProjectFixture({ name: 'cpr-exec' }));
    const execute = jest.fn().mockResolvedValue({
      code: 0, signal: null, timedOut: false, stdout: 'hi', stderr: '', truncated: false,
    });
    const run = createRun({ projectPath: root, execute });
    const { results } = await runCheckpointValidation(run, {
      checkpoints: [
        {
          id: 'cp-exec',
          checks: [{ id: 'c-exec', type: 'command_success', config: { command: 'echo hi' } }],
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(results[0].passed).toBe(true);
  });

  it('read-only 跳过原因措辞来自统一策略（commandPolicy.skipReason 唯一措辞来源）', async () => {
    const root = track(createProjectFixture({ name: 'cpr-rowskip' }));
    const run = createRun({ projectPath: root, readOnly: true });
    const { results } = await runCheckpointValidation(run, {
      checkpoints: [
        {
          id: 'cp-skip',
          checks: [{ id: 'c-skip', type: 'command_success', config: { command: 'echo hi' } }],
        },
      ],
    });
    const check = results[0].checks[0];
    expect(check.skipped).toBe(true);
    expect(check.skipReason).toContain('--read-only');
  });

  it('文件路径显式覆盖（options.file）', async () => {
    const root = track(createProjectFixture({
      name: 'cpr-file',
      files: { 'custom/cps.yml': CP_YML, 'README.md': '# demo\n' },
    }));
    const run = createRun({ projectPath: root });
    const { checkpoints } = await runCheckpointValidation(run, { file: path.join(root, 'custom', 'cps.yml') });
    expect(checkpoints).toHaveLength(1);
  });

  it('command_output 非零退出是普通失败，不误标工具故障', async () => {
    const root = track(createProjectFixture({ name: 'cpr-fail' }));
    const execute = jest.fn().mockResolvedValue({
      code: 1, signal: null, timedOut: false, stdout: '', stderr: 'boom', truncated: false,
    });
    const { results } = await runCheckpointValidation(createRun({ projectPath: root, execute }), {
      checkpoints: [
        {
          id: 'cp-fail',
          checks: [{ id: 'c-fail', type: 'command_output', config: { command: 'npm test', expected: 'ok' } }],
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].checks[0].passed).toBe(false);
    expect(results[0].checks[0].toolFailed).toBeFalsy();
    expect(results[0].checks[0].message).toContain('npm test');
  });

  it('命令 spawn 启动失败保留工具故障诊断', async () => {
    const root = track(createProjectFixture({ name: 'cpr-spawnfail' }));
    const execute = jest.fn().mockResolvedValue({
      code: null, signal: null, timedOut: false, stdout: '', stderr: '', truncated: false,
      spawnError: 'shell 不可用',
    });
    const { results } = await runCheckpointValidation(createRun({ projectPath: root, execute }), {
      checkpoints: [
        {
          id: 'cp-spawn',
          checks: [{ id: 'c-spawn', type: 'command_output', config: { command: 'npm test', expected: 'ok' } }],
        },
      ],
    });
    expect(results[0].passed).toBe(false);
    expect(results[0].checks[0]).toMatchObject({
      toolFailed: true,
      reasonCode: 'CommandSpawnFailed',
      error: expect.stringContaining('shell 不可用'),
    });
  });

  it('命令超时保留工具故障原因', async () => {
    const root = track(createProjectFixture({ name: 'cpr-timeout' }));
    const execute = jest.fn().mockResolvedValue({
      code: null, signal: 'SIGKILL', timedOut: true, stdout: '', stderr: '', truncated: false,
    });
    const { results } = await runCheckpointValidation(createRun({ projectPath: root, execute }), {
      checkpoints: [
        {
          id: 'cp-to',
          checks: [{ id: 'c-to', type: 'output_contains', config: { content: 'ok', command: 'npm test' } }],
        },
      ],
    });
    expect(results[0].checks[0]).toMatchObject({
      toolFailed: true,
      reasonCode: 'CommandTimedOut',
    });
  });

  it('checkpoint 内副作用可见：前序命令创建文件后，后续 file_exists/file_contains 读到新内容', async () => {
    const root = track(createProjectFixture({ name: 'cpr-side-effect' }));
    const run = createRun({ projectPath: root });
    const marker = path.join(root, 'gen.txt');
    const { results } = await runCheckpointValidation(run, {
      checkpoints: [
        {
          id: 'cp-chain',
          checks: [
            {
              id: 'c-write',
              type: 'command_success',
              config: { command: `node -e "require('fs').writeFileSync('${marker}','fresh-content')"` },
            },
            { id: 'c-exists', type: 'file_exists', config: { path: 'gen.txt' } },
            { id: 'c-contains', type: 'file_contains', config: { path: 'gen.txt', content: 'fresh-content' } },
          ],
        },
      ],
    });
    expect(results[0].checks.map(c => c.passed)).toEqual([true, true, true]);
  });

  it('真 git 无关：检查点验证在非 git 目录照常工作', async () => {
    // 创建运行只构造懒加载的 GitEvidence，不触发取证。
    // 检查点验证全链不碰 git
    const root = track(createProjectFixture({
      name: 'cpr-nogit',
      files: { [DEFAULT_CHECKPOINTS_FILE]: CP_YML, 'README.md': '# demo\n' },
    }));
    const run = createRun({ projectPath: root });
    const { results } = await runCheckpointValidation(run);
    expect(results[0].passed).toBe(true);
  });

  it('execFileSync 真命令路径（不注入执行缝时走真 spawn）', () => {
    // 夹具健全性：node -e 在临时目录可写（真执行路径在 validate-read-only 套件已钉，
    // 这里只确认 execFileSync 可用，避免上面的 mock 缝测试掩盖环境问题）
    const out = execFileSync('node', ['-e', 'process.stdout.write("ok")'], { encoding: 'utf-8' });
    expect(out).toBe('ok');
  });
});
