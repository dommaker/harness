/**
 * 约束逻辑视图测试（ADR-0044）
 *
 * readConstraintCatalog / getExecutablePolicy 双视图：
 * - catalog = 登记名册全量（gate/workflow/discipline 分桶保留名册差异）；
 * - executable = 仅 gate 通道可执行策略 + merged 诊断；
 * - policyHash 与 RunFactory 同口径（同配置同哈希）。
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { readConstraintCatalog, getExecutablePolicy } from '../views';
import { createRunFactory } from '../run-factory';
import { createProjectFixture } from '../../../test-setup/project-fixture';

const CREATED: string[] = [];
function track(root: string): string {
  CREATED.push(root);
  return root;
}
afterAll(() => {
  for (const dir of CREATED) fs.rmSync(dir, { recursive: true, force: true });
});

const APP_CONSTRAINTS_YML = [
  'constraints:',
  '  - id: app_gate_rule',
  '    rule: 可执行门禁',
  '    checker: file-exists',
  '    params:',
  '      path: README.md',
  '    severity: error',
  '  - id: app_flow_rule',
  '    rule: 流程承载',
  '    channel: workflow',
  '    severity: warning',
  '  - id: app_discipline_rule',
  '    rule: 纪律登记',
  '    channel: discipline',
  '    severity: warning',
  '',
].join('\n');

function projectWithChannels(name: string): string {
  return track(createProjectFixture({
    name,
    files: {
      [path.join('.harness', 'constraints.yml')]: APP_CONSTRAINTS_YML,
      'README.md': '# demo\n',
    },
  }));
}

describe('readConstraintCatalog（登记名册视图）', () => {
  it('gate/workflow/discipline 全量入册，分桶保留名册差异', () => {
    const root = projectWithChannels('vw-catalog');
    const catalog = readConstraintCatalog(root);

    const ids = catalog.entries.map(e => e.id);
    expect(ids).toContain('app_gate_rule');
    expect(ids).toContain('app_flow_rule');
    expect(ids).toContain('app_discipline_rule');
    // 内置 7 条全为 gate 通道
    expect(catalog.entries.length).toBe(10);
    expect(catalog.channels.gate.map(e => e.id)).toContain('app_gate_rule');
    expect(catalog.channels.workflow.map(e => e.id)).toEqual(['app_flow_rule']);
    expect(catalog.channels.discipline.map(e => e.id)).toEqual(['app_discipline_rule']);
    expect(catalog.channels.gate.length).toBe(8);
  });

  it('executable 位按 channel 推导（gate=true；workflow/discipline=false）', () => {
    const root = projectWithChannels('vw-exec-flag');
    const catalog = readConstraintCatalog(root);
    const byId = Object.fromEntries(catalog.entries.map(e => [e.id, e]));
    expect(byId['app_gate_rule'].executable).toBe(true);
    expect(byId['app_flow_rule'].executable).toBe(false);
    expect(byId['app_discipline_rule'].executable).toBe(false);
    expect(byId['no_completion_without_verification']).toMatchObject({
      channel: 'gate',
      source: 'builtin',
      executable: true,
    });
  });

  it('config.yml 未知 id 残留进 unknownIds 诊断', () => {
    const root = track(createProjectFixture({
      name: 'vw-unknown',
      config: ['constraints:', '  no_such_rule:', '    enabled: false', ''].join('\n'),
    }));
    const catalog = readConstraintCatalog(root);
    expect(catalog.unknownIds).toContain('no_such_rule');
  });

  it('config.yml 禁用项从名册出清（生效集链路同口径）', () => {
    const root = track(createProjectFixture({
      name: 'vw-disabled',
      config: ['constraints:', '  capability_sync:', '    enabled: false', ''].join('\n'),
      files: { 'README.md': '# demo\n' },
    }));
    const catalog = readConstraintCatalog(root);
    expect(catalog.entries.some(e => e.id === 'capability_sync')).toBe(false);
  });
});

describe('getExecutablePolicy（可执行策略视图）', () => {
  it('仅含 gate 通道条目（workflow/discipline 被视图过滤）', () => {
    const root = projectWithChannels('vw-policy');
    const policy = getExecutablePolicy(root);
    const ids = Object.keys(policy.constraints);
    expect(ids).toContain('app_gate_rule');
    expect(ids).not.toContain('app_flow_rule');
    expect(ids).not.toContain('app_discipline_rule');
    expect(ids.length).toBe(8); // 内置 7 gate + app_gate_rule
  });

  it('merged 诊断原样透出（disabled/unknownIds）', () => {
    const root = track(createProjectFixture({
      name: 'vw-policy-diag',
      config: ['constraints:', '  ghost_rule:', '    enabled: false', ''].join('\n'),
    }));
    const policy = getExecutablePolicy(root);
    expect(policy.merged.unknownIds).toContain('ghost_rule');
  });

  it('policyHash 与 RunFactory 同配置同口径（同哈希）', () => {
    const root = projectWithChannels('vw-hash');
    const policy = getExecutablePolicy(root);
    const run = createRunFactory({ projectPath: root }).startRun();
    expect(policy.policyHash).toBe(run.policyHash);
  });

  it('policyHash 随配置变化（不同视图调用可感知政策漂移）', () => {
    const root = projectWithChannels('vw-hash2');
    const before = getExecutablePolicy(root).policyHash;
    fs.writeFileSync(
      path.join(root, '.harness', 'config.yml'),
      'constraints:\n  capability_sync:\n    enabled: false\n'
    );
    const after = getExecutablePolicy(root).policyHash;
    expect(after).not.toBe(before);
  });
});
