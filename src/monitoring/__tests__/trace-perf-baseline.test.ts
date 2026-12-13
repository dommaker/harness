/**
 * 性能基线测试（ADR-0046：§8.13 Go/No-Go 指标的可执行基线）
 *
 * 这些不是毫秒级精准断言（CI 机器噪声大），而是「守住量级」的回归闸：
 * 一旦 trace 写入或统计汇总慢一个数量级，这里先红。
 *
 * 覆盖：
 * - trace 写入延迟基线：N 条追加写入的总耗时/单条均值上限；
 * - trace 统计汇总基线：大文件 summarize 的耗时上限；
 * - trace 体积基线（bytes/day 观测面的口径自证）。
 *
 * 观察代际基线（invalidate/generation 推进口径）住 core/constraints
 * （snapshot-generation-baseline.test.ts）——monitoring 测试不得值 import core（分层闸）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TraceCollector } from '../traces';
import { summarizeTraces } from '../trace-analyzer';

describe('trace 写入延迟基线', () => {
  it('500 条追加写入：均值远低于 1ms 量级（本地 FS 上限 5ms/条）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-perf-write-'));
    try {
      const collector = new TraceCollector({ projectPath: dir });
      const N = 500;
      const started = Date.now();
      for (let i = 0; i < N; i++) {
        collector.record({
          constraintId: 'c', severity: 'error', timestamp: i, result: 'pass',
          schemaVersion: 2, execution: 'completed', finding: 'pass',
        });
      }
      const wallMs = Date.now() - started;
      const stats = collector.getWriteStats();

      expect(stats.writes).toBe(N);
      expect(stats.avgMs).toBeLessThan(5);
      // 墙钟与累计口径同量级（写入占比的合理性自检，不用作精准断言）
      expect(stats.totalMs).toBeLessThanOrEqual(wallMs);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trace 统计汇总基线', () => {
  it('5000 行混合 v1/v2 trace 汇总 < 5s（含归一开销）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-perf-summarize-'));
    try {
      const collector = new TraceCollector({ projectPath: dir });
      const N = 5000;
      for (let i = 0; i < N; i++) {
        const v2 = i % 2 === 0;
        collector.record(v2
          ? {
              constraintId: `c${i % 7}`, severity: 'error', timestamp: i, result: 'pass',
              schemaVersion: 2, execution: 'completed', finding: 'pass', source: 'cli',
            }
          : {
              constraintId: `c${i % 7}`, severity: 'error', timestamp: i,
              result: i % 3 === 0 ? 'fail' : 'pass',
            });
      }

      const { traces } = collector.readReport();
      expect(traces.length).toBe(N);

      const started = Date.now();
      const summaries = summarizeTraces(traces);
      const elapsed = Date.now() - started;

      expect(summaries.length).toBe(7);
      expect(elapsed).toBeLessThan(5000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trace 体积基线（bytes/day 观测面的口径自证）', () => {
  it('单条 v2 trace 体积在百字节量级（bytes/day 估算的锚点）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-perf-size-'));
    try {
      const collector = new TraceCollector({ projectPath: dir });
      collector.record({
        constraintId: 'no_completion_without_verification', severity: 'error', timestamp: 1,
        result: 'skip', schemaVersion: 2, execution: 'completed', finding: 'unknown',
        reasonCode: 'ChangedFilesNotWired', runId: 'run-x', source: 'cli',
        operation: 'code_implementation', changedFilesCount: 3,
      });
      const stats = collector.getStats();
      // 带全字段的单条约 300-500B：1 万次检查/天 ≈ 3-5MB/天量级
      expect(stats.fileSize).toBeGreaterThan(100);
      expect(stats.fileSize).toBeLessThan(2000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
