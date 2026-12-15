/**
 * passes-gate 命令测试
 */

import { runPassesGate, checkCoverage } from '../passes-gate';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import * as fs from 'fs/promises';
import { PassesGate } from '../../../core/validators/passes-gate';
import { execAsync } from '../../../utils/exec';

// Mock fs/promises
jest.mock('fs/promises', () => ({
  readFile: jest.fn(),
  access: jest.fn(),
}));

// Mock fs（detectTestCommand 经 utils/package-json 正本读 package.json：
// readFileSync + ENOENT 判缺失；existsSync 仍供 pyproject/go.mod 等标记探测）
jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readFileSync: jest.fn(),
}));

// Mock execAsync
jest.mock('../../../utils/exec', () => ({
  execAsync: jest.fn(),
}));

// Mock PassesGate（detectTestCommand 用真实实现——它就是收口后的正本，fs 已被 mock 喂料）
jest.mock('../../../core/validators/passes-gate', () => ({
  PassesGate: jest.fn(),
  detectTestCommand: jest.requireActual('../../../core/validators/passes-gate').detectTestCommand,
}));

// Mock chalk
jest.mock('chalk', () => ({
  blue: jest.fn((str: string) => str),
  yellow: jest.fn((str: string) => str),
  green: jest.fn((str: string) => str),
  gray: jest.fn((str: string) => str),
  red: jest.fn((str: string) => str),
}));

const mockFs = fs as jest.Mocked<typeof fs>;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mockExistsSync = (require('fs') as { existsSync: jest.Mock }).existsSync;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mockReadFileSync = (require('fs') as { readFileSync: jest.Mock }).readFileSync;
const MockPassesGate = PassesGate as jest.MockedClass<typeof PassesGate>;
const mockExecAsync = execAsync as jest.MockedFunction<typeof execAsync>;

describe('passes-gate command', () => {
  let io: CapturingIO;
  /** 当轮 fixture 的 package.json 内容（detectTestCommand 经 readPackageJson 消费） */
  let pkgContent: string;

  // CI 环境隔离：CI 中「未检测到测试命令」升级为 incomplete——
  // 既有用例断言本地 no-op 语义，须显式清掉 CI 变量
  const originalCI = process.env.CI;

  beforeEach(() => {
    delete process.env.CI;
    io = captureIO();
    jest.clearAllMocks();
    pkgContent = JSON.stringify({ scripts: { test: 'jest' } });
    // 缺省：package.json 在场（多数用例喂 readFile 脚本表），其余探测标记不在场
    mockExistsSync.mockImplementation((p: string) => String(p).endsWith('package.json'));
    // readPackageJson 口径：单次 readFileSync，ENOENT = 缺失（与真实缺文件行为一致）
    mockReadFileSync.mockImplementation((p: string) => {
      if (!mockExistsSync(p)) {
        const err = new Error(`ENOENT: no such file or directory, open '${p}'`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return pkgContent;
    });
  });

  afterAll(() => {
    if (originalCI === undefined) delete process.env.CI;
    else process.env.CI = originalCI;
  });

  describe('runPassesGate', () => {
    it('应该跳过无测试命令的情况', async () => {
      // 任何项目标记都不在场（package.json / pyproject.toml / pytest.ini / go.mod）
      mockExistsSync.mockReturnValue(false);

      const result = await runPassesGate({}, io);
      expect(io.outText()).toContain('未检测到测试命令');
      expect(result.kind).toBe('skip');
    });

    it('CI 中无测试命令：kind=incomplete（必需验证未完成，bin 退出 2；§5.6）', async () => {
      process.env.CI = 'true';
      mockExistsSync.mockReturnValue(false);

      const result = await runPassesGate({}, io);
      expect(io.outText()).toContain('必需验证未完成');
      expect(result.kind).toBe('incomplete');
      expect(result.kind === 'incomplete' && result.reason).toContain('未检测到测试命令');
    });

    it('应该通过测试门控', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true,
        passedTests: 10,
        failedTests: 0,
        totalTests: 10,
        duration: 1000,
        failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      await runPassesGate({}, io);
      expect(io.outText()).toContain('测试门控通过');
    });

    it('应该失败测试门控', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: false,
        passedTests: 8,
        failedTests: 2,
        totalTests: 10,
        duration: 1000,
        failures: [{ name: 'test1', message: 'failed' }],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      // Mock process.exit

      const result = await runPassesGate({}, io);

      expect(result).toEqual({ kind: 'fail', reason: 'passes-gate denied: 2/10 个测试失败' });
    });

    it('失败计数读不到时如实显示「未取到计数」，不编造成 1 个用例失败', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: false,
        passedTests: 0,
        failedTests: null,
        totalTests: 0,
        duration: 1000,
        failures: [],
        message: '测试命令以退出码 137 终止',
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      const result = await runPassesGate({}, io);

      expect(io.outText()).toContain('未取到计数');
      expect(io.outText()).not.toMatch(/失败: 1\//);
      expect(io.outText()).toContain('测试命令以退出码 137 终止');
      expect(result).toEqual({
        kind: 'fail',
        reason: 'passes-gate denied: 未取到失败计数（命令判负且输出无汇总行）｜测试命令以退出码 137 终止',
      });
    });

    it('判过但无汇总行：计数如实显示「未知」，不显示编造的 1/1', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true,
        passedTests: null,
        failedTests: 0,
        totalTests: null,
        duration: 500,
        failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      const result = await runPassesGate({}, io);

      expect(result).toEqual({ kind: 'ok' });
      expect(io.outText()).toContain('通过: 未知/未知');
      expect(io.outText()).not.toContain('1/1');
    });

    it('判负且无汇总行：总数显示「未知」，不显示 0/0', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: false,
        passedTests: null,
        failedTests: null,
        totalTests: null,
        duration: 500,
        failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      const result = await runPassesGate({}, io);

      expect(result.kind).toBe('fail');
      expect(io.outText()).toContain('通过: 未知/未知');
      expect(io.outText()).toContain('未取到计数');
    });

    it('失败计数为 0 但判负（allowPartialPass 之外的形状）仍显示数值而非「未取到」', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: false,
        passedTests: 10,
        failedTests: 0,
        totalTests: 10,
        duration: 1000,
        failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      await runPassesGate({}, io);

      expect(io.outText()).toContain('失败: 0/10');
      expect(io.outText()).not.toContain('未取到计数');
    });

    it('应该处理测试执行错误', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'jest' },
      });

      const mockRunTests = jest.fn().mockRejectedValue(new Error('test failed'));
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      const result = await runPassesGate({}, io);

      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('测试执行异常: test failed') });
    });

    it('应该使用自定义测试命令', async () => {
      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true,
        passedTests: 5,
        failedTests: 0,
        totalTests: 5,
        duration: 500,
        failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({
        runTests: mockRunTests,
      }));

      await runPassesGate({ testCommand: 'pytest' }, io);
      // 精确形状（A1）：装配面只剩四个活字段，只写不读的重试字段已随旗帜一并删除
      expect(MockPassesGate).toHaveBeenCalledWith({
        enabled: true,
        testCommand: 'pytest',
        requireEvidence: false,
        allowPartialPass: false,
      });
    });
  });

  describe('checkCoverage', () => {
    it('覆盖率达标：ok', async () => {
      mockExecAsync.mockResolvedValue({ stdout: '', stderr: '' });
      mockFs.readFile.mockResolvedValue(JSON.stringify({
        total: { lines: { pct: 85 } },
      }));

      const result = await checkCoverage('/project', 80, io);

      expect(result).toEqual({ kind: 'ok' });
      expect(io.outText()).toContain('覆盖率达标');
    });

    it('覆盖率不足：fail（门禁判定结果非零退出）', async () => {
      mockExecAsync.mockResolvedValue({ stdout: '', stderr: '' });
      mockFs.readFile.mockResolvedValue(JSON.stringify({
        total: { lines: { pct: 60 } },
      }));

      const result = await checkCoverage('/project', 80, io);

      expect(result).toEqual({ kind: 'fail', reason: '覆盖率不足: 60% < 80%' });
      expect(io.outText()).toContain('覆盖率不足');
    });

    it('取不到覆盖率：fail（fail-loud——「没查到」不是「查过了」，不放行）', async () => {
      mockExecAsync.mockRejectedValue(new Error('command failed'));

      const result = await checkCoverage('/project', 80, io);

      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('无法获取覆盖率信息') });
      expect(io.outText()).toContain('无法获取覆盖率信息');
    });

    it('应该使用默认阈值 80', async () => {
      mockExecAsync.mockResolvedValue({ stdout: '', stderr: '' });
      mockFs.readFile.mockResolvedValue(JSON.stringify({
        total: { lines: { pct: 80 } },
      }));

      const result = await checkCoverage('/project');

      expect(result).toEqual({ kind: 'ok' });
    });

    it('报告字段缺失（coverage.total 为 undefined）：fail-loud——「没查到」不按 0% 判定（原 || 0 伪装消除，班次3 Phase3）', async () => {
      mockExecAsync.mockResolvedValue({ stdout: '', stderr: '' });
      mockFs.readFile.mockResolvedValue(JSON.stringify({}));

      const result = await checkCoverage('/project', 80);

      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('无法获取覆盖率信息') });
    });
  });

  describe('detectTestCommand', () => {
    it('应该检测 pytest 项目', async () => {
      // package.json 不存在；pyproject.toml 存在（Python 标记任一命中即 pytest）
      mockExistsSync.mockImplementation((p: string) => String(p).endsWith('pyproject.toml'));

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true, passedTests: 5, failedTests: 0, totalTests: 5, duration: 500, failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({ runTests: mockRunTests }));

      await runPassesGate({}, io);
      expect(MockPassesGate).toHaveBeenCalledWith(expect.objectContaining({ testCommand: 'pytest' }));
    });

    it('应该检测 Go 项目', async () => {
      // package.json / pyproject.toml / pytest.ini 均不在场，go.mod 在
      mockExistsSync.mockImplementation((p: string) => String(p).endsWith('go.mod'));

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true, passedTests: 5, failedTests: 0, totalTests: 5, duration: 500, failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({ runTests: mockRunTests }));

      await runPassesGate({}, io);
      expect(MockPassesGate).toHaveBeenCalledWith(expect.objectContaining({ testCommand: 'go test ./...' }));
    });

    it('package.json 在场但 JSON 损坏 → 抛出（fail-fast，不再吞成「无测试命令」）', async () => {
      mockExistsSync.mockImplementation((p: string) => String(p).endsWith('package.json'));
      pkgContent = 'NOT VALID JSON{{{';

      await expect(runPassesGate({}, io)).rejects.toThrow(SyntaxError);
    });

    it('应该检测 test:ci 脚本', async () => {
      pkgContent = JSON.stringify({
        scripts: { 'test:ci': 'jest --ci' },
      });

      const mockRunTests = jest.fn().mockResolvedValue({
        passed: true, passedTests: 5, failedTests: 0, totalTests: 5, duration: 500, failures: [],
      });
      (MockPassesGate as any).mockImplementation(() => ({ runTests: mockRunTests }));

      await runPassesGate({}, io);
      expect(MockPassesGate).toHaveBeenCalledWith(expect.objectContaining({ testCommand: 'npm run test:ci' }));
    });

    it('应该跳过默认 echo 测试脚本', async () => {
      pkgContent = JSON.stringify({
        scripts: { test: 'echo "Error: no test specified"' },
      });
      mockFs.access.mockReset();
      mockFs.access.mockRejectedValue(new Error('no file'));

      await runPassesGate({}, io);
      expect(io.outText()).toContain('未检测到测试命令');
    });
  });
});