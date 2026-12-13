/**
 * 同目录 temp + fsync + rename 原子写正本（ADR-0043）
 *
 * 写文件永不直接写正本：先在同目录落 `<target>.<pid>-<rand>.tmp`，fsync 到盘，
 * 再 rename 覆盖正本（同目录 rename 在同一文件系统上是原子操作），
 * 最后尽力 fsync 目录项。崩溃现场只会残留 `.tmp` 文件，正本要么旧要么新，
 * 不会出现半截内容——残留由 store 锁内清理（`cleanStaleTempFiles`）。
 *
 * 只承诺同机本地文件系统：网络文件系统的 rename/锁语义不可靠（SQLite 原子提交
 * 文档同口径），调用方不得把它用在 NFS 挂载上。
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * 原子写临时文件后缀：tree-walker 按它把残留排除在条目人口之外
 * （tree-walker 排除口径是任意 `.tmp`，本模块只认领自己形状——见 ATOMIC_TMP_PATTERN）
 */
export const ATOMIC_TMP_SUFFIX = '.tmp';

/**
 * 本模块 tmp 的精确形状：`<target>.<pid>-<rand>.tmp`（atomicWriteFileSync 的
 * 落名正本）。锁内清理只删这个形状——目录里别人的 `*.tmp`（编辑器缓冲、别的
 * 工具残留）不是本模块的崩溃残留，不得替人删除（review 回修）
 */
const ATOMIC_TMP_PATTERN = /^.+\.\d+-[0-9a-z]{6}\.tmp$/;

/** 临时文件名是否属于本模块（清理与排除共用同一判定） */
export function isAtomicTmpFile(name: string): boolean {
  return ATOMIC_TMP_PATTERN.test(name);
}

/**
 * 原子写：tmp（同目录）→ fsync → rename → 尽力 fsync 目录。
 * rename 失败时清掉 tmp 再抛，不留下无名残留。
 */
export function atomicWriteFileSync(filePath: string, data: string): void {
  const dir = path.dirname(filePath);
  const tmpName = `${path.basename(filePath)}.${process.pid}-${Math.random().toString(36).slice(2, 8)}${ATOMIC_TMP_SUFFIX}`;
  const tmpPath = path.join(dir, tmpName);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, data, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // 清理失败不掩盖原错误
    }
    throw err;
  }
  fsyncDirectoryBestEffort(dir);
}

/**
 * 尽力 fsync 目录（把目录项变更刷盘）。
 * 部分平台/文件系统不支持目录 fd 的 fsync——尽力而为，不因此失败：
 * rename 的原子性已由文件系统保证，目录 fsync 只是把「文件名变更」的
 * 可见性窗口收窄到崩溃级。
 */
export function fsyncDirectoryBestEffort(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // 目录 fsync 不可用：按尽力而为口径吞掉（ADR-0043），rename 原子性不受影响
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 清理目录里的本模块原子写残留临时文件，返回清理数量。
 * 只删常规文件、只删本模块形状 `<target>.<pid>-<rand>.tmp`（isAtomicTmpFile）；
 * 锁内调用（清理与写入互斥，不会删掉正在写的 tmp）。
 */
export function cleanStaleTempFiles(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let cleaned = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!isAtomicTmpFile(name)) continue;
    const full = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue; // 竞态删除：下一位清理者处理
    }
    if (!stat.isFile()) continue; // 不碰目录（有人手工建了一个叫 x.tmp 的目录）
    try {
      fs.unlinkSync(full);
      cleaned++;
    } catch {
      // 清理失败不阻塞写路径（可能是活跃写——锁已排除本进程，跨进程残留下轮再清）
    }
  }
  return cleaned;
}
