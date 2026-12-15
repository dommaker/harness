/**
 * check 命令 skip 输出形态测试（ADR-0001 P4）
 *
 * skipped 结果单独列示，不进 pass/fail 统计。
 */

import { check } from '../check';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

// Mock fs
jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readFileSync: jest.fn(),
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  readdirSync: jest.fn(),
}));

// Mock execAsync（getChangedFiles 失败 → 空变更列表）
jest.mock('../../../utils/exec', () => ({
  execAsync: jest.fn(),
}));

jest.mock('child_process', () => ({
  exec: jest.fn(),
  execSync: jest.fn(() => Buffer.from('')),
}));

// Mock checker：命令 per-run 构造 checker（harness#88），构造替身即控 runChecks 返回值
import { constraintResultToFact } from '../../../core/run-facts/facts';
import type { ConstraintCheckResult } from '../../../types/constraint';

const mockChecker = { runChecks: jest.fn() };
jest.mock('../../../core/constraints/checker', () => ({
  ConstraintChecker: jest.fn(function () {
    return mockChecker;
  }),
}));

function mockRunResult(result: ConstraintCheckResult): void {
  mockChecker.runChecks.mockResolvedValue({
    result,
    items: [...result.errors, ...result.warnings].map(constraintResultToFact),
  });
}

// 命令 per-run 锚根构造收集器（harness#139）：构造替身即拦截 trace 落盘
jest.mock('../../../monitoring/traces', () => ({
  TraceCollector: jest.fn(function () {
    return { record: jest.fn() };
  }),
}));

// Mock effective-constraints（ADR-0001：check 经 getMergedConstraintsConfig 走生效集链路）
jest.mock('../../../core/effective-constraints', () => ({
  getMergedConstraintsConfig: jest.fn().mockReturnValue({
    ironLaws: {},
    guidelines: {},
    prompts: {},
    custom: [],
    disabled: [],
    unknownIds: [],
  }),
}));

// Mock chalk
jest.mock('chalk', () => ({
  blue: jest.fn((str: string) => str),
  yellow: jest.fn((str: string) => str),
  green: jest.fn((str: string) => str),
  gray: jest.fn((str: string) => str),
  red: jest.fn((str: string) => str),
}));

function fakeConstraint(id: string, severity: 'error' | 'warning') {
  return {
    id,
    rule: 'test',
    message: `msg-${id}`,
    severity,
    trigger: 'code_implementation',
    enforcement: 'test',
  };
}

describe('check 命令 skip 输出', () => {
  let io: CapturingIO;

  beforeEach(() => {

    io = captureIO();
    jest.clearAllMocks();
  });

  it('skipped 单独列示，不计入 error 级通过条数；skipReason 随行列出（harness#182）', async () => {
    mockRunResult({
      passed: true,
      errors: [
        { id: 'law_pass', severity: 'error', satisfied: true, checkedAt: new Date(), constraint: fakeConstraint('law_pass', 'error') },
        { id: 'law_skip', severity: 'error', satisfied: true, skipped: true, skipReason: 'staged diff 不可得（git 取证失败或未接线）', checkedAt: new Date(), constraint: fakeConstraint('law_skip', 'error') },
      ],
      warnings: [],
      warningCount: 0,
    });

    await check({ preset: 'default', staged: false }, io);

    // 通过条数只计实际评估的 1 条
    expect(io.outText()).toContain('error 级约束: 声明范围内所选检查满足 (1 条)');
    // skipped 单独列示，原因随行（降级跳过与约定未采用在结果面可区分）
    expect(io.outText()).toContain('跳过评估: 1 条');
    expect(io.outText()).toContain('- law_skip：staged diff 不可得');
    // skip 不影响整体通过，结论只称声明范围内所选检查满足
    expect(io.outText()).toContain('本次声明范围内所选检查满足');
    expect(io.outText()).not.toContain('约束检查通过');
  });

  it('warning 级通过计数排除 skipped', async () => {
    mockRunResult({
      passed: true,
      errors: [],
      warnings: [
        { id: 'g_pass', severity: 'warning', satisfied: true, checkedAt: new Date(), constraint: fakeConstraint('g_pass', 'warning') },
        { id: 'g_skip', severity: 'warning', satisfied: true, skipped: true, checkedAt: new Date(), constraint: fakeConstraint('g_skip', 'warning') },
      ],
      warningCount: 0,
    });

    await check({ preset: 'default', staged: false }, io);

    expect(io.outText()).toContain('warning 级约束: 1/1 通过');
    expect(io.outText()).toContain('跳过评估: 1 条');
  });

  it('error 级「没查成」（reasonCode 非 ConventionAbsent）→ 不产出「已检查」结论，kind=fail（ADR-0044 假绿防线）', async () => {
    mockRunResult({
      passed: false,
      errors: [
        {
          id: 'law_unknown',
          severity: 'error',
          satisfied: true,
          skipped: true,
          skipReason: '变更清单未接线，无法判定',
          reasonCode: 'ChangedFilesNotWired',
          checkedAt: new Date(),
          constraint: fakeConstraint('law_unknown', 'error'),
        },
      ],
      warnings: [],
      warningCount: 0,
    });

    const result = await check({ preset: 'default', staged: false }, io);

    // 不打「全部通过」也不打「约束检查通过」；未评估单独点名
    expect(io.outText()).not.toContain('✅ error 级约束: 全部通过');
    expect(io.outText()).not.toContain('✅ 约束检查通过');
    expect(io.outText()).toContain('error 级约束未评估: 1 条');
    expect(io.outText()).toContain('- law_unknown：变更清单未接线');
    expect(result).toEqual({
      kind: 'fail',
      reason: 'required constraints unevaluated: law_unknown',
    });
  });

  it('error 级约定未采用（ConventionAbsent）维持原 ok 语义（不阻断、不算未评估失败）', async () => {
    mockRunResult({
      passed: true,
      errors: [
        {
          id: 'law_na',
          severity: 'error',
          satisfied: true,
          skipped: true,
          skipReason: '项目未采用该约定',
          reasonCode: 'ConventionAbsent',
          checkedAt: new Date(),
          constraint: fakeConstraint('law_na', 'error'),
        },
      ],
      warnings: [],
      warningCount: 0,
    });

    const result = await check({ preset: 'default', staged: false }, io);

    expect(io.outText()).toContain('跳过评估: 1 条');
    expect(io.outText()).toContain('error 级约束: 已评估 0 条');
    expect(io.outText()).toContain('不产出业务完成结论');
    expect(io.outText()).not.toContain('✅ 约束检查通过');
    expect(result).toEqual({ kind: 'ok' });
  });
});
