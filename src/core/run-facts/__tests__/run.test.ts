import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { createRun } from '../run';
import { createProjectFixture, writeProjectConfig } from '../../../test-setup/project-fixture';

const DISABLE_CONFIG = [
  'preset: standard',
  'constraints:',
  '  capability_sync:',
  '    enabled: false',
  '',
].join('\n');

describe('createRun', () => {
  it('merged config 走生效集链路：config.yml 禁用项进 disabled', () => {
    const root = createProjectFixture({ name: 'rf-disabled', config: DISABLE_CONFIG });
    const run = createRun({ projectPath: root });
    expect(run.merged.disabled).toContain('capability_sync');
    expect(run.merged.constraints['capability_sync']).toBeUndefined();
    expect(run.merged.constraints['no_completion_without_verification']).toBeDefined();
  });

  it('应用层约束并入生效集', () => {
    const root = createProjectFixture({
      name: 'rf-app',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_demo',
          '    rule: 演示',
          '    checker: file-exists',
          '    params:',
          '      path: README.md',
          '    severity: warning',
          '',
        ].join('\n'),
        'README.md': '# demo\n',
      },
    });
    expect(createRun({ projectPath: root }).merged.constraints['app_demo']).toMatchObject({
      id: 'app_demo',
      source: 'app',
    });
  });

  it('每次创建都有独立 runId、证据和观察面', () => {
    const root = createProjectFixture({ name: 'rf-runid' });
    const a = createRun({ projectPath: root });
    const b = createRun({ projectPath: root });
    expect(a.runId).not.toBe(b.runId);
    expect(a.runId).toMatch(/^run-/);
    expect(a.evidence).not.toBe(b.evidence);
    expect(a.runEnv).not.toBe(b.runEnv);
  });

  it('policyHash 稳定且随配置变化', () => {
    const root = createProjectFixture({ name: 'rf-hash' });
    const before = createRun({ projectPath: root }).policyHash;
    expect(createRun({ projectPath: root }).policyHash).toBe(before);
    writeProjectConfig(root, DISABLE_CONFIG);
    expect(createRun({ projectPath: root }).policyHash).not.toBe(before);
  });

  it('commandPolicy 透传 readOnly 和执行替身', async () => {
    const root = createProjectFixture({ name: 'rf-policy' });
    const execute = jest.fn().mockResolvedValue({
      code: 0, signal: null, timedOut: false, stdout: '', stderr: '', truncated: false,
    });
    const run = createRun({ projectPath: root, readOnly: true, execute });
    expect(run.commandPolicy.readOnly).toBe(true);
    expect(typeof run.commandPolicy.skipReason).toBe('function');
    await run.commandPolicy.execute('any-cmd', root, 1000);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(createRun({ projectPath: root }).commandPolicy.readOnly).toBe(false);
  });

  it('policyHash 包含 readOnly 和执行注入面', () => {
    const root = createProjectFixture({ name: 'rf-hash-ro' });
    const ro = createRun({ projectPath: root, readOnly: true }).policyHash;
    const rw = createRun({ projectPath: root, readOnly: false }).policyHash;
    expect(ro).not.toBe(rw);
    expect(createRun({ projectPath: root, execute: jest.fn() }).policyHash).not.toBe(rw);
    expect(createRun({ projectPath: root, readOnly: true }).policyHash).toBe(ro);
  });

  it('真实命令完成后推进快照观察代际；read-only 零执行不推进', async () => {
    const root = createProjectFixture({ name: 'rf-generation' });
    const run = createRun({ projectPath: root });
    const snapshot = run.runEnv.snapshot!();
    expect(snapshot.generation()).toBe(0);
    await run.commandPolicy.execute('node -e "process.exit(0)"', root, 30_000);
    expect(snapshot.generation()).toBe(1);
    await run.commandPolicy.runForExitCode('node -e "process.exit(0)"', root, 30_000);
    expect(snapshot.generation()).toBe(2);
    expect(createRun({ projectPath: root, readOnly: true }).runEnv.snapshot!().generation()).toBe(0);
  });

  it('traceRecorder 注入到 checker', async () => {
    const root = createProjectFixture({ name: 'rf-trace' });
    const records: unknown[] = [];
    const run = createRun({
      projectPath: root,
      traceRecorder: { record: trace => records.push(trace) },
    });
    await run.checker.collectConstraints(
      { operation: 'file_modification', projectPath: root },
      run.merged,
      run.evidence,
      run.runEnv,
    );
    expect(records.length).toBeGreaterThan(0);
  });

  it('source 缺省 library，可覆盖', () => {
    const root = createProjectFixture({ name: 'rf-source' });
    expect(createRun({ projectPath: root }).source).toBe('library');
    expect(createRun({ projectPath: root, source: 'cli' }).source).toBe('cli');
  });

  it('config.yml 损坏在创建时抛错', () => {
    const root = createProjectFixture({ name: 'rf-broken', config: 'governance: [broken' });
    expect(() => createRun({ projectPath: root })).toThrow();
  });

  it('preset 覆盖生效且不写配置', () => {
    const root = createProjectFixture({ name: 'rf-preset' });
    expect(createRun({ projectPath: root, preset: 'strict' }).merged).toBeDefined();
    expect(fs.existsSync(path.join(root, '.harness', 'config.yml'))).toBe(false);
  });
});
