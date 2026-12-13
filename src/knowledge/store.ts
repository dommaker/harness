/**
 * Knowledge Store
 *
 * File-based storage for knowledge entries.
 * Each entry is a markdown file with YAML frontmatter.
 * An index.json provides fast listing without reading all files.
 *
 * 写路径加固（ADR-0043）：
 * - 条目 Markdown 与 index.json 都经同目录 temp+fsync+rename 原子替换（atomic-write.ts）；
 * - 全部变异（save/saveAll/applyAll/delete/update/rebuildIndex）经跨进程写锁互斥
 *   （write-lock.ts：owner/超时/stale 检测/安全回收，只承诺同机本地 FS）；
 * - 变异先落崩溃恢复日志（journal，两阶段意图），崩溃后下一次写锁内恢复：
 *   条目已写索引未写 → 补齐索引；删除半完成 → 补齐删除；tmp 残留 → 清理；
 * - index.json 为 v2 格式（schemaVersion+generation+entries），旧数组格式读取兼容、
 *   写时迁移；每次条目写仍整体重写 index.json，维持下游 memo 缓存以 index.json
 *   stat 指纹作 generation 的失效契约；
 * - 损坏正本（index.json / journal / 统计文件）fail-fast 抛出，不静默吞掉。
 */

import * as fs from 'fs';
import * as path from 'path';
import { splitFrontmatter, joinFrontmatter } from '../utils/frontmatter';
import { readJsonDocIfExists } from '../utils/json-doc';
import { isoDate } from '../utils/date';
import { isEntryFile, SNAPSHOTS_DIR, JOURNAL_FILE } from './tree-walker';
import { atomicWriteFileSync, cleanStaleTempFiles } from './atomic-write';
import { acquireWriteLock } from './write-lock';
import { estimateTokens } from './token-estimate';
import type {
  KnowledgeEntry,
  IndexEntry,
  QueryFilter,
  ConsumptionStats,
  SnapshotSurvival,
  StoreUpdate,
} from './types';
import { MATURITY_LEVELS, STORAGE_LAYERS } from './types';

const DEFAULT_DIR = '.harness/knowledge';
const INDEX_FILE = 'index.json';
const CONSUMPTION_STATS_FILE = '.consumption-stats.json';

/** index.json v2 持久格式（ADR-0043）：generation 单调递增，驱动漂移检测与缓存代际 */
interface IndexDocV2 {
  schemaVersion: 2;
  generation: number;
  entries: IndexEntryTokens[];
}

/** index.json 旧格式 = 裸条目数组（无 generation），读取兼容、写时迁移 */
const INDEX_SCHEMA_VERSION_V2 = 2;

/**
 * 崩溃恢复日志（ADR-0043）：一次变异的两阶段意图——先落 journal，再写条目/删文件，
 * 最后写索引并删 journal。崩溃残留任一场景，下一次持锁者按 journal 补齐：
 * replay 幂等（重写同内容、重删同 id），恢复后删除 journal。
 */
interface JournalDoc {
  schemaVersion: 1;
  pid: number;
  startedAt: string;
  generation: number;
  writes: Array<{ id: string; type: string }>;
  deletes: string[];
}

/** 写路径可观测计数（ADR-0043）：实例级，getWriteStats() 读取 */
export interface KnowledgeWriteStats {
  /** 持锁变异次数 */
  mutations: number;
  /** 发生过锁等待的次数 */
  lockWaits: number;
  /** 锁等待累计毫秒 */
  lockWaitMs: number;
  /** stale 锁被安全回收的次数 */
  staleLocksRecovered: number;
  /** journal 崩溃恢复次数 */
  journalRecoveries: number;
  /** 清理的原子写 tmp 残留数 */
  tempFilesCleaned: number;
  /** rebuildIndex 次数 */
  rebuilds: number;
}

/** 写路径内部事件（ADR-0043）：可选构造钩子 onWriteEvent 逐条收到；不进包根公共面 */
export type KnowledgeWriteEvent =
  | { kind: 'lock-wait'; waitMs: number }
  | { kind: 'stale-lock-recovered' }
  | { kind: 'journal-recovered'; writes: number; deletes: number }
  | { kind: 'temp-cleaned'; count: number }
  | { kind: 'rebuild'; entries: number };

/**
 * 解析 index 文档（v2 对象 / 旧数组两种正形）。形状非法 fail-fast 抛出——
 * 不吞成空库（损坏 ≠ 缺失，ADR-0040 同口径）。where 用于错误定位（index.json 或快照路径）。
 */
function parseIndexDoc(raw: unknown, where: string): { generation: number; entries: IndexEntryTokens[] } {
  if (Array.isArray(raw)) {
    return { generation: 0, entries: raw as IndexEntryTokens[] };
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)) {
    const doc = raw as { generation?: unknown; entries: IndexEntryTokens[] };
    if (typeof doc.generation !== 'number' || !Number.isFinite(doc.generation) || doc.generation < 0) {
      throw new Error(
        `[harness] 知识库索引 ${where} 的 generation 缺失或非法` +
        `（${JSON.stringify(doc.generation)}）：拒绝读取；修复：运行 harness knowledge index（rebuildIndex）重建索引`
      );
    }
    return { generation: doc.generation, entries: doc.entries };
  }
  throw new Error(
    `[harness] 知识库索引 ${where} 形状非法：既不是条目数组（旧格式）也不是 ` +
    `{ schemaVersion, generation, entries }（新格式），拒绝读取；` +
    `修复：运行 harness knowledge index（rebuildIndex）重建索引`
  );
}

/**
 * D7：运行时 index.json 的内部扩展条目——公共 IndexEntry 不变，tokenCount 仅经
 * store 的写路径（toIndexEntry）落盘、读路径窄化取用，属包内私有交叉类型。
 * tokenCount = estimateTokens(content) + estimateTokens(title)（两次 ceil 的现有口径，
 * 写入时算好，普通 query 截断就不必为被排除条目回读全文）。
 */
export type IndexEntryTokens = IndexEntry & { tokenCount?: number };

/** 从 index 条目窄化取 tokenCount：非数字（旧格式/手改坏值）一律 undefined → 调用方走兼容路径 */
export function indexEntryTokenCount(entry: IndexEntry): number | undefined {
  const tokenCount = (entry as IndexEntryTokens).tokenCount;
  return typeof tokenCount === 'number' && Number.isFinite(tokenCount) ? tokenCount : undefined;
}

/**
 * D7：index 元数据过滤的唯一实现（QueryFilter 全字段）。
 * store.list 与 KnowledgeQuery.query 共用，不各写一套过滤正本。
 */
export function filterIndexEntries(entries: IndexEntry[], filter: QueryFilter): IndexEntry[] {
  return entries.filter(entry => {
    if (filter.types && filter.types.length > 0 && !filter.types.includes(entry.type)) return false;
    if (filter.maturity && filter.maturity.length > 0 && !filter.maturity.includes(entry.maturity)) return false;
    if (filter.layers && filter.layers.length > 0 && !filter.layers.includes(entry.layer)) return false;
    if (filter.tags && filter.tags.length > 0 && !filter.tags.some(t => (entry.tags ?? []).includes(t))) return false;
    if (filter.applicablePhases && filter.applicablePhases.length > 0 && !filter.applicablePhases.some(p => (entry.applicablePhases ?? []).includes(p))) return false;
    if (filter.excludeArchived !== false && (entry.maturity === 'archived' || entry.maturity === 'deprecated')) return false;
    if (filter.consumptionModes && filter.consumptionModes.length > 0 && !filter.consumptionModes.includes(entry.consumptionMode ?? 'reference')) return false;
    if (filter.origins && filter.origins.length > 0 && !filter.origins.includes(entry.origin ?? 'agent')) return false;
    return true;
  });
}

/**
 * KnowledgeStore interface — abstract contract for knowledge storage.
 */
export interface KnowledgeStore {
  getBaseDir(): string;
  get(id: string): KnowledgeEntry | undefined;
  list(filter?: QueryFilter): KnowledgeEntry[];
  save(entry: KnowledgeEntry): void;
  /**
   * 批量保存（harness#107）：循环内只更新内存索引，结束一次 writeIndex，
   * 消除逐条 save 的 O(K·N) 全量索引重写。空批为零读写 no-op。
   */
  saveAll(entries: KnowledgeEntry[]): void;
  /**
   * 按 id 批量部分更新（harness#134）：`update(id, partial)` 的批量形，语义与逐条一致
   * （读不到该 id 即跳过），循环内只更新内存索引、结束一次 writeIndex。空批零读写。
   *
   * D7 可选第二参 `bases`：调用方已持有的 id → 完整条目预载基线（引用记账复用
   * query 已物化条目时经此消除层间重复 get）。缺省/缺项走原 `get(id)` 读盘；
   * 外部自定义 store 的一参实现编译与运行均兼容（多余实参被忽略）。
   */
  applyAll(updates: StoreUpdate[], bases?: ReadonlyMap<string, KnowledgeEntry>): void;
  delete(id: string): boolean;
  update(id: string, partial: Partial<KnowledgeEntry>): KnowledgeEntry | undefined;
  rebuildIndex(): void;
  readIndex(): IndexEntry[];
  readEntriesFromDisk(): KnowledgeEntry[];
  snapshot(): string;
  getSnapshot(date: string): IndexEntry[] | undefined;
  getSurvivalRate(daysAgo: number): SnapshotSurvival | undefined;
  /**
   * 读 `.consumption-stats.json` 的当日消费计数（harness#134：打分核心的 IO 归 store 供给）；
   * 文件缺失或损坏 = undefined（无数据，不是零消费）
   */
  getConsumptionStats(): ConsumptionStats | undefined;
  /**
   * D7 按需物化可选能力：把 index 元数据条目回读为完整条目。
   * 普通 query 先经 `readIndex()` + `filterIndexEntries` 过滤/排序/截断，
   * 只对本方法传入最终返回子集——被过滤/截断排除的条目全文零读取。
   * 「索引在册但条目文件缺失」的漂移错误在此实现（与 list 同一正本）。
   * 外部自定义 store 未实现时，KnowledgeQuery 走 list+applyBudget 兼容路径。
   */
  materializeByIndex?(indexEntries: IndexEntry[]): KnowledgeEntry[];
}

/**
 * FileKnowledgeStore — file-based implementation of KnowledgeStore.
 * Each entry is a markdown file with YAML frontmatter.
 * An index.json provides fast listing without reading all files.
 */
export class FileKnowledgeStore implements KnowledgeStore {
  private baseDir: string;
  /**
   * index.json 解析结果的实例级缓存（harness#106）
   *
   * mtimeMs+size 指纹（实例级，作用域限于本 store 的一次 list()）：
   * 文件未变则复用解析结果，消除一次调用内 N+1 次全量重读；
   * 文件变更（含外部进程改写、删除）自动失效。
   */
  private indexCache: { mtimeMs: number; size: number; generation: number; entries: IndexEntry[] } | undefined;
  /** 旧格式 index（无 tokenCount）提示的实例级 once 闸（D7）：不重复刷屏 */
  private oldIndexHintShown = false;
  /** 写路径可观测计数（ADR-0043）：getWriteStats() 读取 */
  private stats: KnowledgeWriteStats = {
    mutations: 0,
    lockWaits: 0,
    lockWaitMs: 0,
    staleLocksRecovered: 0,
    journalRecoveries: 0,
    tempFilesCleaned: 0,
    rebuilds: 0,
  };
  /** 可选写事件钩子（ADR-0043）：锁等待/stale 恢复/journal 恢复/清理/rebuild 逐条回调 */
  private readonly onWriteEvent?: (event: KnowledgeWriteEvent) => void;

  constructor(config?: { baseDir?: string; onWriteEvent?: (event: KnowledgeWriteEvent) => void }) {
    this.baseDir = config?.baseDir || DEFAULT_DIR;
    this.onWriteEvent = config?.onWriteEvent;
    this.ensureDirectory();
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  // ── CRUD ─────────────────────────────────────────────────

  get(id: string): KnowledgeEntry | undefined {
    const filePath = this.findFile(id);
    if (!filePath) return undefined;
    return this.readFile(filePath);
  }

  list(filter?: QueryFilter): KnowledgeEntry[] {
    const effectiveFilter: QueryFilter = { excludeArchived: true, ...filter };
    return this.materializeByIndex(filterIndexEntries(this.readIndex(), effectiveFilter));
  }

  /**
   * D7 按需物化：把 index 子集回读为完整条目（普通 query 截断后只物化最终返回集）。
   * 「索引在册但条目文件缺失/不可解析」的漂移错误只在此实现一份，list() 与本方法共用；
   * get 继续走 D6 entryPath（findFile → entryPath），不另起路径构造。
   */
  materializeByIndex(indexEntries: IndexEntry[]): KnowledgeEntry[] {
    return indexEntries.map(idx => {
      const full = this.get(idx.id);
      if (!full) {
        // 索引在册但条目文件缺失/不可解析 = 索引漂移：抛出让它暴露，
        // 不捏造 content 为空的空心条目（修复手段 = rebuildIndex）
        throw new Error(
          `[harness] 知识条目 "${idx.id}" 索引在册但条目文件缺失或不可解析（索引漂移），` +
          `修复：harness knowledge index（rebuildIndex）`
        );
      }
      return full;
    });
  }

  save(entry: KnowledgeEntry): void {
    this.saveAll([entry]);
  }

  /**
   * 写入闸（E1 复盘修正 M1）：maturity/layer 是声明枚举（值域正本在 types.ts），
   * 未声明值拒写报错，不静默降级。save/saveAll/applyAll 三条落盘路径共用；
   * update 经 save 继承同一闸。存量脏条目（绕过本 store 直写文件的）在被
   * 任一写入路径触及时抛错——先修脏值再写。
   */
  private assertEnumFields(entry: KnowledgeEntry): void {
    if (!MATURITY_LEVELS.includes(entry.maturity)) {
      throw new Error(
        `[harness] 知识条目 ${entry.id} 的 maturity 值 "${entry.maturity}" 未声明` +
        `（允许: ${MATURITY_LEVELS.join(' | ')}），拒写`
      );
    }
    if (!STORAGE_LAYERS.includes(entry.layer)) {
      throw new Error(
        `[harness] 知识条目 ${entry.id} 的 layer 值 "${entry.layer}" 未声明` +
        `（允许: ${STORAGE_LAYERS.join(' | ')}），拒写`
      );
    }
  }

  saveAll(entries: KnowledgeEntry[]): void {
    if (entries.length === 0) return;
    // 整批预校验（写入闸）：任一脏值全批拒写，不落半个批次
    for (const entry of entries) {
      this.assertEnumFields(entry);
      this.assertEntryPathSafe(entry);
    }
    this.commitWrites(entries, []);
  }

  applyAll(updates: StoreUpdate[], bases?: ReadonlyMap<string, KnowledgeEntry>): void {
    if (updates.length === 0) return;
    // 先合并再整批预校验（写入闸）：任一合并结果脏值全批拒写，不落半个批次。
    // 批内同 id 多条按序累积合并（后者基于前者的合并结果，与逐条 update 同语义）。
    const merged: KnowledgeEntry[] = [];
    const pending = new Map<string, number>(); // id → merged 下标
    for (const { id, partial } of updates) {
      const idx = pending.get(id);
      const base = idx !== undefined ? merged[idx] : bases?.get(id) ?? this.get(id);
      if (!base) continue;
      const next: KnowledgeEntry = { ...base, ...partial, id };
      if (idx !== undefined) {
        merged[idx] = next;
      } else {
        pending.set(id, merged.length);
        merged.push(next);
      }
    }
    if (merged.length === 0) return;
    for (const entry of merged) {
      this.assertEnumFields(entry);
      this.assertEntryPathSafe(entry);
    }
    this.commitWrites(merged, []);
  }

  delete(id: string): boolean {
    const filePath = this.findFile(id);
    if (!filePath) return false;
    this.mutate(() => {
      const { nextGeneration, index } = this.beginMutation({ writes: [], deletes: [id] });
      try {
        fs.unlinkSync(filePath);
      } catch (err) {
        // 半完成现场：文件已被删（ENOENT）可继续补索引；其余 IO 故障 fail-fast
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      this.finalizeMutation(index.filter(e => e.id !== id), nextGeneration);
    });
    return true;
  }

  update(id: string, partial: Partial<KnowledgeEntry>): KnowledgeEntry | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...partial, id };
    this.save(updated);
    return updated;
  }

  // ── Index ────────────────────────────────────────────────

  rebuildIndex(): void {
    this.mutate(() => {
      // rebuild 是损坏索引的修复入口：generation 探测对损坏/形状非法的存量索引降级为 0
      //（盘驱动枚举不依赖索引内容；正常路径的 fail-fast 读口径不受影响）
      let generation = 0;
      try {
        generation = this.readIndexDoc().generation;
      } catch {
        generation = 0;
      }
      const files = this.listFiles();
      const entries: IndexEntry[] = [];
      for (const file of files) {
        const entry = this.readFile(file);
        if (entry) {
          entries.push(this.toIndexEntry(entry));
        }
      }
      this.finalizeMutation(entries, generation + 1);
      this.stats.rebuilds++;
      this.emitWriteEvent({ kind: 'rebuild', entries: entries.length });
    });
  }

  /**
   * 索引漂移检测（ADR-0043，只读、不持锁）：对照 index 与磁盘扫描结果。
   * - indexedIdsMissingFiles：索引在册但条目文件缺失（可经 rebuildIndex 修复）
   * - untrackedEntryFiles：磁盘有条目文件但索引未收录（外部手改/半更新，可经 rebuildIndex 收录）
   */
  detectDrift(): { indexedIdsMissingFiles: string[]; untrackedEntryFiles: string[] } {
    const index = this.readIndex();
    const indexedIds = new Set(index.map(e => e.id));
    const indexedIdsMissingFiles: string[] = [];
    for (const entry of index) {
      if (!fs.existsSync(this.entryPath(entry))) {
        indexedIdsMissingFiles.push(entry.id);
      }
    }
    const untrackedEntryFiles: string[] = [];
    for (const file of this.listFiles()) {
      const entry = this.readFile(file);
      if (entry && !indexedIds.has(entry.id)) {
        untrackedEntryFiles.push(path.basename(file));
      }
    }
    return { indexedIdsMissingFiles, untrackedEntryFiles };
  }

  /** 写路径可观测计数（ADR-0043）：锁等待/stale 恢复/journal 恢复/rebuild 等 */
  getWriteStats(): KnowledgeWriteStats {
    return { ...this.stats };
  }

  /**
   * 从磁盘读取所有条目（不依赖索引）
   * 用于摄入去重等「不能在索引漂移现场先崩」的盘驱动枚举
   */
  readEntriesFromDisk(): KnowledgeEntry[] {
    const files = this.listFiles();
    const entries: KnowledgeEntry[] = [];
    for (const file of files) {
      const entry = this.readFile(file);
      if (entry) {
        entries.push(entry);
      }
    }
    return entries;
  }

  // ── Internal ─────────────────────────────────────────────

  private ensureDirectory(): void {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private entryPath(entry: { id: string; type: string }): string {
    this.assertEntryPathSafe(entry);
    return path.join(this.baseDir, `${entry.type}-${entry.id}.md`);
  }

  /** 条目 id/type 的路径分量预校验（saveAll/applyAll 整批预校验用；落盘时 entryPath 仍会复检） */
  private assertEntryPathSafe(entry: { id: string; type: string }): void {
    this.assertSafePathComponent('id', entry.id, '知识条目');
    this.assertSafePathComponent('type', entry.type, '知识条目');
  }

  /**
   * 非法路径分量判定（D6 唯一实现）：id/type 只允许 baseDir 内的单文件名分量——
   * 非空、非 '.'/'..'、不含路径分隔符（含 Windows 反斜杠）与 NUL。
   * entryPath/findFile/save 批量预校验与 readIndex 在册校验共用此规则，不各写一套。
   * 命中即 fail-fast 抛错，不做 basename 静默修正
   * （旧行为会把 "../../x" 修正成 "x" 写到库内另一位置，读删路径对不上）。
   */
  private isUnsafePathComponent(value: unknown): boolean {
    const s = String(value);
    return s === '' || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0');
  }

  /** 路径分量闸（写入/查询入口）：命中非法分量按条目错误风格 fail-fast 抛错 */
  private assertSafePathComponent(field: 'id' | 'type', value: unknown, where: string): void {
    if (this.isUnsafePathComponent(value)) {
      throw new Error(
        `[harness] ${where} ${field} 值 ${JSON.stringify(String(value))} 非法：` +
        `不允许为空、'.'、'..' 或含路径分隔符与 NUL 字符，拒绝构造文件路径`
      );
    }
  }

  /** 条目文件正本的唯一落盘写法（ADR-0043：同目录 temp+fsync+rename；save/saveAll/applyAll 共用，#134） */
  private writeEntryFile(entry: KnowledgeEntry): void {
    atomicWriteFileSync(
      this.entryPath(entry),
      joinFrontmatter(this.toFrontmatter(entry), entry.content)
    );
  }

  private findFile(id: string): string | undefined {
    // 0. 入参闸：查询 id 先过路径分量闸，非法值 fail-fast，不落入扫描/构造
    this.assertSafePathComponent('id', id, '知识条目');
    // 1. Fast path: index has id→type mapping, construct exact filename
    const index = this.readIndex();
    const idx = index.find(e => e.id === id);
    if (idx) {
      const exact = this.entryPath(idx);
      if (fs.existsSync(exact)) return exact;
    }
    // 2. Fallback: scan files, verify id from frontmatter
    const files = this.listFiles();
    for (const f of files) {
      if (!path.basename(f).includes(`-${id}.md`)) continue;
      const entry = this.readFile(f);
      if (entry?.id === id) return f;
    }
    return undefined;
  }

  private listFiles(): string[] {
    if (!fs.existsSync(this.baseDir)) return [];
    return fs.readdirSync(this.baseDir)
      .filter(isEntryFile)
      .map(f => path.join(this.baseDir, f));
  }

  private readFile(filePath: string): KnowledgeEntry | undefined {
    // fail-fast：文件来自 listFiles 的目录扫描，读到一半失败（IO/权限）直接抛；
    // 内容形状问题（frontmatter 损坏/缺失）由 parseFile 显式上报后返回 undefined
    const raw = fs.readFileSync(filePath, 'utf-8');
    return this.parseFile(raw, filePath);
  }

  private parseFile(raw: string, filePath: string): KnowledgeEntry | undefined {
    const fm = splitFrontmatter(raw);
    if (fm.state === 'malformed') {
      // 统一口径（harness#89）：损坏的 frontmatter 必须显式上报，不再静默丢条目
      console.error(`[harness] 知识条目 frontmatter ${fm.reason}（${fm.detail}），已跳过 ${filePath}`);
      return undefined;
    }
    if (fm.state === 'absent') return undefined;

    const meta = fm.meta;
    const content = fm.body;

    return {
      id: meta.id as string || path.basename(filePath, '.md'),
      type: meta.type as KnowledgeEntry['type'],
      title: meta.title as string,
      content,
      maturity: meta.maturity as KnowledgeEntry['maturity'],
      layer: meta.layer as KnowledgeEntry['layer'],
      created: meta.created as string,
      lastReferenced: meta.lastReferenced as string || '',
      contributors: (meta.contributors as string[]) || [],
      projects: (meta.projects as string[]) || [],
      tags: (meta.tags as string[]) || [],
      applicablePhases: (meta.applicablePhases as string[]) || [],
      sourceReferences: (meta.sourceReferences as KnowledgeEntry['sourceReferences']) || [],
      referencedBy: (meta.referencedBy as string[]) || [],
      executionResults: (meta.executionResults as import('./types').ExecutionResult[]) || [],
      decayAt: meta.decayAt as string | undefined,
      consumptionMode: (meta.consumptionMode as KnowledgeEntry['consumptionMode']) || 'reference',
      origin: (meta.origin as KnowledgeEntry['origin']) || 'agent',
      fullContentPath: meta.fullContentPath as string | undefined,
      skillId: meta.skillId as string | undefined,
    };
  }

  /** canonical 字段序是 store 的私有策略（harness#89 裁决 3），包裹格式交给 joinFrontmatter */
  private toFrontmatter(entry: KnowledgeEntry): Record<string, unknown> {
    const meta: Record<string, unknown> = {
      id: entry.id,
      type: entry.type,
      title: entry.title,
      maturity: entry.maturity,
      layer: entry.layer,
      created: entry.created,
      lastReferenced: entry.lastReferenced,
      contributors: entry.contributors,
      projects: entry.projects,
      tags: entry.tags,
      applicablePhases: entry.applicablePhases,
      sourceReferences: entry.sourceReferences,
      referencedBy: entry.referencedBy,
      consumptionMode: entry.consumptionMode,
      origin: entry.origin,
    };
    if (entry.executionResults?.length > 0) meta.executionResults = entry.executionResults;
    if (entry.decayAt) meta.decayAt = entry.decayAt;
    if (entry.fullContentPath) meta.fullContentPath = entry.fullContentPath;
    if (entry.skillId) meta.skillId = entry.skillId;
    return meta;
  }

  private toIndexEntry(entry: KnowledgeEntry): IndexEntryTokens {
    return {
      id: entry.id,
      type: entry.type,
      title: entry.title,
      maturity: entry.maturity,
      layer: entry.layer,
      tags: entry.tags,
      applicablePhases: entry.applicablePhases,
      lastReferenced: entry.lastReferenced,
      created: entry.created,
      consumptionMode: entry.consumptionMode,
      origin: entry.origin,
      // D7：写入时算好正文+标题 token（现有两次 ceil 口径），普通 query 截断零回读
      tokenCount: estimateTokens(entry.content) + estimateTokens(entry.title),
    };
  }

  // ── Snapshots ────────────────────────────────────────────

  /**
   * 保存当日 index.json 快照
   */
  snapshot(): string {
    const snapDir = path.join(this.baseDir, SNAPSHOTS_DIR);
    if (!fs.existsSync(snapDir)) {
      fs.mkdirSync(snapDir, { recursive: true });
    }
    const today = isoDate(new Date());
    const snapPath = path.join(snapDir, `index-${today}.json`);
    const indexPath = path.join(this.baseDir, INDEX_FILE);
    if (fs.existsSync(indexPath)) {
      fs.copyFileSync(indexPath, snapPath);
    }
    return snapPath;
  }

  /**
   * 读取指定日期的快照
   */
  getSnapshot(date: string): IndexEntry[] | undefined {
    const snapPath = path.join(this.baseDir, SNAPSHOTS_DIR, `index-${date}.json`);
    // fail-fast：快照在场但损坏/形状非法直接抛——吞成 undefined 会把损坏伪装成「没有快照」。
    // 新快照是 index.json 的拷贝（v2 带 generation），历史快照是旧数组格式，两种都收。
    const raw = readJsonDocIfExists<unknown>(snapPath);
    if (raw === undefined) return undefined;
    return parseIndexDoc(raw, `快照 ${path.basename(snapPath)}`).entries;
  }

  /**
   * 计算 N 天前快照中条目的存活率
   * 存活 = 当前 index 中存在且 maturity !== 'archived'
   */
  getSurvivalRate(daysAgo: number): SnapshotSurvival | undefined {
    const target = isoDate(new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000));
    const snapshot = this.getSnapshot(target);
    if (!snapshot || snapshot.length === 0) return undefined;

    const currentIndex = this.readIndex();
    const currentMap = new Map(currentIndex.map(e => [e.id, e]));

    let survived = 0;
    for (const snapEntry of snapshot) {
      const current = currentMap.get(snapEntry.id);
      if (current && current.maturity !== 'archived' && current.maturity !== 'deprecated') survived++;
    }

    return {
      rate: Math.round((survived / snapshot.length) * 100),
      survived,
      total: snapshot.length,
      snapshotDate: target,
    };
  }

  /**
   * 读 `.consumption-stats.json` 的当日消费计数（打分核心唯一的消费统计取数口，harness#134）
   */
  getConsumptionStats(): ConsumptionStats | undefined {
    const statsPath = path.join(this.baseDir, CONSUMPTION_STATS_FILE);
    // fail-fast：统计文件在场但损坏直接抛，不装成「无统计」
    const stats = readJsonDocIfExists<{ dailyEvents?: number }>(statsPath);
    if (stats === undefined) return undefined;
    return { dailyEvents: stats.dailyEvents ?? 0 };
  }

  // ── Index I/O ────────────────────────────────────────────

  readIndex(): IndexEntry[] {
    return this.readIndexDoc().entries;
  }

  /**
   * index.json 读取正本（ADR-0043）：v2 对象（schemaVersion+generation+entries）与
   * 旧数组格式都收；形状非法/损坏 fail-fast 抛出，不吞成空库（损坏 ≠ 缺失）。
   * 结果按 mtimeMs+size 指纹实例级缓存（harness#106）。
   */
  private readIndexDoc(): { generation: number; entries: IndexEntry[] } {
    const indexPath = path.join(this.baseDir, INDEX_FILE);
    if (!fs.existsSync(indexPath)) {
      this.indexCache = undefined;
      return { generation: 0, entries: [] };
    }
    const stat = fs.statSync(indexPath);
    const cached = this.indexCache;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { generation: cached.generation, entries: cached.entries };
    }
    // fail-fast：index 在场但 JSON 损坏直接抛——吞成 [] 会让 store 误以为库是空的
    const raw = readJsonDocIfExists<unknown>(indexPath);
    if (raw === undefined) {
      // existsSync 与读取之间的竞态删除：按缺失处理（同首个 guard 口径）
      this.indexCache = undefined;
      return { generation: 0, entries: [] };
    }
    const { generation, entries } = parseIndexDoc(raw, INDEX_FILE);
    // fail-fast（D6）：index 在册条目的 id/type 必须先过路径分量闸——
    // 非法值会在 get/list/delete 的 index 驱动路径上被拼进文件路径，越出 baseDir
    this.assertIndexEntriesValid(entries);
    // D7：旧格式 index（任一条目无数字 tokenCount）——普通 query 将回退全量读取。
    // 与 query 回退判定同一份检测；实例内只提示一次，新索引路径零输出。
    if (!this.oldIndexHintShown && entries.some(e => indexEntryTokenCount(e) === undefined)) {
      this.oldIndexHintShown = true;
      console.error(
        '[harness] 知识库索引 index.json 为旧格式（无 tokenCount 元数据），普通 query 将回退全量读取；' +
        '运行 harness knowledge index（rebuildIndex）可恢复按需物化'
      );
    }
    this.indexCache = { mtimeMs: stat.mtimeMs, size: stat.size, generation, entries };
    return { generation, entries };
  }

  /**
   * index.json 条目校验（D6）：任何非法 id/type 明确抛错，定位条目序号/字段/值，
   * 提示手工修正 index.json 或核对条目文件后 rebuildIndex。校验通过才进缓存。
   * 判定规则复用 isUnsafePathComponent，与写入/查询同一套。
   */
  private assertIndexEntriesValid(entries: IndexEntry[]): void {
    entries.forEach((entry, i) => {
      for (const field of ['id', 'type'] as const) {
        if (this.isUnsafePathComponent(entry[field])) {
          throw new Error(
            `[harness] 知识库索引 index.json 第 ${i + 1} 条目的 ${field} 值 ${JSON.stringify(String(entry[field]))} 非法` +
            `（不允许为空、'.'、'..' 或含路径分隔符与 NUL 字符）；` +
            `修复：手工修正 index.json 该字段，或核对对应条目文件后运行 harness knowledge index（rebuildIndex）`
          );
        }
      }
    });
  }

  /**
   * index.json 落盘正本（ADR-0043）：v2 持久格式 + 原子替换。
   * 每次条目写仍整体重写 index.json（#134 的一次写出口）——下游 memo 缓存
   * 以 index.json 的 stat 指纹作 generation，重写维持了它的失效契约。
   * 写后清实例缓存：rename 换新 inode，后续 read 必须见到新内容（同毫秒重写场景）。
   */
  private writeIndexDoc(entries: IndexEntryTokens[], generation: number): void {
    const indexPath = path.join(this.baseDir, INDEX_FILE);
    const doc: IndexDocV2 = { schemaVersion: INDEX_SCHEMA_VERSION_V2, generation, entries };
    atomicWriteFileSync(indexPath, JSON.stringify(doc, null, 2));
    this.indexCache = undefined;
  }

  // ── 写锁 / 崩溃恢复（ADR-0043） ───────────────────────────

  /**
   * 全部变异的统一外壳：跨进程写锁 → 观测计数 → tmp 残留清理 → journal 崩溃恢复 → 执行。
   * 锁等待超时/stale 回收在 write-lock.ts；任何写路径不绕过本方法。
   */
  private mutate<T>(body: () => T): T {
    const handle = acquireWriteLock(this.baseDir);
    try {
      this.stats.mutations++;
      if (handle.waitMs > 0) {
        this.stats.lockWaits++;
        this.stats.lockWaitMs += handle.waitMs;
        this.emitWriteEvent({ kind: 'lock-wait', waitMs: handle.waitMs });
      }
      if (handle.staleRecovered) {
        this.stats.staleLocksRecovered++;
        this.emitWriteEvent({ kind: 'stale-lock-recovered' });
      }
      const cleaned = cleanStaleTempFiles(this.baseDir);
      if (cleaned > 0) {
        this.stats.tempFilesCleaned += cleaned;
        this.emitWriteEvent({ kind: 'temp-cleaned', count: cleaned });
      }
      this.recoverFromJournalIfNeeded();
      return body();
    } finally {
      handle.release();
    }
  }

  private emitWriteEvent(event: KnowledgeWriteEvent): void {
    try {
      this.onWriteEvent?.(event);
    } catch {
      // 观测钩子故障不影响写路径
    }
  }

  /**
   * 变异第一阶段：读当前索引（锁内，内存一致），落 journal（原子写，含下一代 generation）。
   * body 必须先调本方法再动条目文件/index。
   */
  private beginMutation(plan: { writes: Array<{ id: string; type: string }>; deletes: string[] }): {
    nextGeneration: number;
    index: IndexEntry[];
  } {
    const { generation, entries } = this.readIndexDoc();
    const nextGeneration = generation + 1;
    const journal: JournalDoc = {
      schemaVersion: 1,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      generation: nextGeneration,
      writes: plan.writes,
      deletes: plan.deletes,
    };
    atomicWriteFileSync(path.join(this.baseDir, JOURNAL_FILE), JSON.stringify(journal));
    return { nextGeneration, index: entries };
  }

  /** 变异第二阶段：写 index 并清除 journal。index 写成功后 journal 才清除；清除失败无害（replay 幂等） */
  private finalizeMutation(nextIndex: IndexEntry[], nextGeneration: number): void {
    this.writeIndexDoc(nextIndex, nextGeneration);
    this.removeJournalDoc();
  }

  /**
   * 保存类变异的共同提交（ADR-0043，#134 一次 index 写契约不变）：
   * journal → 原子写各条目 → 计算新索引（写入 upsert + 删除剔除）→ 原子写 index → 清 journal。
   * 中途抛错则 journal 留在盘上，由下一次持锁者恢复（recoverFromJournalIfNeeded）。
   */
  private commitWrites(entries: KnowledgeEntry[], deletes: string[]): void {
    this.mutate(() => {
      const { nextGeneration, index } = this.beginMutation({
        writes: entries.map(e => ({ id: e.id, type: e.type })),
        deletes,
      });
      for (const entry of entries) {
        this.writeEntryFile(entry);
      }
      const position = new Map(index.map((e, i) => [e.id, i]));
      const nextIndex = [...index];
      const removed = new Set(deletes);
      for (const entry of entries) {
        const indexEntry = this.toIndexEntry(entry);
        const idx = position.get(entry.id);
        if (idx !== undefined) {
          nextIndex[idx] = indexEntry;
        } else {
          position.set(entry.id, nextIndex.length);
          nextIndex.push(indexEntry);
        }
      }
      this.finalizeMutation(nextIndex.filter(e => !removed.has(e.id)), nextGeneration);
    });
  }

  /**
   * 崩溃恢复（ADR-0043，锁内调用）：journal 在场说明上一次变异两阶段之间崩溃。
   * 按 journal 补齐——writes：条目文件在场且可解析 → upsert 索引；文件缺失/不可解析 →
   * 从索引剔除（写入没完成，索引不该有它）；deletes：从索引剔除。
   * replay 幂等；补完后写 index（generation 取 journal 记录值）并清 journal。
   * journal 本身损坏 = fail-fast 抛出（含修复指引），不静默跳过。
   */
  private recoverFromJournalIfNeeded(): void {
    const journalPath = path.join(this.baseDir, JOURNAL_FILE);
    if (!fs.existsSync(journalPath)) return;
    const raw = fs.readFileSync(journalPath, 'utf-8');
    let journal: JournalDoc;
    try {
      journal = JSON.parse(raw) as JournalDoc;
    } catch {
      throw new Error(
        `[harness] 知识库崩溃恢复日志 ${JOURNAL_FILE} 损坏（JSON 解析失败），拒绝静默跳过。` +
        `修复：核对该文件内容后手工删除它，再运行任意 knowledge 写操作或 harness knowledge index（rebuildIndex）`
      );
    }
    if (
      !journal || typeof journal !== 'object' ||
      !Array.isArray(journal.writes) || !Array.isArray(journal.deletes)
    ) {
      throw new Error(
        `[harness] 知识库崩溃恢复日志 ${JOURNAL_FILE} 形状非法（缺少 writes/deletes 数组），拒绝静默跳过。` +
        `修复：核对该文件内容后手工删除它，再运行任意 knowledge 写操作或 harness knowledge index（rebuildIndex）`
      );
    }
    const { generation, entries } = this.readIndexDoc();
    for (const w of journal.writes) {
      if (!w || this.isUnsafePathComponent(w.id) || this.isUnsafePathComponent(w.type)) {
        throw new Error(
          `[harness] 知识库崩溃恢复日志 ${JOURNAL_FILE} 含非法条目路径分量` +
          `（id=${JSON.stringify(String(w?.id))}, type=${JSON.stringify(String(w?.type))}），拒绝回放。` +
          `修复：核对条目文件后手工删除该 journal，再运行 harness knowledge index（rebuildIndex）`
        );
      }
    }
    const upserts = new Map<string, IndexEntryTokens>();
    const writeRemovals = new Set<string>();
    for (const w of journal.writes) {
      const filePath = this.entryPath(w);
      if (!fs.existsSync(filePath)) {
        writeRemovals.add(w.id); // 崩溃在条目写之前：该 id 不该进索引
        continue;
      }
      const entry = this.readFile(filePath);
      if (entry) {
        upserts.set(w.id, this.toIndexEntry(entry));
      } else {
        writeRemovals.add(w.id); // 条目文件在场但不可解析：不捏造就绪索引
      }
    }
    const deleteSet = new Set(journal.deletes);
    const nextIndex: IndexEntry[] = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (deleteSet.has(e.id) || writeRemovals.has(e.id)) continue;
      const upsert = upserts.get(e.id);
      nextIndex.push(upsert ?? e);
      seen.add(e.id);
    }
    for (const [id, indexEntry] of upserts) {
      if (!seen.has(id)) nextIndex.push(indexEntry);
    }
    const recoveredGeneration =
      typeof journal.generation === 'number' && Number.isFinite(journal.generation) && journal.generation > 0
        ? journal.generation
        : generation + 1;
    this.writeIndexDoc(nextIndex, recoveredGeneration);
    this.removeJournalDoc();
    this.stats.journalRecoveries++;
    this.emitWriteEvent({ kind: 'journal-recovered', writes: journal.writes.length, deletes: journal.deletes.length });
  }

  private removeJournalDoc(): void {
    try {
      fs.unlinkSync(path.join(this.baseDir, JOURNAL_FILE));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}
