/**
 * index.json v2 持久格式（ADR-0043）：generation、旧格式兼容、rebuild 与漂移检测
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileKnowledgeStore } from '../store';
import type { KnowledgeEntry } from '../types';

describe('index.json v2 持久格式（ADR-0043）', () => {
  let dir: string;
  let store: FileKnowledgeStore;

  const makeEntry = (overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry => ({
    id: 'GEN-001',
    type: 'decision',
    title: 'Generation Entry',
    content: 'generation 测试条目内容。',
    maturity: 'draft',
    layer: 'project',
    created: '2026-12-01T00:00:00.000Z',
    lastReferenced: '',
    contributors: [],
    projects: [],
    tags: [],
    applicablePhases: [],
    sourceReferences: [],
    referencedBy: [],
    executionResults: [],
    consumptionMode: 'reference',
    origin: 'agent',
    ...overrides,
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-generation-'));
    store = new FileKnowledgeStore({ baseDir: dir });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const indexPath = (): string => path.join(dir, 'index.json');
  const readDoc = (): { schemaVersion?: number; generation?: number; entries: Array<{ id: string }> } =>
    JSON.parse(fs.readFileSync(indexPath(), 'utf-8'));

  it('首次写落 v2 格式：schemaVersion=2、generation=1、entries 收口', () => {
    store.save(makeEntry());
    const doc = readDoc();
    expect(doc.schemaVersion).toBe(2);
    expect(doc.generation).toBe(1);
    expect(doc.entries.map(e => e.id)).toEqual(['GEN-001']);
  });

  it('generation 随每次索引写单调递增（save/saveAll/applyAll/delete/update/rebuild 各 +1）', () => {
    store.save(makeEntry({ id: 'GEN-001' }));        // 1
    store.save(makeEntry({ id: 'GEN-002' }));        // 2
    store.saveAll([makeEntry({ id: 'GEN-003' })]);   // 3
    store.applyAll([{ id: 'GEN-003', partial: { title: 'T' } }]); // 4
    store.update('GEN-001', { title: 'U' });         // 5
    store.delete('GEN-002');                         // 6
    expect(readDoc().generation).toBe(6);
    store.rebuildIndex();                            // 7
    expect(readDoc().generation).toBe(7);
  });

  it('旧数组格式读取兼容：不报错、正常 list/get；写时迁移成 v2', () => {
    store.save(makeEntry({ id: 'GEN-LEGACY' }));
    const doc = readDoc();
    // 写回旧格式（v2 之前的正形 = 裸条目数组）
    fs.writeFileSync(indexPath(), JSON.stringify(doc.entries, null, 2), 'utf-8');

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(fresh.readIndex().map(e => e.id)).toEqual(['GEN-LEGACY']);
    expect(fresh.get('GEN-LEGACY')).toBeDefined();

    fresh.save(makeEntry({ id: 'GEN-NEW' }));
    const migrated = readDoc();
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.generation).toBe(1); // legacy 读作 generation 0，一次变异 +1
    expect(migrated.entries.map(e => e.id).sort()).toEqual(['GEN-LEGACY', 'GEN-NEW']);
  });

  it('旧快照（裸数组）与新快照（v2 拷贝）getSnapshot 都能读', () => {
    store.save(makeEntry({ id: 'GEN-SNAP' }));
    store.snapshot(); // 新格式快照
    const snapPath = path.join(dir, '.snapshots', `index-${new Date().toISOString().slice(0, 10)}.json`);
    const doc = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
    expect(doc.schemaVersion).toBe(2);

    // 手工放一个旧数组格式快照
    fs.writeFileSync(path.join(dir, '.snapshots', 'index-2020-01-01.json'), JSON.stringify(doc.entries), 'utf-8');
    expect(store.getSnapshot('2020-01-01')!.map(e => e.id)).toEqual(['GEN-SNAP']);
  });

  it('detectDrift：索引在册但文件缺失 + 磁盘有条目但索引未收录，两边都报', () => {
    store.save(makeEntry({ id: 'GEN-TRACKED' }));
    store.save(makeEntry({ id: 'GEN-LOST' }));

    // 手改现场：GEN-LOST 文件被外部删掉但索引未动；外部直写一个新文件未进索引
    fs.unlinkSync(path.join(dir, 'decision-GEN-LOST.md'));
    fs.writeFileSync(
      path.join(dir, 'decision-GEN-ORPHAN.md'),
      `---\nid: GEN-ORPHAN\ntype: decision\ntitle: Orphan\nmaturity: draft\nlayer: project\n` +
      `created: 2026-12-01T00:00:00.000Z\nlastReferenced: ''\ncontributors: []\nprojects: []\n` +
      `tags: []\napplicablePhases: []\nsourceReferences: []\nreferencedBy: []\nexecutionResults: []\n` +
      `consumptionMode: reference\norigin: agent\n---\n\norphan body\n`,
      'utf-8',
    );

    const drift = new FileKnowledgeStore({ baseDir: dir }).detectDrift();
    expect(drift.indexedIdsMissingFiles).toEqual(['GEN-LOST']);
    expect(drift.untrackedEntryFiles).toEqual(['decision-GEN-ORPHAN.md']);
  });

  it('rebuildIndex 修复漂移：按磁盘重建、generation 前进、计数进 stats', () => {
    store.save(makeEntry({ id: 'GEN-KEEP' }));
    store.save(makeEntry({ id: 'GEN-DROP' }));
    fs.unlinkSync(path.join(dir, 'decision-GEN-DROP.md')); // 外部删文件不留名
    const doc = readDoc();
    const before = doc.generation!;
    fs.writeFileSync(indexPath(), JSON.stringify({ ...doc, entries: doc.entries }), 'utf-8');

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.rebuildIndex();

    const after = readDoc();
    expect(after.entries.map(e => e.id)).toEqual(['GEN-KEEP']);
    expect(after.generation).toBe((before ?? 0) + 1);
    expect(fresh.getWriteStats().rebuilds).toBe(1);
    expect(fresh.detectDrift()).toEqual({ indexedIdsMissingFiles: [], untrackedEntryFiles: [] });
  });

  it('rebuildIndex 从损坏 index 现场重建：正本损坏先 fail-fast，但 rebuild 不读索引内容也能工作', () => {
    store.save(makeEntry({ id: 'GEN-KEEP' }));
    fs.writeFileSync(indexPath(), 'NOT JSON {{{', 'utf-8');

    // rebuildIndex 走盘驱动枚举，不依赖损坏索引的内容（只取 generation，取不到按 0 起）
    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.rebuildIndex();
    expect(readDoc().entries.map(e => e.id)).toEqual(['GEN-KEEP']);
    expect(readDoc().schemaVersion).toBe(2);
  });

  it('索引 generation 字段非法（负数/字符串）→ fail-fast 抛出', () => {
    store.save(makeEntry());
    const doc = readDoc();
    fs.writeFileSync(indexPath(), JSON.stringify({ ...doc, generation: -1 }), 'utf-8');
    expect(() => new FileKnowledgeStore({ baseDir: dir }).readIndex()).toThrow(/generation/);

    fs.writeFileSync(indexPath(), JSON.stringify({ ...doc, generation: 'x' }), 'utf-8');
    expect(() => new FileKnowledgeStore({ baseDir: dir }).readIndex()).toThrow(/generation/);
  });

  it('每次条目写仍整体重写 index.json（下游 memo 缓存的 stat 失效契约）', () => {
    store.save(makeEntry({ id: 'GEN-001' }));
    const stat1 = fs.statSync(indexPath());
    store.save(makeEntry({ id: 'GEN-002' }));
    const stat2 = fs.statSync(indexPath());
    // rename 换新 inode；mtime 不应倒退（同毫秒平台至少 size/mtime 组合变化）
    expect(stat2.mtimeMs).toBeGreaterThanOrEqual(stat1.mtimeMs);
    expect(readDoc().entries).toHaveLength(2);
  });
});
