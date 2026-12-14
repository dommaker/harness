/**
 * constraints report 机器可读基线测试（ADR-0046）
 *
 * 覆盖：
 * - --json 输出带五轴分类、evaluated 分母、integrationHealth、traceBaselines；
 * - --export markdown 含可解析的 JSON 基线块（与 report 数据同源），
 *   且明确列出采集缺口（cacheHitRate / traceWriteLatencyMs 不伪造 0）；
 * - 文本输出带集成健康段与 trace 基线行。
 */

import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

import * as fs from 'fs';
import * as path from 'path';

import { createProjectFixture, writeProjectTraces } from '../../../test-setup/project-fixture';
import { constraintsReport, buildMachineBaseline, renderExportMarkdown } from '../constraints-report';
import { buildConstraintsUsageReport } from '../../../core/constraints/usage-report';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
}));

const TS = 1700000000000;

function fixtureWithUnknownTraces(): string {
  const root = createProjectFixture({ name: 'cr-baseline' });
  writeProjectTraces(root, [
    {
      constraintId: 'no_completion_without_verification', severity: 'error', timestamp: TS,
      result: 'skip', schemaVersion: 2, execution: 'completed', finding: 'unknown',
      reasonCode: 'ChangedFilesNotWired', source: 'cli', runId: 'run-1',
    },
    {
      constraintId: 'docs_freshness', severity: 'warning', timestamp: TS + 1,
      result: 'pass', schemaVersion: 2, execution: 'completed', finding: 'pass', source: 'mcp',
    },
  ]);
  return root;
}

describe('constraints report 机器可读基线（ADR-0046）', () => {
  let io: CapturingIO;
  beforeEach(() => {
    io = captureIO();
  });

  it('--json 输出：五轴分类 + evaluated 分母 + 集成健康 + trace 基线', async () => {
    const root = fixtureWithUnknownTraces();
    await constraintsReport({ projectPath: root, json: true }, io);

    const report = JSON.parse(io.outText());
    const nc = report.stats.find((s: { id: string }) => s.id === 'no_completion_without_verification');
    expect(nc.unknown).toBe(1);
    expect(nc.notApplicable).toBe(0);
    expect(nc.notRun).toBe(0);
    expect(nc.failed).toBe(0);
    // evaluated = pass + fail + unknown：unknown 计入分母（被评估了，只是无法判定）
    expect(nc.evaluated).toBe(1);
    expect(nc.failRate).toBe(0);

    // 集成健康：unknown 约束在列，且不是退役候选
    expect(report.integrationHealth).toEqual([
      expect.objectContaining({ id: 'no_completion_without_verification', unknown: 1 }),
    ]);
    expect(report.candidates.some((c: { id: string }) => c.id === 'no_completion_without_verification')).toBe(false);

    // 基线：v1/v2 分开 + 来源分布 + 真实字节
    expect(report.traceBaselines.bySchemaVersion).toEqual({ v1: 0, v2: 2 });
    expect(report.traceBaselines.bySource).toEqual({ cli: 1, mcp: 1 });
    expect(report.traceBaselines.traceBytes).toBeGreaterThan(0);
  });

  it('buildMachineBaseline：缺口明示——cacheHitRate 与写入延迟不给假 0', () => {
    const root = fixtureWithUnknownTraces();
    const report = buildConstraintsUsageReport(root);
    const baseline = buildMachineBaseline(report) as {
      uncollected: Record<string, string>;
      stats: Array<{ id: string; evaluated: number; not_applicable: number }>;
    };
    expect(baseline.uncollected.cacheHitRate).toBe('not-collected');
    expect(baseline.uncollected.traceWriteLatencyMs).toBe('writer-process-only');
    // 每个统计条目都有机器可读分母与五轴分类
    for (const s of baseline.stats) {
      expect(typeof s.evaluated).toBe('number');
      expect(typeof s.not_applicable).toBe('number');
    }
  });

  it('--export markdown：JSON 基线块可解析且与 report 数据一致', async () => {
    const root = fixtureWithUnknownTraces();
    await constraintsReport({ projectPath: root, export: true }, io);

    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const exportPath = path.join(root, '.harness', 'reports', `constraints-${date}.md`);
    const content = fs.readFileSync(exportPath, 'utf-8');

    // markdown 内嵌 JSON 基线块
    const match = content.match(/```json\n([\s\S]*?)\n```/);
    expect(match).not.toBeNull();
    const baseline = JSON.parse(match![1]) as {
      schemaVersion: string;
      integrationHealth: Array<{ id: string }>;
      traceBaselines: { bySchemaVersion: { v1: number; v2: number } };
    };
    expect(baseline.schemaVersion).toBe('harness-constraints-baseline/v1');
    expect(baseline.integrationHealth.some(h => h.id === 'no_completion_without_verification')).toBe(true);
    expect(baseline.traceBaselines.bySchemaVersion.v2).toBe(2);

    // 与数据层同源自洽
    const report = buildConstraintsUsageReport(root);
    expect(baseline.traceBaselines).toEqual(report.traceBaselines);
  });

  it('renderExportMarkdown：含集成健康与 trace 基线段', () => {
    const root = fixtureWithUnknownTraces();
    const report = buildConstraintsUsageReport(root);
    const md = renderExportMarkdown(report, '0.0.0-test');
    expect(md).toContain('## 集成健康');
    expect(md).toContain('no_completion_without_verification');
    expect(md).toContain('## Trace 基线');
    expect(md).toContain('v2 行: 2');
  });

  it('文本输出：集成健康段与 trace 基线行', async () => {
    const root = fixtureWithUnknownTraces();
    await constraintsReport({ projectPath: root }, io);
    const out = io.outText();
    expect(out).toContain('集成健康');
    expect(out).toContain('no_completion_without_verification');
    expect(out).toContain('trace 基线');
    expect(out).toContain('v1=0');
    expect(out).toContain('v2=2');
  });
});
