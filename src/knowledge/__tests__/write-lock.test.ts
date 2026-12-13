/**
 * 跨进程写锁测试（ADR-0043，stale 判定 = pid 存活优先）
 *
 * 锁的正确性（互斥、超时、stale 回收、安全释放）在单进程内即可钉死：
 * 用「手工预置锁文件」模拟其他进程持有/崩溃的现场，
 * 用已退出的子进程 pid 充当「确认已死」的持有者。
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { spawnSync, spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { acquireWriteLock, readLockOwner, writeLockPath, type WriteLockOwner } from '../write-lock';
import { WRITE_LOCK_FILE } from '../tree-walker';

describe('跨进程写锁（ADR-0043）', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-write-lock-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeForeignLock = (content: unknown, mtimeMs?: number): void => {
    fs.writeFileSync(writeLockPath(dir), JSON.stringify(content), 'utf-8');
    if (mtimeMs !== undefined) {
      const t = new Date(mtimeMs);
      fs.utimesSync(writeLockPath(dir), t, t);
    }
  };

  const foreignOwner = (pid: number, token: string, createdAt: string): WriteLockOwner => ({
    pid,
    token,
    createdAt,
  });

  /** 确认已死的 pid：跑完即退出的子进程（已被回收，signal 0 → ESRCH） */
  const deadPid = (): number => {
    const r = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf-8' });
    if (r.pid === undefined || r.status !== 0) throw new Error('夹具子进程异常');
    return r.pid;
  };

  /** 活着的持有者：长睡子进程（用它的 pid 当锁 owner），测试结束杀掉 */
  const liveHolder = async (): Promise<{ pid: number; stop(): void }> => {
    const child: ChildProcess = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    await new Promise<void>(resolve => {
      if (child.pid !== undefined) return resolve();
      child.once('spawn', () => resolve());
    });
    return { pid: child.pid!, stop: () => child.kill('SIGKILL') };
  };

  it('获得锁：owner 落盘（pid+token），release 删除锁文件', () => {
    const handle = acquireWriteLock(dir);
    expect(handle.waitMs).toBeLessThan(50); // 立即获得（无竞争者），只容忍调度噪声
    expect(handle.staleRecovered).toBe(false);
    expect(fs.existsSync(writeLockPath(dir))).toBe(true);

    const owner = readLockOwner(dir)!;
    expect(owner.pid).toBe(process.pid);
    expect(owner.token).toBe(handle.owner.token);
    expect(owner.createdAt).toBeTruthy();

    handle.release();
    expect(fs.existsSync(writeLockPath(dir))).toBe(false);
  });

  it('持有者已死（pid ESRCH）→ 立即回收，不看 mtime 新旧，staleRecovered=true', () => {
    const corpse = deadPid();
    // mtime 就在刚才（崩溃现场），但 pid 已死 → 照样安全回收
    writeForeignLock(foreignOwner(corpse, 'dead-owner', new Date().toISOString()));

    const handle = acquireWriteLock(dir, { timeoutMs: 5_000 });
    expect(handle.staleRecovered).toBe(true);
    expect(readLockOwner(dir)!.token).toBe(handle.owner.token);
    handle.release();
    expect(fs.existsSync(writeLockPath(dir))).toBe(false);
  });

  it('持有者仍活（真子进程）→ 永不 stale 回收：等到超时抛错，锁原样还在', async () => {
    const holder = await liveHolder();
    try {
      const past = Date.now() - 3_600_000; // mtime 一小时前（长事务现场）
      writeForeignLock(foreignOwner(holder.pid, 'live-owner', new Date(past).toISOString()), past);

      const started = Date.now();
      expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(/写锁等待超时/);
      expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(new RegExp(`pid ${holder.pid}`));
      expect(Date.now() - started).toBeGreaterThanOrEqual(250);

      // 活持有者的锁不被触碰
      expect(readLockOwner(dir)!.token).toBe('live-owner');
    } finally {
      holder.stop();
    }
  });

  it('无法确认状态（锁内容损坏）→ 保守不抢：等到超时，错误提示人工处置', () => {
    const past = Date.now() - 3_600_000;
    writeForeignLock('GARBAGE NOT JSON', past); // 注意：JSON.stringify 后仍非法 JSON

    expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(/写锁等待超时/);
    expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(/锁内容不可读/);
    // 不抢：现场保持
    expect(fs.existsSync(writeLockPath(dir))).toBe(true);
  });

  it('活跃持有者（真子进程 pid）等待超时抛错，错误信息带持有者 owner', async () => {
    const holder = await liveHolder();
    try {
      writeForeignLock(foreignOwner(holder.pid, 'live-owner', new Date().toISOString()));
      expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(/写锁等待超时/);
      expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(new RegExp(`pid ${holder.pid}`));
      expect(readLockOwner(dir)!.token).toBe('live-owner');
    } finally {
      holder.stop();
    }
  });

  it('安全回收：release 时锁已被他人接管（token 变了）→ 不删别人的锁', () => {
    const handle = acquireWriteLock(dir);
    // 模拟：本 owner 超时后锁被别人回收重建
    writeForeignLock(foreignOwner(555, 'new-owner', new Date().toISOString()));
    handle.release();
    expect(fs.existsSync(writeLockPath(dir))).toBe(true);
    expect(readLockOwner(dir)!.token).toBe('new-owner');
  });

  it('安全回收：release 时锁已被删除（ENOENT）→ 静默返回', () => {
    const handle = acquireWriteLock(dir);
    fs.unlinkSync(writeLockPath(dir));
    expect(() => handle.release()).not.toThrow();
  });

  it('stale 判定不凭 mtime：本进程 pid + 远古 mtime 也不抢（pid 活着）', () => {
    const past = Date.now() - 3_600_000;
    writeForeignLock(foreignOwner(process.pid, 'old-self', new Date(past).toISOString()), past);
    expect(() => acquireWriteLock(dir, { timeoutMs: 300 })).toThrow(/写锁等待超时/);
    expect(readLockOwner(dir)!.token).toBe('old-self');
  });

  it('锁文件名是树内部文件常量（tree-walker 单一正本）', () => {
    expect(path.basename(writeLockPath(dir))).toBe(WRITE_LOCK_FILE);
  });
});
