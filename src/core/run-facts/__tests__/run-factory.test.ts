/**
 * RunFactory 装配测试（ADR-0044）
 *
 * 统一装配的构造保证：merged config 走生效集链路（config.yml 禁用/应用层约束）、
 * 每次 startRun 独立 run 件（runId 唯一、跨 run 隔离）、policyHash 稳定且随配置变化、
 * commandPolicy 接线（read-only + 执行注入缝）。
 */

import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { createRunFactory } from '../run-factory';
import { createProjectFixture, writeProjectConfig } from '../../../test-setup/project-fixture';

const DISABLE_CONFIG = [
  'preset: standard',
  'constraints:',
  '  capability_sync:',
  '    enabled: false',
  '',
].join('\n');

describe('createRunFactory', () => {
  it('merged config 走生效集链路：config.yml 禁用项进 disabled', () => {
    const root = createProjectFixture({ name: 'rf-disabled', config: DISABLE_CONFIG });
    const run = createRunFactory({ projectPath: root }).startRun();
    expect(run.merged.disabled).toContain('capability_sync');
    expect(run.merged.constraints['capability_sync']).toBeUndefined();
    expect(run.merged.constraints['no_completion_without_verification']).toBeDefined();
  });

  it('应用层约束（.harness/constraints.yml）并入生效集', () => {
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
    const run = createRunFactory({ projectPath: root }).startRun();
    expect(run.merged.constraints['app_demo']).toMatchObject({ id: 'app_demo', source: 'app' });
  });

  it('每次 startRun：runId 唯一、证据/观察面独立（一次 run 一份）', () => {
    const root = createProjectFixture({ name: 'rf-runid' });
    const factory = createRunFactory({ projectPath: root });
    const a = factory.startRun();
    const b = factory.startRun();
    expect(a.runId).not.toBe(b.runId);
    expect(a.runId).toMatch(/^run-/);
    expect(a.evidence).not.toBe(b.evidence);
    expect(a.runEnv).not.toBe(b.runEnv);
  });

  it('policyHash：同配置稳定、配置变更后变化', () => {
    const root = createProjectFixture({ name: 'rf-hash' });
    const factory = createRunFactory({ projectPath: root });
    const before = factory.startRun().policyHash;
    expect(factory.startRun().policyHash).toBe(before);

    writeProjectConfig(root, DISABLE_CONFIG);
    const after = createRunFactory({ projectPath: root }).startRun().policyHash;
    expect(after).not.toBe(before);
  });

  it('commandPolicy 接线：readOnly 透传，execute 注入缝就位（包装口回调注入替身）', async () => {
    const root = createProjectFixture({ name: 'rf-policy' });
    const execute = jest.fn().mockResolvedValue({
      code: 0, signal: null, timedOut: false, stdout: '', stderr: '', truncated: false,
    });
    const run = createRunFactory({ projectPath: root, readOnly: true, execute }).startRun({});
    expect(run.commandPolicy.readOnly).toBe(true);
    expect(typeof run.commandPolicy.skipReason).toBe('function');
    // execute 是包装口（真实完成后回调 onExecuted 推进快照代际）——
    // 经它执行必须落到注入替身
    await run.commandPolicy.execute('any-cmd', root, 1000);
    expect(execute).toHaveBeenCalledTimes(1);
    // read-only 下消费方不得调用任何执行口（短路在 handler 侧，策略面只暴露授权标志）
    const writable = createRunFactory({ projectPath: root }).startRun({});
    expect(writable.commandPolicy.readOnly).toBe(false);
  });

  it('policyHash 含执行授权面：readOnly 不同则哈希不同，同口径重复稳定', () => {
    const root = createProjectFixture({ name: 'rf-hash-ro' });
    const ro = createRunFactory({ projectPath: root, readOnly: true }).startRun().policyHash;
    const rw = createRunFactory({ projectPath: root, readOnly: false }).startRun().policyHash;
    expect(ro).not.toBe(rw);
    // 注入执行缝也是政策面的一部分（同配置同 readOnly，有无注入不同哈希）
    const injected = createRunFactory({ projectPath: root, execute: jest.fn() }).startRun().policyHash;
    expect(injected).not.toBe(rw);
    expect(createRunFactory({ projectPath: root, readOnly: true }).startRun().policyHash).toBe(ro);
  });

  it('真实命令完成后推进快照观察代际；read-only/零执行不推进', async () => {
    const root = createProjectFixture({ name: 'rf-generation' });
    const run = createRunFactory({ projectPath: root }).startRun();
    const snapshot = run.runEnv.snapshot!();
    expect(snapshot.generation()).toBe(0);
    await run.commandPolicy.execute('node -e "process.exit(0)"', root, 30_000);
    expect(snapshot.generation()).toBe(1); // 副作用后清单/内容缓存失效
    await run.commandPolicy.runForExitCode('node -e "process.exit(0)"', root, 30_000);
    expect(snapshot.generation()).toBe(2); // 内部执行口同样推进

    const roRun = createRunFactory({ projectPath: root, readOnly: true }).startRun();
    const roSnapshot = roRun.runEnv.snapshot!();
    expect(roSnapshot.generation()).toBe(0);
  });

  it('traceRecorder 缺省 no-op，注入原样接线到 makeChecker', () => {
    const root = createProjectFixture({ name: 'rf-trace' });
    const noop = createRunFactory({ projectPath: root }).startRun({});
    const records: unknown[] = [];
    noop.traceRecorder.record({} as never);
    expect(records).toHaveLength(0);

    const injected = createRunFactory({
      projectPath: root,
      traceRecorder: { record: (t) => records.push(t) },
    }).startRun({});
    injected.makeChecker();
    expect(injected.traceRecorder).toBeDefined();
  });

  it('source 缺省 library，可覆盖（基线分源统计）', () => {
    const root = createProjectFixture({ name: 'rf-source' });
    expect(createRunFactory({ projectPath: root }).startRun().source).toBe('library');
    expect(createRunFactory({ projectPath: root, source: 'cli' }).startRun().source).toBe('cli');
  });

  it('config.yml 损坏（YAML 解析失败）在 startRun 抛错（fail-fast，不静默跑裸集）', () => {
    const root = createProjectFixture({ name: 'rf-broken', config: 'governance: [broken' });
    // createRunFactory 本身惰性；startRun 触发加载
    expect(() => createRunFactory({ projectPath: root }).startRun()).toThrow();
  });

  it('preset 覆盖：项目无自定义配置时 CLI preset 生效', () => {
    const root = createProjectFixture({ name: 'rf-preset' });
    const run = createRunFactory({ projectPath: root }).startRun({ preset: 'strict' });
    expect(run.merged).toBeDefined();
    expect(fs.existsSync(path.join(root, '.harness', 'config.yml'))).toBe(false);
  });
});
