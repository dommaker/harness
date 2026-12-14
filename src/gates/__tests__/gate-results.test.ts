/** 六个门禁的真实检查入口；契约门禁另见 contract.test.ts。 */

import { exec } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReviewGate } from '../review';
import { SecurityGate } from '../security';
import { PerformanceGate } from '../performance';
import { SpecAcceptanceGate } from '../acceptance';
import { CommandGate } from '../command';

jest.mock('child_process', () => ({ exec: jest.fn(), execFile: jest.fn() }));
const mockExec = exec as unknown as jest.Mock;

function callExec(cmd: string, _opts: unknown, callback: (err: unknown, res: { stdout: string }) => void): void {
  callback(null, { stdout: cmd.includes('@{u}') ? '' : 'abc123 commit msg' });
}

describe('ReviewGate.check', () => {
  beforeEach(() => jest.clearAllMocks());

  it('本地模式 requireApproval=true → 不通过', async () => {
    mockExec.mockImplementation(callExec);
    const result = await new ReviewGate().check({ projectPath: '/test/project' });
    expect(result).toMatchObject({ gate: 'review', passed: false });
  });

  it('本地模式 requireApproval=false → 通过', async () => {
    mockExec.mockImplementation(callExec);
    const result = await new ReviewGate({ requireApproval: false }).check({ projectPath: '/test/project' });
    expect(result.passed).toBe(true);
  });

  it('id 字段齐备', () => expect(new ReviewGate().id).toBe('review'));
});

describe('SecurityGate.scan', () => {
  beforeEach(() => jest.clearAllMocks());

  it('npm audit 零漏洞 → 通过', async () => {
    mockExec.mockImplementation((_cmd, _opts, callback) =>
      callback(null, { stdout: JSON.stringify({ vulnerabilities: {} }) })
    );
    const result = await new SecurityGate().scan({ projectPath: '/test/project' });
    expect(result.passed).toBe(true);
  });

  it('发现 critical 漏洞 → 不通过', async () => {
    mockExec.mockImplementation((_cmd, _opts, callback) => callback(null, {
      stdout: JSON.stringify({ vulnerabilities: { 'bad-lib': { severity: 'critical', via: [{ title: 'RCE' }] } } }),
    }));
    const result = await new SecurityGate().scan({ projectPath: '/test/project' });
    expect(result.passed).toBe(false);
    expect(result.details?.critical).toBe(1);
  });

  it('id 字段齐备', () => expect(new SecurityGate().id).toBe('security'));
});

describe('PerformanceGate', () => {
  it('id 字段齐备', () => expect(new PerformanceGate().id).toBe('performance'));
});

describe('SpecAcceptanceGate.check', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-gate-acc-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('tasks.yml 不存在 → 通过（跳过）', async () => {
    const result = await new SpecAcceptanceGate().check({
      projectPath: dir,
      tasksPath: path.join(dir, 'no-such-tasks.yml'),
    });
    expect(result.passed).toBe(true);
  });

  it('已完成任务验收标准未勾选 → 不通过', async () => {
    const tasksPath = path.join(dir, 'tasks.yml');
    fs.writeFileSync(tasksPath, [
      'tasks:',
      '  - id: TASK-001',
      '    status: done',
      '    acceptance:',
      '      - description: Test',
      '        checked: false',
    ].join('\n'));
    const result = await new SpecAcceptanceGate().check({ projectPath: dir, tasksPath });
    expect(result.passed).toBe(false);
  });

  it('id 字段齐备', () => expect(new SpecAcceptanceGate().id).toBe('acceptance'));
});

describe('CommandGate.check', () => {
  it('黑名单命令 → 不通过', async () => {
    const result = await new CommandGate().check('rm -rf /');
    expect(result.passed).toBe(false);
  });

  it('安全命令 → 通过', async () => {
    const result = await new CommandGate().check('echo hello');
    expect(result.passed).toBe(true);
  });

  it('id 字段齐备', () => expect(new CommandGate().id).toBe('command'));
});
