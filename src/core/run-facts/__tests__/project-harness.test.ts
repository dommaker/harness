/**
 * ProjectHarness 公共 Interface 测试（ADR-0044）
 *
 * 一个 Module、两个窄执行入口：
 * - Interface 形状只有 checkConstraints / validateCheckpoints；
 * - 入口只返回五轴事实报告（核心不返回 allowed / canProceed——政策决定属消费方）；
 * - 不变量：required unknown → evaluationComplete=false；trigger 未命中无 item；
 *   空检查点 = 空报告（合法）；配置损坏 fail-fast。
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { createProjectHarness } from '../project-harness';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import type { RunFactReport } from '../../../types/run-facts';

const CREATED: string[] = [];
function track(root: string): string {
  CREATED.push(root);
  return root;
}
afterAll(() => {
  for (const dir of CREATED) fs.rmSync(dir, { recursive: true, force: true });
});

function evidenceProject(name: string): string {
  const root = createProjectFixture({ name });
  fs.mkdirSync(path.join(root, '.harness', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(root, '.harness', 'evidence', 'test.log'), 'ok');
  return root;
}

describe('createProjectHarness — Interface 形状', () => {
  it('公共 Interface 恰有两个执行入口（ADR-0038 导出纪律：不为假想需求开第三口）', () => {
    const harness = createProjectHarness({ projectPath: '/nonexistent' });
    expect(Object.keys(harness).sort()).toEqual(['checkConstraints', 'validateCheckpoints']);
    expect(typeof harness.checkConstraints).toBe('function');
    expect(typeof harness.validateCheckpoints).toBe('function');
  });

  it('报告面无 allowed / canProceed（政策决定轴不在核心）', async () => {
    const root = track(evidenceProject('ph-no-allowed'));
    const harness = createProjectHarness({ projectPath: root });
    const report: RunFactReport = await harness.checkConstraints({
      context: { operation: 'code_implementation', changedFiles: [] },
    });
    expect(report).not.toHaveProperty('allowed');
    expect(report).not.toHaveProperty('canProceed');
    expect(report.schemaVersion).toBe(2);
    expect(report.source).toBe('library');
  });
});

describe('ProjectHarness.checkConstraints', () => {
  it('证据齐备 + 真无变更：全 pass，evaluationComplete=true', async () => {
    const root = track(evidenceProject('ph-clean'));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.checkConstraints({
      context: { operation: 'code_implementation', changedFiles: [] },
    });
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(true);
    expect(report.items.map(i => i.ruleId).sort()).toEqual([
      'no_completion_without_verification',
      'no_hardcoded_credentials',
    ]);
  });

  it('required unknown（changedFiles 未接线）：evaluationComplete=false', async () => {
    const root = track(evidenceProject('ph-unknown'));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.checkConstraints({
      context: { operation: 'code_implementation' },
    });
    expect(report.evaluationComplete).toBe(false);
    expect(report.items.find(i => i.ruleId === 'no_completion_without_verification')).toMatchObject({
      finding: 'unknown',
      reasonCode: 'ChangedFilesNotWired',
      required: true,
    });
  });

  it('trigger 未命中：空 item 清单（不制造 not_applicable）', async () => {
    const root = track(evidenceProject('ph-trigger'));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.checkConstraints({
      context: { operation: 'design_request', changedFiles: [] },
    });
    expect(report.items).toEqual([]);
    expect(report.evaluationComplete).toBe(true);
  });

  it('block 模式：查实违规照旧抛 ConstraintViolationError', async () => {
    const root = track(createProjectFixture({ name: 'ph-block' }));
    const harness = createProjectHarness({ projectPath: root });
    await expect(
      harness.checkConstraints({
        context: { operation: 'code_implementation', changedFiles: [] },
        mode: 'block',
      })
    ).rejects.toThrow(/no_completion_without_verification|验证证据/);
  });

  it('config.yml 损坏：fail-fast 抛错（不静默跑裸内置集）', async () => {
    const root = track(createProjectFixture({ name: 'ph-broken', config: 'governance: [broken' }));
    const harness = createProjectHarness({ projectPath: root });
    await expect(
      harness.checkConstraints({ context: { operation: 'commit', changedFiles: [] } })
    ).rejects.toThrow();
  });

  it('包根缺省加载 merged config：config.yml 禁用项不进 item', async () => {
    const root = track(createProjectFixture({
      name: 'ph-disabled',
      config: ['constraints:', '  capability_sync:', '    enabled: false', ''].join('\n'),
    }));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.checkConstraints({
      context: { operation: 'module_modification', changedFiles: [] },
    });
    expect(report.items.some(i => i.ruleId === 'capability_sync')).toBe(false);
  });
});

describe('ProjectHarness.validateCheckpoints', () => {
  it('默认 .harness/checkpoints.yml 加载并产出事实报告', async () => {
    const root = track(createProjectFixture({
      name: 'ph-cp',
      files: {
        [path.join('.harness', 'checkpoints.yml')]: [
          'checkpoints:',
          '  - id: cp-1',
          '    checks:',
          '      - id: c-1',
          '        type: file_exists',
          '        config: { path: README.md }',
          '',
        ].join('\n'),
        'README.md': '# demo\n',
      },
    }));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.validateCheckpoints();
    expect(report.items).toEqual([
      { ruleId: 'cp-1/c-1', required: true, execution: 'completed', finding: 'pass', evidence: [] },
    ]);
    expect(report.evaluationComplete).toBe(true);
  });

  it('显式 checkpoints 传入：跳过文件加载', async () => {
    const root = track(createProjectFixture({ name: 'ph-cp-explicit', files: { 'a.txt': 'x' } }));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.validateCheckpoints({
      checkpoints: [
        { id: 'cp-x', checks: [{ id: 'c-x', type: 'file_exists', config: { path: 'a.txt' } }] },
      ],
    });
    expect(report.items[0]).toMatchObject({ ruleId: 'cp-x/c-x', finding: 'pass' });
  });

  it('无检查点文件：空报告（items 为空；无可评估项 ≠ 评估不完整）', async () => {
    const root = track(createProjectFixture({ name: 'ph-cp-empty' }));
    const harness = createProjectHarness({ projectPath: root });
    const report = await harness.validateCheckpoints();
    expect(report.items).toEqual([]);
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(true);
  });

  it('read-only：命令类检查项 not_run，evaluationComplete=false', async () => {
    const root = track(createProjectFixture({ name: 'ph-cp-ro' }));
    const execute = jest.fn();
    const harness = createProjectHarness({ projectPath: root, readOnly: true, execute });
    const report = await harness.validateCheckpoints({
      checkpoints: [
        {
          id: 'cp-ro',
          checks: [{ id: 'c-ro', type: 'command_success', config: { command: 'echo hi' } }],
        },
      ],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(report.items[0]).toMatchObject({ execution: 'not_run', reasonCode: 'ReadOnlyPolicy' });
    expect(report.evaluationComplete).toBe(false);
  });

  it('检查点文件损坏：fail-fast 抛错', async () => {
    const root = track(createProjectFixture({
      name: 'ph-cp-broken',
      files: { [path.join('.harness', 'checkpoints.yml')]: 'checkpoints: [broken' },
    }));
    const harness = createProjectHarness({ projectPath: root });
    await expect(harness.validateCheckpoints()).rejects.toThrow();
  });
});
