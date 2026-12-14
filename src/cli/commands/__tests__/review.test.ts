/**
 * review 命令测试
 */

import { review, reviewStatus } from '../review';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import { decide, fakeGate, throwingGate } from './gate-decision';
import { execAsync } from '../../../utils/exec';
import { ReviewGate } from '../../../gates/review';

jest.mock('../../../utils/exec', () => ({
  execAsync: jest.fn(),
}));

jest.mock('../../../gates/review', () => ({
  // parsePrView 用真实现（reviewStatus 的解析正本集成路径），只换 ReviewGate 类壳
  ...jest.requireActual('../../../gates/review'),
  ReviewGate: jest.fn().mockImplementation(() => ({
    check: jest.fn(),
  })),
}));

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  cyan: jest.fn((s: string) => s),
}));

const mockExec = execAsync as jest.MockedFunction<typeof execAsync>;
const MockGate = ReviewGate as jest.MockedClass<typeof ReviewGate>;

describe('review command', () => {
  let io: CapturingIO;

  beforeEach(() => {

    io = captureIO();
    jest.clearAllMocks();
  });

  describe('review', () => {
    it('should print success when check passes', async () => {
      mockExec.mockResolvedValue({ stdout: 'main\n', stderr: '' });
      MockGate.mockImplementation(() =>
        fakeGate(decide('review', true, 'ok', { approvals: 2, changesRequested: 0 })) as any
      );

      const result = await review({}, io);

      expect(io.outText()).toContain('代码审查门控检查通过');
      expect(result.kind).toBe('ok');
    });

    it('should print failure and exit 1 when check fails', async () => {
      mockExec.mockResolvedValue({ stdout: 'main\n', stderr: '' });
      MockGate.mockImplementation(() =>
        fakeGate(decide('review', false, 'needs approval', { suggestion: 'Request review from a teammate' })) as any
      );

      const result = await review({}, io);

      expect(io.outText()).toContain('代码审查门控检查失败');
      expect(result).toEqual({
        kind: 'fail',
        reason: 'review gate denied: needs approval',
      });
    });

    it('should handle errors and exit 1', async () => {
      mockExec.mockResolvedValue({ stdout: 'main\n', stderr: '' });
      MockGate.mockImplementation(() => throwingGate(new Error('gate error')) as any);

      const result = await review({}, io);

      expect(io.outText()).toContain('代码审查门控检查出错');
      expect(result).toEqual({
        kind: 'fail',
        reason: 'review gate error: gate error',
      });
    });

    it('should show hint when not in a git repo', async () => {
      mockExec.mockRejectedValue(new Error('not a git repository'));

      const result = await review({}, io);

      expect(io.outText()).toContain('需要在 Git 仓库中运行');
      expect(result).toEqual({
        kind: 'fail',
        reason: 'review gate error: not a git repository',
      });
    });

    it('should parse allowedReviewers from comma-separated string', async () => {
      mockExec.mockResolvedValue({ stdout: 'main\n', stderr: '' });
      MockGate.mockImplementation(() => fakeGate(decide('review', true, 'ok')) as any);

      await review({ allowedReviewers: 'alice, bob, charlie' }, io);

      expect(MockGate).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedReviewers: ['alice', 'bob', 'charlie'],
        }),
      );
    });
  });

  describe('reviewStatus', () => {
    it('should display PR info', async () => {
      mockExec
        .mockResolvedValueOnce({ stdout: 'feature-branch\n', stderr: '' })
        .mockResolvedValueOnce({
          stdout: JSON.stringify({
            number: 42,
            title: 'Add feature',
            state: 'OPEN',
            reviewDecision: 'APPROVED',
            reviews: [{ author: { login: 'alice' }, state: 'APPROVED' }],
          }),
          stderr: '',
        });

      await reviewStatus({}, io);

      expect(io.outText()).toContain('PR #42');
      expect(io.outText()).toContain('APPROVED');
    });

    it('should handle no PR found（gh 说没有 PR = 合法状态，提示并 ok）', async () => {
      mockExec
        .mockResolvedValueOnce({ stdout: 'feature-branch\n', stderr: '' })
        .mockRejectedValueOnce(new Error('Command failed: gh pr view\nno pull requests found for branch'));

      const result = await reviewStatus({}, io);

      expect(io.outText()).toContain('未找到关联的 PR');
      expect(result.kind).toBe('ok');
    });

    it('gh 调用失败（未安装/超时/认证） → fail，不报成「未找到 PR」', async () => {
      mockExec
        .mockResolvedValueOnce({ stdout: 'feature-branch\n', stderr: '' })
        .mockRejectedValueOnce(new Error('Command failed: gh pr view\ngh: command not found'));

      const result = await reviewStatus({}, io);

      expect(io.outText()).not.toContain('未找到关联的 PR');
      expect(io.outText()).toContain('获取审查状态失败');
      expect(result.kind).toBe('fail');
    });

    it('should handle git errors（非 git 仓 = 合法 skip）', async () => {
      mockExec.mockRejectedValue(new Error('not a git repository'));

      const result = await reviewStatus({}, io);

      expect(io.outText()).toContain('不是 Git 仓库');
      expect(result.kind).toBe('skip');
    });
  });
});
