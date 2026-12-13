/**
 * 崩溃恢复测试（ADR-0043）
 *
 * 用「手工预置 journal + 条目文件现场」复刻崩溃残留，验证下一次变异持锁时恢复：
 * - 条目已写但索引未写（写条目后、写 index 前崩溃）→ 补齐索引
 * - 删除半完成（删文件后、写 index 前崩溃）→ 补齐删除
 * - 临时文件残留 → 锁内清理
 * - journal 损坏 / 形状非法 / 含非法路径分量 → fail-fast，不静默吞掉
 * - 索引正本损坏 → fail-fast（损坏 ≠ 缺失，ADR-0040 同口径）
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileKnowledgeStore } from '../store';
import { JOURNAL_FILE, WRITE_LOCK_FILE } from '../tree-walker';
import type { KnowledgeEntry } from '../types';

describe('知识库崩溃恢复（ADR-0043）', () => {
  let dir: string;
  let store: FileKnowledgeStore;

  const makeEntry = (overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry => ({
    id: 'REC-001',
    type: 'decision',
    title: 'Recovery Entry',
    content: '恢复测试条目内容，长度足够。',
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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-recovery-'));
    store = new FileKnowledgeStore({ baseDir: dir });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const journalPath = (): string => path.join(dir, JOURNAL_FILE);
  const writeJournal = (journal: unknown): void => {
    fs.writeFileSync(journalPath(), JSON.stringify(journal), 'utf-8');
  };
  interface RawDoc {
    generation: number;
    entries: Array<{ id: string; title?: string }>;
  }
  const readIndexDoc = (): RawDoc => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'));

  it('条目已写但索引未写：恢复后索引补齐该条目，journal 清除，generation 单调', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    const beforeGen = readIndexDoc().generation;

    // 崩溃现场：条目文件已原子落盘，index 还是旧版（无 REC-NEW），journal 记录写入意图
    store.save(makeEntry({ id: 'REC-NEW', title: 'New After Crash' }));
    const doc = readIndexDoc();
    fs.writeFileSync(
      path.join(dir, 'index.json'),
      JSON.stringify({ ...doc, generation: beforeGen, entries: doc.entries.filter(e => e.id !== 'REC-NEW') }),
      'utf-8',
    );
    writeJournal({
      schemaVersion: 1, pid: 999, startedAt: '2026-12-12T00:00:00.000Z',
      generation: beforeGen + 1,
      writes: [{ id: 'REC-NEW', type: 'decision' }],
      deletes: [],
    });

    // 新实例读现场：索引漂移在（list 只有 SEED），但任何变异先恢复
    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.save(makeEntry({ id: 'REC-AFTER' }));

    const after = readIndexDoc();
    expect(after.entries.map(e => e.id).sort()).toEqual(['REC-AFTER', 'REC-NEW', 'REC-SEED']);
    // beforeGen + 2 = 恢复按 journal.generation 落盘（beforeGen+1）+ 本次变异再 +1
    expect(after.generation).toBe(beforeGen + 2);
    expect(fs.existsSync(journalPath())).toBe(false);
    expect(fresh.getWriteStats().journalRecoveries).toBe(1);
  });

  it('删除半完成：文件已删、index 未删 → 恢复后索引剔除，journal 清除', () => {
    store.save(makeEntry({ id: 'REC-GONE' }));
    store.save(makeEntry({ id: 'REC-KEEP' }));

    // 崩溃现场：文件已删，index 还有 REC-GONE
    fs.unlinkSync(path.join(dir, 'decision-REC-GONE.md'));
    writeJournal({
      schemaVersion: 1, pid: 999, startedAt: '2026-12-12T00:00:00.000Z',
      generation: 3,
      writes: [],
      deletes: ['REC-GONE'],
    });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.save(makeEntry({ id: 'REC-AFTER' }));

    expect(readIndexDoc().entries.map(e => e.id).sort()).toEqual(['REC-AFTER', 'REC-KEEP']);
    expect(fs.existsSync(journalPath())).toBe(false);
  });

  it('更新写一半（新文件已落、索引还是旧值）：恢复后索引取新值', () => {
    store.save(makeEntry({ id: 'REC-UPD', title: 'Before' }));
    store.save(makeEntry({ id: 'REC-UPD', title: 'After' }));
    const doc = readIndexDoc();
    const newEntry = doc.entries.find(e => e.id === 'REC-UPD')!;
    fs.writeFileSync(
      path.join(dir, 'index.json'),
      JSON.stringify({
        ...doc,
        entries: [{ ...newEntry, title: 'Before' }], // 索引还停在旧值
      }),
      'utf-8',
    );
    writeJournal({
      schemaVersion: 1, pid: 999, startedAt: '2026-12-12T00:00:00.000Z',
      generation: doc.generation,
      writes: [{ id: 'REC-UPD', type: 'decision' }],
      deletes: [],
    });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.save(makeEntry({ id: 'REC-TRIGGER' }))).not.toThrow();
    const recovered = readIndexDoc().entries.find(e => e.id === 'REC-UPD')!;
    expect(recovered.title).toBe('After');
  });

  it('journal 写入意图但条目文件从未落盘（更早崩溃）：恢复后索引不出现幽灵条目', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    writeJournal({
      schemaVersion: 1, pid: 999, startedAt: '2026-12-12T00:00:00.000Z',
      generation: 9,
      writes: [{ id: 'REC-NEVER', type: 'decision' }],
      deletes: [],
    });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.save(makeEntry({ id: 'REC-AFTER' }));

    expect(readIndexDoc().entries.map(e => e.id).sort()).toEqual(['REC-AFTER', 'REC-SEED']);
    expect(fs.existsSync(journalPath())).toBe(false);
  });

  it('原子写 tmp 残留：锁内清理，计入 stats 与事件钩子', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    fs.writeFileSync(path.join(dir, 'index.json.42-deadbe.tmp'), 'partial', 'utf-8');
    fs.writeFileSync(path.join(dir, 'decision-REC-SEED.md.42-deadbe.tmp'), 'partial', 'utf-8');

    const events: string[] = [];
    const fresh = new FileKnowledgeStore({ baseDir: dir, onWriteEvent: e => events.push(e.kind) });
    fresh.save(makeEntry({ id: 'REC-AFTER' }));

    expect(fs.readdirSync(dir).filter(n => n.endsWith('.tmp'))).toHaveLength(0);
    expect(fresh.getWriteStats().tempFilesCleaned).toBe(2);
    expect(events).toContain('temp-cleaned');
  });

  it('journal 损坏（非法 JSON）→ fail-fast 抛出，含修复指引，不静默吞掉', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    fs.writeFileSync(journalPath(), 'NOT JSON {{{', 'utf-8');

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.save(makeEntry({ id: 'REC-AFTER' }))).toThrow(/崩溃恢复日志.*损坏/);
    expect(() => fresh.save(makeEntry({ id: 'REC-AFTER' }))).toThrow(/rebuildIndex/);
    // 正本未被触碰：条目与索引保持现场
    expect(fs.existsSync(journalPath())).toBe(true);
    expect(readIndexDoc().entries.map(e => e.id)).toEqual(['REC-SEED']);
  });

  it('journal 形状非法（缺 writes/deletes 数组）→ fail-fast 抛出', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    writeJournal({ schemaVersion: 1, pid: 1 });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.save(makeEntry({ id: 'REC-AFTER' }))).toThrow(/形状非法/);
  });

  it('journal 含非法路径分量 → fail-fast 抛出（不拼越出 baseDir 的路径）', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    writeJournal({
      schemaVersion: 1, pid: 1, startedAt: '', generation: 2,
      writes: [{ id: '../../sentinel', type: 'decision' }],
      deletes: [],
    });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.save(makeEntry({ id: 'REC-AFTER' }))).toThrow(/非法条目路径分量/);
  });

  it('索引正本损坏（非法 JSON）→ fail-fast（损坏 ≠ 缺失，不装成空库）', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    fs.writeFileSync(path.join(dir, 'index.json'), 'NOT JSON {{{', 'utf-8');

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.readIndex()).toThrow(SyntaxError);
    expect(() => fresh.list()).toThrow(SyntaxError);
  });

  it('索引形状非法（既不是数组也不是 v2 对象）→ fail-fast 抛出', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ bogus: true }), 'utf-8');

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    expect(() => fresh.readIndex()).toThrow(/形状非法/);
  });

  it('恢复是幂等的：同一 journal 残留被两次 recovery 结果一致（第二次应已不存在）', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    fs.unlinkSync(path.join(dir, 'decision-REC-SEED.md'));
    writeJournal({
      schemaVersion: 1, pid: 1, startedAt: '', generation: 5,
      writes: [], deletes: ['REC-SEED'],
    });

    const fresh = new FileKnowledgeStore({ baseDir: dir });
    fresh.save(makeEntry({ id: 'REC-AFTER' }));
    const first = readIndexDoc();
    expect(first.entries.map(e => e.id)).toEqual(['REC-AFTER']);

    // 第二次变异：journal 已清除，不再计入恢复
    fresh.save(makeEntry({ id: 'REC-MORE' }));
    expect(fresh.getWriteStats().journalRecoveries).toBe(1);
    expect(readIndexDoc().entries.map(e => e.id).sort()).toEqual(['REC-AFTER', 'REC-MORE']);
  });

  it('变异结束后不留锁/journal/tmp：目录只剩正本', () => {
    store.save(makeEntry({ id: 'REC-SEED' }));
    store.saveAll([makeEntry({ id: 'REC-A' }), makeEntry({ id: 'REC-B' })]);
    store.applyAll([{ id: 'REC-A', partial: { title: 'Updated' } }]);
    store.update('REC-B', { title: 'Updated' });
    store.delete('REC-SEED');
    store.rebuildIndex();

    const names = fs.readdirSync(dir);
    expect(names.filter(n => n === WRITE_LOCK_FILE || n === JOURNAL_FILE)).toHaveLength(0);
    expect(names.filter(n => n.endsWith('.tmp'))).toHaveLength(0);
  });
});
