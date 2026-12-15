/**
 * 知识树布局正本（harness#134：walker 排除口径单点化）
 *
 * 「什么算条目」的唯一判定。此前 store 顶层扫描、migration 顶层扫描、index-generator
 * 递归扫描各有各的排除口径，后果是 `knowledge index` 落在 baseDir 的生成物 `_index.md`
 * 被 `knowledge migrate` 判成「no frontmatter found」计入 errors——同一份树，两个命令两套人口。
 *
 * 本模块只管**排除口径**，不管遍历深度：store 与 migration 是顶层扫描器，index-generator
 * 会下钻业务子目录（`skills/`、`arch-patterns/`），那是各自的功能而非口径分歧。
 */

/** 索引生成物：由 `harness knowledge index` 落在 baseDir，是树的基建不是条目 */
export const INDEX_MD_FILE = '_index.md';

/** 快照目录：`store.snapshot()` 的落点 */
export const SNAPSHOTS_DIR = '.snapshots';

/** 跨进程写锁文件（ADR-0043）：store 全部变异操作的互斥闸 */
export const WRITE_LOCK_FILE = '.knowledge-write.lock';

/** 崩溃恢复日志（ADR-0043）：变异两阶段（条目/索引）之间的意图记录 */
export const JOURNAL_FILE = '.knowledge-journal.json';

/** 树基建目录：归档区 / 快照区 / 决议区，任何 walker 都不把它们的内容当条目人口 */
const INFRA_DIRS = ['.archive', 'archived', SNAPSHOTS_DIR, 'resolutions'];

/** 目录名是否属于树基建 */
export function isInfraDir(name: string): boolean {
  return INFRA_DIRS.includes(name);
}

/**
 * 文件名是否属于树内部文件（ADR-0043）：写锁 / stale 锁残留 / 崩溃恢复日志 /
 * 原子写临时文件。任何 walker 都不把它们当条目人口；store 锁内清理 tmp 也按此口径。
 */
export function isInternalFile(name: string): boolean {
  return (
    name === WRITE_LOCK_FILE ||
    name === JOURNAL_FILE ||
    name.startsWith(`${WRITE_LOCK_FILE}.stale-`) ||
    name.endsWith('.tmp')
  );
}

/** 文件名是否是知识条目（.md 且非生成物、非内部文件） */
export function isEntryFile(name: string): boolean {
  return name.endsWith('.md') && name !== INDEX_MD_FILE && !isInternalFile(name);
}
