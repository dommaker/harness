/**
 * report 命令 run 基线面测试（ADR-0046）
 *
 * 覆盖 `harness report --format json` 的 run 段：
 * - runId/source/policyHash/executionSuccessful/evaluationComplete 来自事实报告（真值）；
 * - generationAdvances：本 run 观察代际真实推进次数（无副作用 = 0 是真值）；
 * - cacheHitRate：当前无采集计数器——必须是字符串 'unknown'，不得伪造 0。
 */

import { report } from '../report';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import { createProjectFixture } from '../../../test-setup/project-fixture';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
}));

let io: CapturingIO;
beforeEach(() => {
  io = captureIO();
});

describe('report run 基线（ADR-0046）', () => {
  it('json 输出含 run 段：真值字段 + generationAdvances 数值 + cacheHitRate=unknown', async () => {
    const root = createProjectFixture({ name: 'report-run-baseline' });
    await report({ format: 'json', projectPath: root }, io);

    // 首行是「生成检查报告」日志（chalk mock 后仍是独立行），JSON 从首个 '{' 开始
    const out = io.outText();
    const data = JSON.parse(out.slice(out.indexOf('{'))) as {
      run: {
        runId: string;
        source: string;
        policyHash: string;
        executionSuccessful: boolean;
        evaluationComplete: boolean;
        generationAdvances: number;
        cacheHitRate: string;
      };
    };

    // 事实报告字段：runId 存在且唯一、来源 cli、哈希是 sha256 形状
    expect(data.run.runId).toMatch(/^run-/);
    expect(data.run.source).toBe('cli');
    expect(data.run.policyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof data.run.executionSuccessful).toBe('boolean');
    expect(typeof data.run.evaluationComplete).toBe('boolean');

    // 本 run 无副作用（无项目声明命令执行）：代际推进 0 是真值
    expect(data.run.generationAdvances).toBe(0);

    // 采集缺口明示：缓存命中率当前无计数器——'unknown'，绝不能是 0
    expect(data.run.cacheHitRate).toBe('unknown');
  });

  it('markdown 输出含 run 基线段（缺口同明示）', async () => {
    const root = createProjectFixture({ name: 'report-run-md' });
    await report({ format: 'markdown', projectPath: root }, io);
    const out = io.outText();
    expect(out).toContain('## Run 基线');
    expect(out).toContain('runId');
    expect(out).toContain('观察代际推进');
    expect(out).toContain('unknown（未采集，缺口明示）');
  });
});
