/**
 * trace 读取侧 v1 兼容 + v2 分桶统计测试（ADR-0046）
 *
 * 覆盖：
 * - normalizeTraceOutcome：v1 行（result pass/fail/skip ± reasonCode）与 v2 行
 *   （execution/finding）归一到同一五轴口径；历史裸 skip → not_applicable；
 * - traceSchemaVersion：新旧行版本判定；
 * - summarizeTraces：not_applicable/unknown/not_run/failed 分开统计，
 *   evaluated 分母 = pass + fail + unknown（not_run 不进分母）；
 *   v1 纯数据与旧统计口径逐条等价；
 * - 分版本/分源基线（schemaVersionBaseline / sourceBaseline）；
 * - TraceCollector.getWriteStats：写入延迟真实可测（进程内面）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  normalizeTraceOutcome,
  traceSchemaVersion,
  type ExecutionTrace,
} from '../../types/trace';
import { summarizeTraces } from '../trace-analyzer';
import { TraceCollector } from '../traces';

describe('normalizeTraceOutcome — v1 兼容映射', () => {
  const base = { constraintId: 'c', severity: 'error' as const, timestamp: 1 };

  it('v1 pass/fail 原样归 completed', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'pass' })).toEqual({
      execution: 'completed', finding: 'pass', reasonCode: undefined,
    });
    expect(normalizeTraceOutcome({ ...base, result: 'fail' })).toEqual({
      execution: 'completed', finding: 'fail', reasonCode: undefined,
    });
  });

  it('v1 裸 skip（无 reasonCode，历史行）→ not_applicable（约定未采用组）', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'skip' })).toEqual({
      execution: 'completed', finding: 'not_applicable', reasonCode: undefined,
    });
  });

  it('v1 skip + reasonCode 按词表分组：unknown / not_run / failed', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'skip', reasonCode: 'ChangedFilesNotWired' })).toEqual({
      execution: 'completed', finding: 'unknown', reasonCode: 'ChangedFilesNotWired',
    });
    expect(normalizeTraceOutcome({ ...base, result: 'skip', reasonCode: 'ReadOnlyPolicy' })).toEqual({
      execution: 'not_run', reasonCode: 'ReadOnlyPolicy',
    });
    // 旧写入侧把 checker 崩溃记成 skip + 故障 reasonCode → failed（工具故障，不是对象违规）
    expect(normalizeTraceOutcome({ ...base, result: 'skip', reasonCode: 'CheckerException' })).toEqual({
      execution: 'failed', reasonCode: 'CheckerException',
    });
  });

  it('v1 skip + ConventionAbsent → not_applicable', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'skip', reasonCode: 'ConventionAbsent' })).toEqual({
      execution: 'completed', finding: 'not_applicable', reasonCode: 'ConventionAbsent',
    });
  });

  it('v1 skip + 词表外 reasonCode → unknown 兜底（「没查成」不得误归「约定未采用」）', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'skip', reasonCode: 'FutureReasonCode' as never })).toEqual({
      execution: 'completed', finding: 'unknown', reasonCode: 'FutureReasonCode',
    });
  });

  it('v2 行原样采用（信任写入侧不变量）', () => {
    expect(normalizeTraceOutcome({ ...base, result: 'skip', schemaVersion: 2, execution: 'failed', reasonCode: 'CheckerException' })).toEqual({
      execution: 'failed', reasonCode: 'CheckerException',
    });
    expect(normalizeTraceOutcome({ ...base, result: 'pass', schemaVersion: 2, execution: 'completed', finding: 'pass' })).toEqual({
      execution: 'completed', finding: 'pass', reasonCode: undefined,
    });
  });
});

describe('traceSchemaVersion', () => {
  it('v2 行 = 带 schemaVersion:2 或 execution；其余归 v1', () => {
    const base = { constraintId: 'c', severity: 'error' as const, timestamp: 1 };
    expect(traceSchemaVersion({ ...base, result: 'pass' })).toBe('v1');
    expect(traceSchemaVersion({ ...base, result: 'pass', schemaVersion: 2, execution: 'completed', finding: 'pass' })).toBe('v2');
    // 只有 execution 字段（schemaVersion 缺省）也归 v2——按字段而非只按显式版本号
    expect(traceSchemaVersion({ ...base, result: 'skip', execution: 'not_run', reasonCode: 'ReadOnlyPolicy' })).toBe('v2');
  });
});

describe('summarizeTraces — 五轴分桶与基线（ADR-0046）', () => {
  const base = { severity: 'error' as const, timestamp: 1 };

  it('v2 行分开统计：not_applicable/unknown/not_run/failed 各自计数', () => {
    const traces: ExecutionTrace[] = [
      { ...base, constraintId: 'c', result: 'pass', schemaVersion: 2, execution: 'completed', finding: 'pass', source: 'cli' },
      { ...base, constraintId: 'c', result: 'fail', schemaVersion: 2, execution: 'completed', finding: 'fail', source: 'cli' },
      { ...base, constraintId: 'c', result: 'skip', schemaVersion: 2, execution: 'completed', finding: 'not_applicable', reasonCode: 'ConventionAbsent', source: 'mcp' },
      { ...base, constraintId: 'c', result: 'skip', schemaVersion: 2, execution: 'completed', finding: 'unknown', reasonCode: 'ChangedFilesNotWired', source: 'mcp' },
      { ...base, constraintId: 'c', result: 'skip', schemaVersion: 2, execution: 'not_run', reasonCode: 'ReadOnlyPolicy', source: 'cli' },
      { ...base, constraintId: 'c', result: 'skip', schemaVersion: 2, execution: 'failed', reasonCode: 'CheckerException', source: 'http' },
    ];
    const [s] = summarizeTraces(traces);

    expect(s.totalChecks).toBe(6);
    expect(s.passCount).toBe(1);
    expect(s.failCount).toBe(1);
    expect(s.notApplicableCount).toBe(1);
    expect(s.unknownCount).toBe(1);
    expect(s.notRunCount).toBe(1);
    expect(s.failedCount).toBe(1);
    // 兼容字段：skip = 非 pass/fail 总行数
    expect(s.skipCount).toBe(4);
    // evaluated = pass + fail + unknown：not_applicable/not_run/failed 不进分母
    expect(s.evaluatedChecks).toBe(3);
    expect(s.passRate).toBeCloseTo(1 / 3);
    expect(s.failRate).toBeCloseTo(1 / 3);
    // 分版本/分源基线
    expect(s.schemaVersionBaseline).toEqual({ v1: 0, v2: 6 });
    expect(s.sourceBaseline).toEqual({ cli: 3, mcp: 2, http: 1 });
  });

  it('v1 纯数据与旧口径逐条等价：evaluated = total - skip，裸 skip 不进分母', () => {
    const traces: ExecutionTrace[] = [
      { ...base, constraintId: 'c', result: 'pass', timestamp: 1 },
      { ...base, constraintId: 'c', result: 'pass', timestamp: 2 },
      { ...base, constraintId: 'c', result: 'fail', timestamp: 3 },
      { ...base, constraintId: 'c', result: 'skip', timestamp: 4 },
    ];
    const [s] = summarizeTraces(traces);
    expect(s.skipCount).toBe(1);
    expect(s.evaluatedChecks).toBe(3);
    expect(s.passRate).toBeCloseTo(2 / 3);
    expect(s.notApplicableCount).toBe(1);
    expect(s.unknownCount).toBe(0);
    // 无 source 字段的历史行归 unknown 源
    expect(s.sourceBaseline).toEqual({ unknown: 4 });
    expect(s.schemaVersionBaseline).toEqual({ v1: 4, v2: 0 });
  });

  it('混合文件：v1 裸 skip 与 v2 新行同桶统计，版本基线分开', () => {
    const traces: ExecutionTrace[] = [
      { ...base, constraintId: 'c', result: 'skip', timestamp: 1 },
      { ...base, constraintId: 'c', result: 'skip', schemaVersion: 2, execution: 'not_run', reasonCode: 'ReadOnlyPolicy', timestamp: 2 },
    ];
    const [s] = summarizeTraces(traces);
    expect(s.totalChecks).toBe(2);
    expect(s.notApplicableCount).toBe(1);
    expect(s.notRunCount).toBe(1);
    expect(s.evaluatedChecks).toBe(0);
    expect(s.schemaVersionBaseline).toEqual({ v1: 1, v2: 1 });
  });
});

describe('TraceCollector.getWriteStats — 写入延迟可测（ADR-0046）', () => {
  it('逐条累计真实值：writes/totalMs/avgMs/maxMs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-writestats-'));
    try {
      const collector = new TraceCollector({ projectPath: dir });
      // 全新实例：没写过 = 全 0（「真没写」，不是采集不到）
      expect(collector.getWriteStats()).toEqual({ writes: 0, totalMs: 0, avgMs: 0, maxMs: 0 });

      const n = 50;
      for (let i = 0; i < n; i++) {
        collector.record({
          constraintId: 'c', severity: 'error', timestamp: i, result: 'pass',
          schemaVersion: 2, execution: 'completed', finding: 'pass',
        });
      }
      const stats = collector.getWriteStats();
      expect(stats.writes).toBe(n);
      expect(stats.totalMs).toBeGreaterThanOrEqual(0);
      expect(stats.avgMs).toBeCloseTo(stats.totalMs / n);
      expect(stats.maxMs).toBeGreaterThanOrEqual(stats.avgMs);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
