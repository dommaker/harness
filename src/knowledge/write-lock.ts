/**
 * 知识库跨进程写锁（ADR-0043）
 *
 * 所有变异操作（save/saveAll/applyAll/delete/update/rebuildIndex）经
 * `acquireWriteLock` 互斥。锁是 baseDir 下的独占创建文件（`openSync 'wx'`），
 * 内容记录 owner（pid + 随机 token + 创建时间）：
 *
 * - **超时**：等待超过 `timeoutMs` 抛错（带上当前锁 owner 信息），不无限期挂起。
 * - **stale 检测（pid 存活优先，不看 mtime）**：读出锁里记录的 owner pid——
 *   确认已死（signal 0 → ESRCH）立即 rename 抢占回收；仍存活则永不抢占
 *   （长 saveAll 持锁数分钟、mtime 不动但进程活着，凭 mtime 抢锁会造成双写）；
 *   无法确认（EPERM / 锁内容不可读 / 形状非法）按保守口径同样不抢，等超时后
 *   由错误信息指引人工处置——误等只是慢，误抢是数据损坏，保守方向取前者。
 * - **安全回收**：release 前核对锁内容仍是本 owner 的 token 才删除——
 *   自己的锁超时被别人抢占回收后，迟到 release 不会删掉别人的锁。
 *
 * 只承诺同机本地文件系统（架构评估 §8.10 / SQLite 原子提交同口径）：
 * NFS 等网络文件系统的独占创建语义不可靠，不在承诺范围内。
 */

import * as fs from 'fs';
import * as path from 'path';
import { WRITE_LOCK_FILE } from './tree-walker';
import { fsyncDirectoryBestEffort } from './atomic-write';

export interface WriteLockOptions {
  /** 等待锁的最长时间（毫秒），超时抛错。默认 15s */
  timeoutMs?: number;
}

export interface WriteLockOwner {
  pid: number;
  token: string;
  createdAt: string;
}

export interface WriteLockHandle {
  owner: WriteLockOwner;
  /** 实际等待时长（毫秒）；0 = 立即获得 */
  waitMs: number;
  /** 本次获得锁前是否回收过一个 stale 锁 */
  staleRecovered: boolean;
  /** 释放锁（token 已被他人接管时不动锁文件） */
  release(): void;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const POLL_MIN_MS = 5;
const POLL_MAX_MS = 25;

export function writeLockPath(baseDir: string): string {
  return path.join(baseDir, WRITE_LOCK_FILE);
}

/** 尽力读取当前锁 owner（给超时错误信息用；读不到/损坏返回 undefined） */
export function readLockOwner(baseDir: string): WriteLockOwner | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(writeLockPath(baseDir), 'utf-8')) as WriteLockOwner;
    if (raw && typeof raw.pid === 'number' && typeof raw.token === 'string') return raw;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * pid 存活探测（signal 0 不发信号只查存在性）：
 * 返回 true = 活、false = 确认已死（ESRCH）、'unknown' = 无法确认（EPERM 等）。
 */
function pidLiveness(pid: number): boolean | 'unknown' {
  if (!Number.isInteger(pid) || pid <= 0) return 'unknown';
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return 'unknown';
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function newOwner(): WriteLockOwner {
  return {
    pid: process.pid,
    token: `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: new Date().toISOString(),
  };
}

/**
 * 获取跨进程写锁；返回前锁文件已落盘（owner 元数据 + fsync）。
 * 调用方必须在 finally 里 release。
 */
export function acquireWriteLock(baseDir: string, options?: WriteLockOptions): WriteLockHandle {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const lockPath = writeLockPath(baseDir);
  const owner = newOwner();
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let staleRecovered = false;

  for (;;) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(lockPath, 'wx'); // 独占创建：抢到锁
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err; // 权限/IO 故障 fail-fast，不伪装成竞争
      if (Date.now() > deadline) {
        const holder = readLockOwner(baseDir);
        throw new Error(
          `[harness] 知识库写锁等待超时（${timeoutMs}ms）：${lockPath}` +
          (holder
            ? `被 pid ${holder.pid} 持有（since ${holder.createdAt}）`
            : '（锁内容不可读）') +
          `。若确认无活跃写入，可手工删除该锁文件后重试`
        );
      }
      // stale 检测：pid 存活优先，不看 mtime（长 saveAll 持锁期间 mtime 不动但进程活着）。
      // 确认已死 → 立即 rename 抢占回收；存活或无法确认 → 保守不抢，等下轮/超时。
      const holder = readLockOwner(baseDir);
      if (holder && pidLiveness(holder.pid) === false) {
        const staleName = `${WRITE_LOCK_FILE}.stale-${owner.token}`;
        const stalePath = path.join(baseDir, staleName);
        try {
          fs.renameSync(lockPath, stalePath); // 原子抢占：rename 成功即归我处置
          try {
            fs.unlinkSync(stalePath);
          } catch {
            // 残留 .stale- 文件由 tree-walker 排除在条目人口外，下次 cleanup 机会再清
          }
          staleRecovered = true;
          continue; // 立即重试独占创建
        } catch {
          // rename 失败 = 有新持有者接管，继续轮询
        }
      }
      sleepSync(POLL_MIN_MS + Math.floor(Math.random() * (POLL_MAX_MS - POLL_MIN_MS)));
      continue;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify(owner), 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return {
      owner,
      waitMs: Date.now() - startedAt,
      staleRecovered,
      release: () => releaseWriteLock(lockPath, owner),
    };
  }
}

/**
 * 释放锁：只有锁内容仍是本 owner 的 token 才删除——
 * 本 owner 超时后锁被别人回收重建的情形下，迟到的 release 不会误删别人的锁。
 */
function releaseWriteLock(lockPath: string, owner: WriteLockOwner): void {
  try {
    // 字符串包含校验而非 JSON.parse：release 在读计数测试（JSON.parse 包装计数）的热路径上，
    // 且 token 是随机串，包含判定没有实际碰撞风险
    const current = fs.readFileSync(lockPath, 'utf-8');
    if (!current.includes(owner.token)) return; // 已被他人接管：安全回收口径
    fs.unlinkSync(lockPath);
    fsyncDirectoryBestEffort(path.dirname(lockPath));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // 已被回收
    throw err;
  }
}
