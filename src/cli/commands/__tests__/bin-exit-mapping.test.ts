/**
 * bin 侧退出码映射测试（架构评审候选7）
 *
 * 命令实现只返回 CommandResult，`process.exit` 的唯一出口在 bin/harness.js。
 * 两层证据：
 * 1. exitCodeFor 纯映射：四种 kind + 契约违规（未知/缺失 kind）fail-closed；
 * 2. 端到端 spawn bin/harness.js（dist 存在时）：真实命令的对外退出码
 *    ——断言进程 status，不用 spyOn(process,'exit')。
 * 另加零 process.exit 的源码护栏（命令实现/定义表目录）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { exitCodeFor } = require('../../../../bin/harness.js');

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const distBin = path.join(repoRoot, 'bin', 'harness.js');
const distCommands = path.join(repoRoot, 'dist', 'cli', 'commands');
const hasDist = fs.existsSync(distCommands);

describe('exitCodeFor：kind → 退出码唯一映射', () => {
  it('ok / skip → 0（正常 no-op skip 保持现状，不全局收紧）', () => {
    expect(exitCodeFor({ kind: 'ok' })).toBe(0);
    expect(exitCodeFor({ kind: 'skip' })).toBe(0);
    expect(exitCodeFor({ kind: 'skip', reason: '没有定义检查点' })).toBe(0);
  });

  it('incomplete → 2（CI 中必需验证未完成；专用码与 fail 区分：1=查实违规，2=没查成）', () => {
    expect(exitCodeFor({ kind: 'incomplete', reason: '--read-only: 1 constraints not evaluated' })).toBe(2);
  });

  it('fail / usage-error → 1', () => {
    expect(exitCodeFor({ kind: 'fail', reason: 'gate branch: 非 master' })).toBe(1);
    expect(exitCodeFor({ kind: 'usage-error', reason: '缺少关键词' })).toBe(1);
  });

  it('未知或缺失 kind → fail-closed（命令契约违规不得静默通过）', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    try {
      expect(exitCodeFor({ kind: 'exploded' })).toBe(1);
      expect(exitCodeFor(undefined)).toBe(1);
      expect(exitCodeFor({})).toBe(1);
      expect(errSpy).toHaveBeenCalledTimes(3);
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('命令实现/定义表目录零 process.exit（唯一出口在 bin）', () => {
  const dirs = [
    path.join(repoRoot, 'src', 'cli', 'commands'),
    path.join(repoRoot, 'src', 'cli', 'commands', 'sync-docs'),
  ];

  it.each(dirs.map(d => [d]))('%s', (dir: string) => {
    const offenders = fs.readdirSync(dir)
      .filter(f => f.endsWith('.ts') && !f.includes('.test.'))
      .filter(f => fs.readFileSync(path.join(dir, f), 'utf-8').includes('process.exit'))
      .map(f => `${dir}/${f}`);
    expect(offenders).toEqual([]);
  });

  it('bin/harness.js 只有一处 process.exit 调用点', () => {
    const source = fs.readFileSync(distBin, 'utf-8');
    const calls = [...source.matchAll(/process\.exit\(/g)];
    expect(calls).toHaveLength(1);
  });
});

// CI 上 dist 缺失时显式失败而非静默 skip（harness#99）：#86 退出语义的
// 唯一端到端证据在下面的 smoke 块，CI 必须先 build 再 test，否则主证据隐形。
if (!hasDist && process.env.CI) {
  throw new Error('dist 未构建：bin 端到端 smoke 不得静默 skip —— CI 必须先 npm run build 再 npm test（harness#99）');
}

const smoke = hasDist ? describe : describe.skip;

smoke('端到端：真实命令经 bin 映射后的对外退出码', () => {
  const run = (argv: string[]) => spawnSync(process.execPath, [distBin, ...argv], {
    cwd: repoRoot,
    encoding: 'utf-8',
    timeout: 60000,
  });

  it('放行命令 → 0（返回 ok，进程自然退出）', () => {
    const r = run(['command', 'ls']);
    expect(r.status).toBe(0);
  });

  it('门禁否决 → 1（返回 fail，bin 映射）', () => {
    const r = run(['command', 'rm -rf /']);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('✗');
  });

  it('用法错误 → 1（返回 usage-error）', () => {
    const r = run(['kb', 's']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('请提供搜索关键词');
  });

  it('bin 自身子命令路由错误 → 1', () => {
    const r = run(['knowledge', 'bogus']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('未知子命令: bogus');
  });

  // harness#152：数值旗帜的脏输入此前静默 NaN 穿透（退出码 0、少一道判定），现 fail-loud
  it('audit 脏阈值 → 1（返回 usage-error，stdout 不出报告）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-k152-bin-'));
    try {
      const r = run(['kb', 'audit', '--dir', dir, '--threshold', 'abc']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('阈值');
      expect(r.stdout).not.toContain('阈值 NaN');
      expect(r.stdout).toBe('');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // 2026-12-12 评估 §5.6：只有「CI 中必需验证未完成」收紧为非零——read-only 未执行
  // 本地保持退出 0，CI 下升级 incomplete → 2（与 fail=1 区分：没查成 ≠ 查实违规）
  describe('read-only 未执行的 skip/incomplete 分界（check 命令端到端）', () => {
    const APP_YML = [
      'constraints:',
      '  - id: app_marker',
      '    rule: 写标记文件',
      '    checker: exec',
      '    params:',
      '      command: "node -e 1"',
      '    severity: error',
      '',
    ].join('\n');

    const fixture = (): string => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-incomplete-bin-'));
      fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.harness', 'constraints.yml'), APP_YML);
      return dir;
    };

    it('本地（无 CI 变量）：read-only 有未评估约束 → 退出 0（no-op skip 不收紧）', () => {
      const dir = fixture();
      try {
        const r = spawnSync(process.execPath, [distBin, 'check', '--read-only', '--project-path', dir], {
          cwd: repoRoot,
          encoding: 'utf-8',
          timeout: 60000,
          env: { ...process.env, CI: '' },
        });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('不产出「已检查」结论');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('CI 中：read-only 有未评估约束 → 退出 2（incomplete，必需验证未完成）', () => {
      const dir = fixture();
      try {
        const r = spawnSync(process.execPath, [distBin, 'check', '--read-only', '--project-path', dir], {
          cwd: repoRoot,
          encoding: 'utf-8',
          timeout: 60000,
          env: { ...process.env, CI: 'true' },
        });
        expect(r.status).toBe(2);
        expect(r.stdout).toContain('必需验证未完成');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
