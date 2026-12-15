/**
 * KnowledgeStore 测试
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import { FileKnowledgeStore as KnowledgeStore } from '../store';
import type { KnowledgeEntry, IndexEntry } from '../types';
import { estimateTokens } from '../token-estimate';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('KnowledgeStore', () => {
  let tempDir: string;
  let store: KnowledgeStore;

  const makeEntry = (overrides?: Partial<KnowledgeEntry>): KnowledgeEntry => ({
    id: 'DEC-001',
    type: 'decision',
    title: 'Test Decision',
    content: 'This is a test decision.',
    maturity: 'draft',
    layer: 'project',
    created: '2026-05-01T00:00:00.000Z',
    lastReferenced: '',
    contributors: [],
    projects: ['test-project'],
    tags: ['test'],
    applicablePhases: ['ARCHITECT'],
    sourceReferences: [],
    referencedBy: [],
    executionResults: [],
    consumptionMode: 'reference',
    origin: 'agent',
    ...overrides,
  });

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-test-knowledge-'));
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  beforeEach(() => {
    // Clean the temp dir before each test
    const files = fs.readdirSync(tempDir);
    for (const f of files) {
      const p = path.join(tempDir, f);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) {
        fs.rmSync(p, { recursive: true, force: true });
      } else {
        fs.unlinkSync(p);
      }
    }
    store = new KnowledgeStore({ baseDir: tempDir });
  });

  describe('save and get', () => {
    it('should save and retrieve an entry', () => {
      const entry = makeEntry();
      store.save(entry);
      const retrieved = store.get('DEC-001');
      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe('DEC-001');
      expect(retrieved!.title).toBe('Test Decision');
      expect(retrieved!.content).toBe('This is a test decision.');
    });

    it('should return undefined for non-existent entry', () => {
      expect(store.get('NON-EXISTENT')).toBeUndefined();
    });

    it('should preserve all fields through save/load cycle', () => {
      const entry = makeEntry({
        contributors: ['alice', 'bob'],
        tags: ['arch', 'db'],
        applicablePhases: ['ANALYSE_TECH', 'ARCHITECT'],
        sourceReferences: [{ workflow: 'test-flow', step: 'step-1', timestamp: '2026-05-01' }],
      });
      store.save(entry);
      const retrieved = store.get('DEC-001');
      expect(retrieved!.contributors).toEqual(['alice', 'bob']);
      expect(retrieved!.tags).toEqual(['arch', 'db']);
      expect(retrieved!.applicablePhases).toEqual(['ANALYSE_TECH', 'ARCHITECT']);
      expect(retrieved!.sourceReferences).toHaveLength(1);
    });
  });

  describe('list', () => {
    it('should list all entries', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002', title: 'Second' }));
      const list = store.list();
      expect(list).toHaveLength(2);
    });

    it('should filter by type', () => {
      store.save(makeEntry({ id: 'DEC-001', type: 'decision' }));
      store.save(makeEntry({ id: 'PIT-001', type: 'pitfall', title: 'Pitfall' }));
      const list = store.list({ types: ['decision'] });
      expect(list).toHaveLength(1);
      expect(list[0].type).toBe('decision');
    });

    it('should filter by maturity', () => {
      store.save(makeEntry({ id: 'DEC-001', maturity: 'draft' }));
      store.save(makeEntry({ id: 'DEC-002', maturity: 'proven', title: 'Proven' }));
      const list = store.list({ maturity: ['proven'] });
      expect(list).toHaveLength(1);
      expect(list[0].maturity).toBe('proven');
    });

    it('should exclude archived by default', () => {
      store.save(makeEntry({ id: 'DEC-001', maturity: 'draft' }));
      store.save(makeEntry({ id: 'DEC-002', maturity: 'archived', title: 'Archived' }));
      const list = store.list();
      expect(list).toHaveLength(1);
    });

    it('should include archived when excludeArchived is false', () => {
      store.save(makeEntry({ id: 'DEC-001', maturity: 'draft' }));
      store.save(makeEntry({ id: 'DEC-002', maturity: 'archived', title: 'Archived' }));
      const list = store.list({ excludeArchived: false });
      expect(list).toHaveLength(2);
    });

    it('should filter by consumptionMode', () => {
      store.save(makeEntry({ id: 'DEC-001', consumptionMode: 'reference' }));
      store.save(makeEntry({ id: 'DEC-002', consumptionMode: 'rule', title: 'Rule' }));
      store.save(makeEntry({ id: 'DEC-003', consumptionMode: 'signal', title: 'Signal' }));
      const list = store.list({ consumptionModes: ['rule', 'signal'] });
      expect(list).toHaveLength(2);
      expect(list.map(e => e.id).sort()).toEqual(['DEC-002', 'DEC-003']);
    });

    it('should filter by origin', () => {
      store.save(makeEntry({ id: 'DEC-001', origin: 'agent' }));
      store.save(makeEntry({ id: 'DEC-002', origin: 'human', title: 'Human' }));
      const list = store.list({ origins: ['human'] });
      expect(list).toHaveLength(1);
      expect(list[0].origin).toBe('human');
    });
  });

  describe('delete', () => {
    it('should delete an entry', () => {
      store.save(makeEntry());
      expect(store.delete('DEC-001')).toBe(true);
      expect(store.get('DEC-001')).toBeUndefined();
    });

    it('should return false for non-existent entry', () => {
      expect(store.delete('NON-EXISTENT')).toBe(false);
    });
  });

  describe('update', () => {
    it('should update specific fields', () => {
      store.save(makeEntry());
      const updated = store.update('DEC-001', { title: 'Updated Title', maturity: 'verified' });
      expect(updated!.title).toBe('Updated Title');
      expect(updated!.maturity).toBe('verified');
      expect(updated!.content).toBe('This is a test decision.'); // unchanged
    });

    it('should return undefined for non-existent entry', () => {
      expect(store.update('NON-EXISTENT', { title: 'x' })).toBeUndefined();
    });
  });

  // 写入闸（E1 复盘修正 M1）：maturity/layer 是声明枚举，未声明值拒写报错，不静默降级
  describe('schema gate: maturity/layer 枚举校验', () => {
    it('save 拒绝未声明的 maturity 值，不落盘', () => {
      expect(() => store.save(makeEntry({ maturity: 'pending' as KnowledgeEntry['maturity'] })))
        .toThrow(/maturity.*pending/);
      expect(store.get('DEC-001')).toBeUndefined();
      expect(store.readIndex()).toHaveLength(0);
    });

    it('save 拒绝未声明的 layer 值，不落盘', () => {
      expect(() => store.save(makeEntry({ layer: 'L3_tool_behavior' as KnowledgeEntry['layer'] })))
        .toThrow(/layer.*L3_tool_behavior/);
      expect(store.get('DEC-001')).toBeUndefined();
    });

    it('save 拒绝缺失 layer 的条目', () => {
      const entry = makeEntry();
      delete (entry as Partial<KnowledgeEntry>).layer;
      expect(() => store.save(entry)).toThrow(/layer/);
      expect(store.get('DEC-001')).toBeUndefined();
    });

    it('update 传入脏 maturity 值 → 拒写，既有条目不变', () => {
      store.save(makeEntry());
      expect(() => store.update('DEC-001', { maturity: 'canonical' as KnowledgeEntry['maturity'] }))
        .toThrow(/maturity.*canonical/);
      expect(store.get('DEC-001')!.maturity).toBe('draft');
    });

    it('存量脏条目（绕过闸直写文件）经 update 修补其他字段 → 拒写报错', () => {
      // 模拟实盘脏条目：resolution.service 直写文件的形状（maturity/layer 均未声明）
      fs.writeFileSync(
        path.join(tempDir, 'resolution-res_1.md'),
        '---\nid: res_1\ntype: resolution\ntitle: Dirty\nmaturity: pending\nlayer: L3_tool_behavior\ncreated: 2026-09-01T00:00:00.000Z\n---\n\nbody\n',
        'utf-8'
      );
      store.rebuildIndex();
      expect(() => store.update('res_1', { tags: ['touched'] })).toThrow(/maturity.*pending/);
    });

    it('存量脏条目经 update 把脏字段修成合法值 → 放行（清洗路径）', () => {
      fs.writeFileSync(
        path.join(tempDir, 'resolution-res_2.md'),
        '---\nid: res_2\ntype: resolution\ntitle: Dirty\nmaturity: pending\nlayer: L3_tool_behavior\ncreated: 2026-09-01T00:00:00.000Z\n---\n\nbody\n',
        'utf-8'
      );
      store.rebuildIndex();
      const updated = store.update('res_2', { maturity: 'draft', layer: 'project' });
      expect(updated!.maturity).toBe('draft');
      expect(store.get('res_2')!.layer).toBe('project');
    });

    it('saveAll 含一条脏值 → 整批拒写（合法条目也不落盘）', () => {
      expect(() => store.saveAll([
        makeEntry({ id: 'DEC-001' }),
        makeEntry({ id: 'DEC-002', layer: 'process' as KnowledgeEntry['layer'] }),
      ])).toThrow(/layer.*process/);
      expect(store.get('DEC-001')).toBeUndefined();
      expect(store.readIndex()).toHaveLength(0);
    });

    it('applyAll 部分更新把 maturity 改成脏值 → 拒写', () => {
      store.save(makeEntry());
      expect(() => store.applyAll([
        { id: 'DEC-001', partial: { maturity: 'pending' as KnowledgeEntry['maturity'] } },
      ])).toThrow(/maturity.*pending/);
      expect(store.get('DEC-001')!.maturity).toBe('draft');
    });
  });

  describe('rebuildIndex', () => {
    it('should rebuild index from files', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002', title: 'Second' }));
      store.rebuildIndex();
      const list = store.list();
      expect(list).toHaveLength(2);
    });
  });

  describe('edge cases', () => {
    it('should round-trip sourceReferences with entryId through save/load', () => {
      const sourceRefs = [
        { workflow: 'test-flow', step: 'distill', commit: 'abc1234', timestamp: '2026-05-01', entryId: 'SRC-001' },
        { workflow: 'test-flow', timestamp: '2026-05-02' },
      ];
      store.save(makeEntry({ id: 'DEC-001', sourceReferences: sourceRefs }));
      const loaded = store.get('DEC-001');
      expect(loaded?.sourceReferences).toStrictEqual(sourceRefs);
      // 缺省 entryId 的 ref 不落 undefined 键：原始 frontmatter 中 entryId 只出现一次
      const raw = fs.readFileSync(path.join(tempDir, 'decision-DEC-001.md'), 'utf-8');
      expect(raw.match(/entryId/g)).toHaveLength(1);
    });

    it('should round-trip consumptionMode and origin through save/load', () => {
      store.save(makeEntry({
        id: 'DEC-001',
        consumptionMode: 'rule',
        origin: 'human',
        fullContentPath: 'https://example.com/doc',
        skillId: 'skill-001',
      }));
      const loaded = store.get('DEC-001');
      expect(loaded?.consumptionMode).toBe('rule');
      expect(loaded?.origin).toBe('human');
      expect(loaded?.fullContentPath).toBe('https://example.com/doc');
      expect(loaded?.skillId).toBe('skill-001');
    });

    it('should default consumptionMode to reference and origin to agent', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      const loaded = store.get('DEC-001');
      expect(loaded?.consumptionMode).toBe('reference');
      expect(loaded?.origin).toBe('agent');
    });

    it('getBaseDir() returns configured baseDir', () => {
      expect(store.getBaseDir()).toBe(tempDir);
    });

    it('should create directory if it does not exist', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-test-knowledge-nested-'));
      const newDir = path.join(root, 'sub', 'deep');
      new KnowledgeStore({ baseDir: newDir });
      expect(fs.existsSync(newDir)).toBe(true);
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('corrupt index.json → 抛出（fail-fast：吞成 [] 会让 store 误以为库是空的）', () => {
      const indexPath = path.join(tempDir, 'index.json');
      fs.writeFileSync(indexPath, 'NOT VALID JSON{{{', 'utf-8');
      expect(() => store.list()).toThrow(SyntaxError);
    });

    it('索引在册但条目文件缺失 → 抛出（索引漂移暴露，不捏造空心条目；修复 = rebuildIndex）', () => {
      store.save(makeEntry());
      // Delete the .md file but leave index entry
      const mdFiles = fs.readdirSync(tempDir).filter(f => f.endsWith('.md'));
      for (const f of mdFiles) {
        fs.unlinkSync(path.join(tempDir, f));
      }
      expect(() => store.list()).toThrow('索引漂移');
    });

    it('should handle unreadable file gracefully', () => {
      // Write a valid entry
      store.save(makeEntry());
      // Overwrite with content that fails to parse (no frontmatter)
      const mdPath = path.join(tempDir, 'decision-DEC-001.md');
      fs.writeFileSync(mdPath, 'no frontmatter here', 'utf-8');
      const result = store.get('DEC-001');
      expect(result).toBeUndefined();
    });

    it('should filter by layer', () => {
      store.save(makeEntry({ id: 'DEC-001', layer: 'project' }));
      store.save(makeEntry({ id: 'DEC-002', layer: 'team', title: 'Team' }));
      const list = store.list({ layers: ['team'] });
      expect(list).toHaveLength(1);
      expect(list[0].layer).toBe('team');
    });

    it('should filter by tags', () => {
      store.save(makeEntry({ id: 'DEC-001', tags: ['arch', 'db'] }));
      store.save(makeEntry({ id: 'DEC-002', tags: ['perf'], title: 'Perf' }));
      const list = store.list({ tags: ['arch'] });
      expect(list).toHaveLength(1);
    });

    it('should filter by applicablePhases', () => {
      store.save(makeEntry({ id: 'DEC-001', applicablePhases: ['ARCHITECT'] }));
      store.save(makeEntry({ id: 'DEC-002', applicablePhases: ['IMPLEMENT'], title: 'Impl' }));
      const list = store.list({ applicablePhases: ['IMPLEMENT'] });
      expect(list).toHaveLength(1);
    });

    it('should save and read back decayAt field', () => {
      store.save(makeEntry({ decayAt: '2027-01-01' }));
      const retrieved = store.get('DEC-001');
      expect(retrieved!.decayAt).toBe('2027-01-01');
    });

    it('should exclude decayAt when not set', () => {
      store.save(makeEntry());
      const retrieved = store.get('DEC-001');
      expect(retrieved!.decayAt).toBeUndefined();
    });
  });

  describe('findFile precision (E3)', () => {
    it('should not collide when one id is a suffix of another', () => {
      // pitfall with id containing hyphen: file = pitfall-mppq8n44-1829.md
      const pitfall = makeEntry({
        id: 'PIT-mppq8n44-1829',
        type: 'pitfall',
        title: 'Pitfall Entry',
        content: 'pitfall content',
      });
      // decision with numeric id that is a suffix: file = decision-1829.md
      const decision = makeEntry({
        id: '1829',
        type: 'decision',
        title: 'Decision Entry',
        content: 'decision content',
      });
      store.save(pitfall);
      store.save(decision);

      // get('1829') must return the decision, not the pitfall
      const retrieved = store.get('1829');
      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe('1829');
      expect(retrieved!.type).toBe('decision');

      // get('PIT-mppq8n44-1829') must return the pitfall
      const pit = store.get('PIT-mppq8n44-1829');
      expect(pit).toBeDefined();
      expect(pit!.id).toBe('PIT-mppq8n44-1829');
      expect(pit!.type).toBe('pitfall');
    });

    it('should not collide when id contains type prefix of another entry', () => {
      // model with id that contains "GUI" prefix: file = model-GUI-003.md
      const model = makeEntry({
        id: 'GUI-003',
        type: 'model',
        title: 'Model Entry',
        content: 'model content',
      });
      // guideline with id "003": file = guideline-003.md
      const guideline = makeEntry({
        id: '003',
        type: 'guideline',
        title: 'Guideline Entry',
        content: 'guideline content',
      });
      store.save(model);
      store.save(guideline);

      const retrieved = store.get('003');
      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe('003');
      expect(retrieved!.type).toBe('guideline');
    });

    it('should handle delete correctly with colliding ids', () => {
      const pitfall = makeEntry({
        id: 'PIT-mppq8n44-1829',
        type: 'pitfall',
        title: 'Pitfall Entry',
        content: 'pitfall content',
      });
      const decision = makeEntry({
        id: '1829',
        type: 'decision',
        title: 'Decision Entry',
        content: 'decision content',
      });
      store.save(pitfall);
      store.save(decision);

      // delete('1829') should only delete the decision
      expect(store.delete('1829')).toBe(true);
      expect(store.get('1829')).toBeUndefined();
      // pitfall should still exist
      expect(store.get('PIT-mppq8n44-1829')).toBeDefined();
    });
  });

  describe('snapshot', () => {
    it('should create snapshot file in .snapshots/', () => {
      store.save(makeEntry({ id: 'SNAP-001' }));
      const snapPath = store.snapshot();
      expect(fs.existsSync(snapPath)).toBe(true);
      expect(snapPath).toContain('.snapshots/index-');
      // 快照是 index.json 的拷贝：v2 持久格式（旧快照是条目数组，getSnapshot 两种都收）
      const content = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
      expect(content.entries.length).toBeGreaterThanOrEqual(1);
    });

    it('should overwrite existing snapshot for same date', () => {
      store.save(makeEntry({ id: 'SNAP-001' }));
      store.snapshot();
      store.save(makeEntry({ id: 'SNAP-002', title: 'Second' }));
      store.snapshot();
      const today = new Date().toISOString().slice(0, 10);
      const snapPath = path.join(tempDir, '.snapshots', `index-${today}.json`);
      const content = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
      expect(content.entries.some((e: any) => e.id === 'SNAP-002')).toBe(true);
    });

    it('should read snapshot by date', () => {
      store.save(makeEntry({ id: 'SNAP-001' }));
      store.snapshot();
      const today = new Date().toISOString().slice(0, 10);
      const snapshot = store.getSnapshot(today);
      expect(snapshot).toBeDefined();
      expect(snapshot!.some(e => e.id === 'SNAP-001')).toBe(true);
    });

    it('should return undefined for non-existent snapshot date', () => {
      expect(store.getSnapshot('2020-01-01')).toBeUndefined();
    });
  });

  describe('getSurvivalRate', () => {
    it('should return undefined when no snapshot exists', () => {
      expect(store.getSurvivalRate(30)).toBeUndefined();
    });

    it('should return 100% when all entries still active', () => {
      store.save(makeEntry({ id: 'SUR-001' }));
      store.save(makeEntry({ id: 'SUR-002' }));
      // Create a snapshot with today's date, then check survival against 0 days ago
      store.snapshot();
      // Manually copy snapshot to look like 30 days ago
      const today = new Date().toISOString().slice(0, 10);
      const pastDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const snapDir = path.join(tempDir, '.snapshots');
      fs.copyFileSync(
        path.join(snapDir, `index-${today}.json`),
        path.join(snapDir, `index-${pastDate}.json`),
      );
      const result = store.getSurvivalRate(30);
      expect(result).toBeDefined();
      expect(result!.rate).toBe(100);
      expect(result!.survived).toBe(2);
      expect(result!.total).toBe(2);
    });

    it('should count archived entries as not survived', () => {
      store.save(makeEntry({ id: 'SUR-001' }));
      store.save(makeEntry({ id: 'SUR-002' }));
      store.snapshot();
      // Archive one entry after snapshot
      store.update('SUR-002', { maturity: 'archived' });
      // Copy snapshot to 30 days ago
      const today = new Date().toISOString().slice(0, 10);
      const pastDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const snapDir = path.join(tempDir, '.snapshots');
      fs.copyFileSync(
        path.join(snapDir, `index-${today}.json`),
        path.join(snapDir, `index-${pastDate}.json`),
      );
      const result = store.getSurvivalRate(30);
      expect(result!.rate).toBe(50);
      expect(result!.survived).toBe(1);
      expect(result!.total).toBe(2);
    });
  });

  describe('readIndex memoize（harness#106）', () => {
    // fs.readFileSync 不可 spy（Node 21+ 不可 redefine）；list/readIndex 路径上
    // JSON.parse 仅用于解析 index.json，用其调用次数度量 index 重读次数
    it('list() 单次调用内 index.json 只解析一次（消除 N+1 重读）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002', title: 'Second' }));

      const parseSpy = jest.spyOn(JSON, 'parse');
      try {
        store.list();
        expect(parseSpy).toHaveBeenCalledTimes(1);
      } finally {
        parseSpy.mockRestore();
      }
    });

    it('readIndex() 重复调用命中缓存，不重复解析', () => {
      store.save(makeEntry({ id: 'DEC-001' }));

      const parseSpy = jest.spyOn(JSON, 'parse');
      try {
        store.readIndex();
        store.readIndex();
        expect(parseSpy).toHaveBeenCalledTimes(1);
      } finally {
        parseSpy.mockRestore();
      }
    });

    it('index.json 变更后缓存自动失效（mtime+size 指纹）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      const first = store.readIndex();
      expect(first).toHaveLength(1);

      // 模拟外部进程直接改写 index.json
      const indexPath = path.join(tempDir, 'index.json');
      const external = [...first, { ...first[0], id: 'DEC-EXT' }];
      fs.writeFileSync(indexPath, JSON.stringify(external, null, 2), 'utf-8');

      const second = store.readIndex();
      expect(second.map(e => e.id)).toContain('DEC-EXT');
    });

    it('index.json 被删除后缓存失效，readIndex 返回空', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      expect(store.readIndex()).toHaveLength(1);

      fs.unlinkSync(path.join(tempDir, 'index.json'));
      expect(store.readIndex()).toHaveLength(0);
    });
  });

  describe('saveAll 批量写入（harness#107）', () => {
    // writeIndex 是 store 内 JSON.stringify(entries, null, 2) 的唯一调用方，用其调用次数度量 index.json 重写次数。
    // yaml@2 内部 stringifyNumber 也借道 JSON.stringify（单参数字调用）——按 writeIndex 的三参签名过滤再计数。
    it('K 条批量保存只重写一次 index.json', () => {
      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        store.saveAll([
          makeEntry({ id: 'DEC-001' }),
          makeEntry({ id: 'DEC-002', title: 'Second' }),
          makeEntry({ id: 'DEC-003', title: 'Third' }),
        ]);
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1);
      } finally {
        stringifySpy.mockRestore();
      }
      expect(store.readIndex()).toHaveLength(3);
      expect(store.get('DEC-002')!.title).toBe('Second');
    });

    it('批量保存只读一次 index.json', () => {
      store.save(makeEntry({ id: 'DEC-001' }));

      const parseSpy = jest.spyOn(JSON, 'parse');
      try {
        store.saveAll([
          makeEntry({ id: 'DEC-002', title: 'Second' }),
          makeEntry({ id: 'DEC-003', title: 'Third' }),
        ]);
        expect(parseSpy).toHaveBeenCalledTimes(1);
      } finally {
        parseSpy.mockRestore();
      }
      expect(store.readIndex()).toHaveLength(3);
    });

    it('覆盖已存在同 id 条目，索引不产生重复', () => {
      store.save(makeEntry({ id: 'DEC-001', title: 'Old' }));

      store.saveAll([
        makeEntry({ id: 'DEC-001', title: 'New' }),
        makeEntry({ id: 'DEC-002' }),
      ]);

      expect(store.readIndex()).toHaveLength(2);
      expect(store.get('DEC-001')!.title).toBe('New');
    });

    it('批内同 id 后者覆盖前者', () => {
      store.saveAll([
        makeEntry({ id: 'DEC-001', title: 'First' }),
        makeEntry({ id: 'DEC-001', title: 'Last' }),
      ]);

      expect(store.readIndex()).toHaveLength(1);
      expect(store.get('DEC-001')!.title).toBe('Last');
    });

    it('空批零读写，不创建 index.json', () => {
      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        store.saveAll([]);
        expect(stringifySpy).not.toHaveBeenCalled();
      } finally {
        stringifySpy.mockRestore();
      }
      expect(fs.existsSync(path.join(tempDir, 'index.json'))).toBe(false);
    });

    it('saveAll 后 list() 立即可见（缓存指纹失效）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      expect(store.list()).toHaveLength(1); // 预热缓存

      store.saveAll([makeEntry({ id: 'DEC-002' }), makeEntry({ id: 'DEC-003' })]);

      expect(store.list().map(e => e.id)).toEqual(['DEC-001', 'DEC-002', 'DEC-003']);
    });
  });

  describe('applyAll 按 id 部分更新的批量出口（harness#134）', () => {
    it('K 条部分更新只重写一次 index.json', () => {
      store.saveAll([
        makeEntry({ id: 'DEC-001' }),
        makeEntry({ id: 'DEC-002', title: 'Second' }),
        makeEntry({ id: 'DEC-003', title: 'Third' }),
      ]);

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        store.applyAll([
          { id: 'DEC-001', partial: { maturity: 'archived' } },
          { id: 'DEC-002', partial: { maturity: 'draft' } },
          { id: 'DEC-003', partial: { tags: ['low_quality'] } },
        ]);
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1);
      } finally {
        stringifySpy.mockRestore();
      }
    });

    it('只改给到的字段，其余字段原样保留（与 update() 同语义）', () => {
      store.save(makeEntry({ id: 'DEC-001', title: 'Keep Me', contributors: ['a'], tags: ['t1'] }));

      store.applyAll([{ id: 'DEC-001', partial: { maturity: 'archived' } }]);

      const after = store.get('DEC-001')!;
      expect(after.maturity).toBe('archived');
      expect(after.title).toBe('Keep Me');
      expect(after.contributors).toEqual(['a']);
      expect(after.tags).toEqual(['t1']);
      expect(after.content).toBe('This is a test decision.');
    });

    it('id 不可被 partial 改写（与 update() 同语义）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.applyAll([{ id: 'DEC-001', partial: { id: 'HACKED' as never } }]);

      expect(store.get('DEC-001')!.id).toBe('DEC-001');
      expect(store.get('HACKED')).toBeUndefined();
      expect(store.readIndex().map(e => e.id)).toEqual(['DEC-001']);
    });

    it('未知 id 跳过：不写文件、索引不增项，其余条目照常落盘', () => {
      store.save(makeEntry({ id: 'DEC-001' }));

      store.applyAll([
        { id: 'GHOST', partial: { maturity: 'archived' } },
        { id: 'DEC-001', partial: { maturity: 'archived' } },
      ]);

      expect(fs.existsSync(path.join(tempDir, 'decision-GHOST.md'))).toBe(false);
      expect(store.readIndex().map(e => e.id)).toEqual(['DEC-001']);
      expect(store.get('DEC-001')!.maturity).toBe('archived');
    });

    it('批内同 id 多条：按顺序累积合并（后者不覆盖前者已改的字段）', () => {
      store.save(makeEntry({ id: 'DEC-001', tags: ['t1'] }));

      store.applyAll([
        { id: 'DEC-001', partial: { maturity: 'archived' } },
        { id: 'DEC-001', partial: { tags: ['t1', 'low_quality'] } },
      ]);

      const after = store.get('DEC-001')!;
      expect(after.maturity).toBe('archived');
      expect(after.tags).toEqual(['t1', 'low_quality']);
      expect(store.readIndex()).toHaveLength(1);
    });

    it('空批零读写，不创建 index.json', () => {
      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        store.applyAll([]);
        expect(stringifySpy).not.toHaveBeenCalled();
      } finally {
        stringifySpy.mockRestore();
      }
      expect(fs.existsSync(path.join(tempDir, 'index.json'))).toBe(false);
    });

    it('applyAll 后 list() 立即可见（缓存指纹失效）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      expect(store.list()).toHaveLength(1); // 预热缓存

      store.applyAll([{ id: 'DEC-001', partial: { maturity: 'archived' } }]);

      expect(store.list({ excludeArchived: false })[0].maturity).toBe('archived');
    });

    it('与逐条 update() 的落盘结果一致（只是少重写索引；generation 随 index 写次数递增，不比字节）', () => {
      const updates = [
        { id: 'DEC-001', partial: { maturity: 'archived' as const } },
        { id: 'DEC-002', partial: { tags: ['x'] } },
      ];
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002' }));
      for (const u of updates) store.update(u.id, u.partial);
      const perEntry = {
        md1: fs.readFileSync(path.join(tempDir, 'decision-DEC-001.md'), 'utf-8'),
        md2: fs.readFileSync(path.join(tempDir, 'decision-DEC-002.md'), 'utf-8'),
        indexEntries: JSON.parse(fs.readFileSync(path.join(tempDir, 'index.json'), 'utf-8')).entries,
      };

      const fresh = new KnowledgeStore({ baseDir: tempDir });
      fresh.save(makeEntry({ id: 'DEC-001' }));
      fresh.save(makeEntry({ id: 'DEC-002' }));
      fresh.applyAll(updates);
      expect({
        md1: fs.readFileSync(path.join(tempDir, 'decision-DEC-001.md'), 'utf-8'),
        md2: fs.readFileSync(path.join(tempDir, 'decision-DEC-002.md'), 'utf-8'),
        indexEntries: JSON.parse(fs.readFileSync(path.join(tempDir, 'index.json'), 'utf-8')).entries,
      }).toEqual(perEntry);
    });
  });

  describe('getConsumptionStats（harness#134：打分核心的 IO 归 store 供给）', () => {
    const statsPath = (): string => path.join(tempDir, '.consumption-stats.json');

    it('文件不存在 → undefined（未提供即无消费数据，不是 0 条记录）', () => {
      expect(store.getConsumptionStats()).toBeUndefined();
    });

    it('读出 dailyEvents 供 D6 打分', () => {
      fs.writeFileSync(
        statsPath(),
        JSON.stringify({ date: '2026-09-15', dailyEvents: 12, searchHits: 5 }),
        'utf-8'
      );
      expect(store.getConsumptionStats()).toEqual({ dailyEvents: 12 });
    });

    it('坏 JSON → 抛出（fail-fast：统计文件在场但损坏不装成「无统计」）', () => {
      fs.writeFileSync(statsPath(), 'NOT VALID JSON{{{', 'utf-8');
      expect(() => store.getConsumptionStats()).toThrow(SyntaxError);
    });

    it('缺 dailyEvents 字段 → 0（有文件但无该计数）', () => {
      fs.writeFileSync(statsPath(), JSON.stringify({ date: '2026-09-15' }), 'utf-8');
      expect(store.getConsumptionStats()).toEqual({ dailyEvents: 0 });
    });
  });

  describe('index tokenCount 元数据（D7）', () => {
    // 夹具纪律（回修）：每轮独立 mkdtemp + afterEach 清理，内层 let 遮蔽外层共享夹具
    let tempDir: string;
    let store: KnowledgeStore;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7-store-tokens-'));
      store = new KnowledgeStore({ baseDir: tempDir });
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const readRawIndex = (): Array<IndexEntry & { tokenCount?: number }> => {
      const doc = JSON.parse(fs.readFileSync(path.join(tempDir, 'index.json'), 'utf-8'));
      // v2 持久格式取 entries；旧数组格式（手工夹具）直接是数组
      return Array.isArray(doc) ? doc : doc.entries;
    };

    it('save 写入的 index 条目带 tokenCount = estimateTokens(content)+estimateTokens(title)（两次 ceil 口径）', () => {
      store.save(makeEntry({ id: 'DEC-001', title: 'Hi', content: '你好世界' }));
      const raw = readRawIndex();
      expect(raw[0].tokenCount).toBe(estimateTokens('你好世界') + estimateTokens('Hi'));
    });

    it('rebuildIndex 重建的 index 条目带 tokenCount', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      // 先剥成旧格式，rebuild 后必须恢复 tokenCount
      const raw = readRawIndex().map((e) => {
        const rest = { ...e };
        delete rest.tokenCount;
        return rest;
      });
      fs.writeFileSync(path.join(tempDir, 'index.json'), JSON.stringify(raw, null, 2), 'utf-8');
      store.rebuildIndex();
      const rebuilt = readRawIndex();
      expect(rebuilt[0].tokenCount).toBe(
        estimateTokens('This is a test decision.') + estimateTokens('Test Decision'),
      );
    });

    it('saveAll/applyAll 维护的 index 条目带 tokenCount', () => {
      store.saveAll([makeEntry({ id: 'DEC-001', title: 'Alpha', content: 'aaa' })]);
      store.applyAll([{ id: 'DEC-001', partial: { title: 'Beta', content: 'bbbbbbbb' } }]);
      const raw = readRawIndex();
      expect(raw).toHaveLength(1);
      expect(raw[0].tokenCount).toBe(estimateTokens('bbbbbbbb') + estimateTokens('Beta'));
    });
  });

  describe('旧格式 index 兼容提示（D7）', () => {
    // 夹具纪律（回修）：每轮独立 mkdtemp + afterEach 清理，内层 let 遮蔽外层共享夹具
    let tempDir: string;
    let store: KnowledgeStore;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7-store-hint-'));
      store = new KnowledgeStore({ baseDir: tempDir });
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const stripTokenCounts = (): void => {
      const indexPath = path.join(tempDir, 'index.json');
      const doc = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
      const entries = (Array.isArray(doc) ? doc : doc.entries).map((e: Record<string, unknown>) => {
        const rest = { ...e };
        delete rest.tokenCount;
        return rest;
      });
      // 写回时保留原形状（v2 对象保留 generation，数组则仍是数组）——提示判定只看 tokenCount 有无
      fs.writeFileSync(indexPath, JSON.stringify(Array.isArray(doc) ? entries : { ...doc, entries }, null, 2), 'utf-8');
    };

    it('缺 tokenCount 的旧 index：readIndex 经 console.error 打一行 rebuildIndex 提示', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      stripTokenCounts();

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        store.list();
        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy.mock.calls[0][0]).toMatch(/tokenCount/);
        expect(errorSpy.mock.calls[0][0]).toMatch(/rebuildIndex|knowledge index/);
      } finally {
        errorSpy.mockRestore();
      }
      // 读路径行为不变
      expect(store.list()).toHaveLength(1);
    });

    it('提示是实例级一次：同库新实例仍会提示一次', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      stripTokenCounts();

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        new KnowledgeStore({ baseDir: tempDir }).list();
        new KnowledgeStore({ baseDir: tempDir }).list();
        expect(errorSpy).toHaveBeenCalledTimes(2);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('新格式 index 零提示（不污染新索引路径）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        store.list();
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    });
  });

  describe('按需物化能力 materializeByIndex（D7）', () => {
    // 夹具纪律（回修）：每轮独立 mkdtemp + afterEach 清理，内层 let 遮蔽外层共享夹具
    let tempDir: string;
    let store: KnowledgeStore;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7-store-mat-'));
      store = new KnowledgeStore({ baseDir: tempDir });
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    // 经 KnowledgeStore 接口的可选成员访问：旧实现下编译通过、运行期 undefined 真红
    const materialize = (entries: import('../types').IndexEntry[]): import('../types').KnowledgeEntry[] => {
      const fn = (store as import('../store').KnowledgeStore).materializeByIndex;
      if (!fn) throw new Error('materializeByIndex 未实现');
      return fn.call(store, entries);
    };

    it('只物化给定 index 子集，内容与 get 一致', () => {
      store.save(makeEntry({ id: 'DEC-001', title: 'One' }));
      store.save(makeEntry({ id: 'DEC-002', title: 'Two' }));

      const subset = store.readIndex().filter(e => e.id === 'DEC-002');
      const materialized = materialize(subset);
      expect(materialized).toHaveLength(1);
      expect(materialized[0].id).toBe('DEC-002');
      expect(materialized[0].title).toBe('Two');
      expect(materialized[0].content).toBe(store.get('DEC-002')!.content);
    });

    it('索引在册但文件缺失：与 list 同一索引漂移错误（单一正本）', () => {
      store.save(makeEntry());
      const mdFiles = fs.readdirSync(tempDir).filter(f => f.endsWith('.md'));
      for (const f of mdFiles) fs.unlinkSync(path.join(tempDir, f));

      expect(() => materialize(store.readIndex())).toThrow('索引漂移');
      expect(() => materialize(store.readIndex())).toThrow(/rebuildIndex/);
    });
  });

  describe('frontmatter 收口（harness#89）', () => {
    const entryPath = (id: string): string => path.join(tempDir, `decision-${id}.md`);
    let errorSpy: jest.SpyInstance;

    beforeEach(() => {
      errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    it('load→save 往返字节稳定：已落盘条目不产生无意义 diff', () => {
      store.save(makeEntry({ id: 'FM-001' }));
      const before = fs.readFileSync(entryPath('FM-001'), 'utf-8');

      const loaded = store.get('FM-001')!;
      store.save(loaded);

      expect(fs.readFileSync(entryPath('FM-001'), 'utf-8')).toBe(before);
    });

    it('正文含 --- 分隔线的条目往返字节稳定，正文完整保留', () => {
      const body = '第一段\n\n---\n\n## 附录\n末行\n';
      store.save(makeEntry({ id: 'FM-002', content: body }));
      const before = fs.readFileSync(entryPath('FM-002'), 'utf-8');

      const loaded = store.get('FM-002')!;
      expect(loaded.content).toBe(body);
      store.save(loaded);

      expect(fs.readFileSync(entryPath('FM-002'), 'utf-8')).toBe(before);
    });

    it('未闭合 frontmatter：跳过条目并显式上报（不再静默丢，口径与 migration 同派）', () => {
      fs.writeFileSync(entryPath('FM-003'), '---\nid: FM-003\ntype: decision\n', 'utf-8');

      expect(store.get('FM-003')).toBeUndefined();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toMatch(/\[harness\].*unterminated/);
    });

    it('YAML 非法 frontmatter：跳过条目并显式上报', () => {
      fs.writeFileSync(entryPath('FM-004'), '---\nid: [1,\n---\n\nBody\n', 'utf-8');

      expect(store.get('FM-004')).toBeUndefined();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toMatch(/\[harness\].*invalid-yaml/);
    });

    it('空 meta：按无 frontmatter 处理（absent）——跳过且不上报', () => {
      fs.writeFileSync(entryPath('FM-005'), '---\n\n---\n\nBody\n', 'utf-8');

      expect(store.get('FM-005')).toBeUndefined();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('缺 frontmatter：合法的非条目文件——跳过且不上报', () => {
      fs.writeFileSync(entryPath('FM-006'), '# 只是普通 markdown\n\n正文\n', 'utf-8');

      expect(store.get('FM-006')).toBeUndefined();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });
});

describe('KnowledgeStore 路径构造收口（D6）', () => {
  // 夹具纪律：每轮独立 mkdtemp + afterEach 清理，不沿用顶层共享 tempDir
  let fixtureRoot: string;
  let baseDir: string;
  let store: KnowledgeStore;

  const makeEntry = (overrides?: Partial<KnowledgeEntry>): KnowledgeEntry => ({
    id: 'DEC-001',
    type: 'decision',
    title: 'Test Decision',
    content: 'content',
    maturity: 'draft',
    layer: 'project',
    created: '2026-05-01T00:00:00.000Z',
    lastReferenced: '',
    contributors: [],
    projects: ['p'],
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
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'd6-store-'));
    baseDir = path.join(fixtureRoot, 'knowledge');
    store = new KnowledgeStore({ baseDir });
  });

  afterEach(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });

  const writeSentinel = (): string => {
    const p = path.join(fixtureRoot, 'sentinel.md');
    fs.writeFileSync(p, 'SENTINEL', 'utf-8');
    return p;
  };

  const entryFiles = (): string[] =>
    fs.existsSync(baseDir) ? fs.readdirSync(baseDir).filter(f => f.endsWith('.md')) : [];

  describe('非法 id/type fail-fast（写入不做 basename 静默修正）', () => {
    it.each([
      ['空串', ''],
      ['点分量', '.'],
      ['父目录分量', '..'],
      ['路径分隔', 'a/b'],
      ['父目录穿越', '../../evil'],
      ['绝对路径', '/tmp/evil'],
      ['Windows 分隔', 'a\\b'],
      ['NUL 字符', 'a\0b'],
    ])('save 拒绝非法 id（%s）：抛错、零写入、哨兵不动', (_label, id) => {
      const sentinel = writeSentinel();
      expect(() => store.save(makeEntry({ id }))).toThrow(/id 值 .*非法/);
      expect(entryFiles()).toHaveLength(0);
      expect(fs.existsSync(path.join(baseDir, 'index.json'))).toBe(false);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('SENTINEL');
    });

    it.each([
      ['空串', ''],
      ['点分量', '.'],
      ['父目录分量', '..'],
      ['路径分隔', 'a/b'],
      ['Windows 分隔', 'a\\b'],
    ])('save 拒绝非法 type（%s）：抛错、零写入', (_label, type) => {
      writeSentinel();
      expect(() => store.save(makeEntry({ type: type as KnowledgeEntry['type'] })))
        .toThrow(/type 值 .*非法/);
      expect(entryFiles()).toHaveLength(0);
      expect(fs.existsSync(path.join(baseDir, 'index.json'))).toBe(false);
    });

    it('saveAll 批内含非法 id：整批拒写，不落成半个批次', () => {
      const sentinel = writeSentinel();
      expect(() => store.saveAll([
        makeEntry({ id: 'DEC-LEGIT', title: 'Legit' }),
        makeEntry({ id: '../../evil', title: 'Bad' }),
      ])).toThrow(/id 值 .*非法/);
      expect(entryFiles()).toHaveLength(0);
      expect(fs.existsSync(path.join(baseDir, 'index.json'))).toBe(false);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('SENTINEL');
    });

    it('update/delete 对非法查询 id fail-fast：不触碰任何条目文件', () => {
      store.save(makeEntry());
      const sentinel = writeSentinel();
      expect(() => store.update('../DEC-001', { title: 'x' })).toThrow(/id 值 .*非法/);
      expect(() => store.delete('../DEC-001')).toThrow(/id 值 .*非法/);
      expect(entryFiles()).toEqual(['decision-DEC-001.md']);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('SENTINEL');
    });
  });

  describe('index 非法 id/type 读取 fail-fast（含定位与修复提示）', () => {
    const indexEntry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      id: 'DEC-001',
      type: 'decision',
      title: 'T',
      maturity: 'draft',
      layer: 'project',
      tags: [],
      applicablePhases: [],
      lastReferenced: '',
      created: '2026-05-01T00:00:00.000Z',
      consumptionMode: 'reference',
      origin: 'agent',
      ...overrides,
    });

    const writeIndex = (entries: unknown[]): void => {
      fs.writeFileSync(path.join(baseDir, 'index.json'), JSON.stringify(entries, null, 2), 'utf-8');
    };

    it('readIndex 对非法 id 明确抛错：定位条目序号/字段/值 + rebuild 与手工修复提示', () => {
      writeSentinel();
      writeIndex([indexEntry({ id: '../../sentinel' })]);
      expect(() => store.readIndex()).toThrow(/index\.json 第 1 条目的 id 值 "\.\.\/\.\.\/sentinel" 非法/);
      expect(() => store.readIndex()).toThrow(/harness knowledge index（rebuildIndex）/);
      expect(() => store.readIndex()).toThrow(/手工修正 index\.json/);
    });

    it('错误定位到第 N 条目与 type 字段', () => {
      writeIndex([
        indexEntry(),
        indexEntry({ id: 'DEC-002', type: '..\\evil' }),
      ]);
      expect(() => store.readIndex()).toThrow(/index\.json 第 2 条目的 type 值 "\.\.\\\\evil" 非法/);
    });

    it.each([
      ['空串', ''],
      ['点分量', '.'],
      ['父目录分量', '..'],
      ['路径分隔', 'a/b'],
      ['父目录穿越', '../../sentinel'],
      ['Windows 分隔', 'a\\b'],
    ])('get/list/delete 经含非法 id（%s）的 index fail-fast 且哨兵不动', (_label, id) => {
      const sentinel = writeSentinel();
      writeIndex([indexEntry({ id })]);
      expect(() => store.get('DEC-001')).toThrow(/index\.json 第 1 条目的 id 值/);
      expect(() => store.list()).toThrow(/harness knowledge index（rebuildIndex）/);
      expect(() => store.delete('DEC-001')).toThrow(/index\.json 第 1 条目的 id 值/);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('SENTINEL');
      expect(entryFiles()).toHaveLength(0);
    });

    it('get/list/delete 经含非法 type 的 index fail-fast 且哨兵不动', () => {
      const sentinel = writeSentinel();
      writeIndex([indexEntry({ type: '../../sentinel' })]);
      expect(() => store.get('DEC-001')).toThrow(/index\.json 第 1 条目的 type 值/);
      expect(() => store.list()).toThrow(/index\.json 第 1 条目的 type 值/);
      expect(() => store.delete('DEC-001')).toThrow(/index\.json 第 1 条目的 type 值/);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('SENTINEL');
      expect(entryFiles()).toHaveLength(0);
    });
  });

  describe('统一路径构造正钉（合法条目，契约不收紧）', () => {
    it('index 驱动的 get/list/delete 与写入共用同一路径且都在 baseDir 内', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      const expected = path.join(baseDir, 'decision-DEC-001.md');
      expect(path.dirname(expected)).toBe(baseDir);
      expect(fs.existsSync(expected)).toBe(true);

      // 经 rebuildIndex 重建 index 后，读/列/删仍走同一 index 驱动路径
      store.rebuildIndex();
      expect(store.get('DEC-001')!.title).toBe('Test Decision');
      expect(store.list()).toHaveLength(1);

      expect(store.delete('DEC-001')).toBe(true);
      expect(fs.existsSync(expected)).toBe(false);
      expect(store.readIndex()).toHaveLength(0);
    });

    it('合法但未收紧的 id 字符（点号、空格）照常落盘、可读可删', () => {
      store.save(makeEntry({ id: 'DEC.001', title: 'Dots' }));
      store.save(makeEntry({ id: 'HAS SPACE', title: 'Space' }));
      expect(fs.existsSync(path.join(baseDir, 'decision-DEC.001.md'))).toBe(true);
      expect(fs.existsSync(path.join(baseDir, 'decision-HAS SPACE.md'))).toBe(true);
      expect(store.get('DEC.001')!.title).toBe('Dots');
      expect(store.get('HAS SPACE')!.title).toBe('Space');
      expect(store.delete('HAS SPACE')).toBe(true);
    });

    it('index fast path 精确构造：文件名与 index 精确匹配的条目可读可删', () => {
      fs.writeFileSync(
        path.join(baseDir, 'decision-HAND-001.md'),
        '---\nid: HAND-001\ntype: decision\n---\n\nhand body\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(baseDir, 'index.json'),
        JSON.stringify([{
          id: 'HAND-001', type: 'decision', title: 'Hand', maturity: 'draft', layer: 'project',
          tags: [], applicablePhases: [], lastReferenced: '', created: '2026-05-01T00:00:00.000Z',
          consumptionMode: 'reference', origin: 'agent',
        }], null, 2),
        'utf-8'
      );
      expect(store.get('HAND-001')).toBeDefined();
      expect(store.delete('HAND-001')).toBe(true);
      expect(fs.existsSync(path.join(baseDir, 'decision-HAND-001.md'))).toBe(false);
    });
  });
});

describe('applyAll 预载基线（D7，独立夹具）', () => {
  // 夹具纪律：从共享 tempDir 的 harness#134 块移出，每轮独立 mkdtemp + afterEach 清理
  let tempDir: string;
  let store: KnowledgeStore;

  const makeEntry = (overrides?: Partial<KnowledgeEntry>): KnowledgeEntry => ({
    id: 'DEC-001',
    type: 'decision',
    title: 'Test Decision',
    content: 'This is a test decision.',
    maturity: 'draft',
    layer: 'project',
    created: '2026-05-01T00:00:00.000Z',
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7-store-bases-'));
    store = new KnowledgeStore({ baseDir: tempDir });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('D7 预载基线：applyAll 带 bases 时不 get 预载条目，落盘结果与取盘一致', () => {
    store.save(makeEntry({ id: 'DEC-001', title: 'Keep', contributors: ['a'] }));
    const base = store.get('DEC-001')!;

    const getSpy = jest.spyOn(store, 'get');
    try {
      // 宽松函数类型：旧实现下多余实参被忽略 → get 照常调用 → 行为真红
      (store.applyAll as (u: unknown[], bases?: ReadonlyMap<string, KnowledgeEntry>) => void)(
        [{ id: 'DEC-001', partial: { maturity: 'archived' } }],
        new Map([['DEC-001', base]]),
      );
      expect(getSpy).not.toHaveBeenCalled();
    } finally {
      getSpy.mockRestore();
    }

    const after = store.get('DEC-001')!;
    expect(after.maturity).toBe('archived');
    expect(after.title).toBe('Keep');
    expect(after.contributors).toEqual(['a']);
  });

  it('D7 预载基线缺项时回退 get（部分预载安全）', () => {
    store.save(makeEntry({ id: 'DEC-001' }));
    store.save(makeEntry({ id: 'DEC-002', title: 'Two' }));

    (store.applyAll as (u: unknown[], bases?: ReadonlyMap<string, KnowledgeEntry>) => void)(
      [
        { id: 'DEC-001', partial: { maturity: 'archived' } },
        { id: 'DEC-002', partial: { maturity: 'archived' } },
      ],
      new Map([['DEC-001', store.get('DEC-001')!]]),
    );

    expect(store.get('DEC-001')!.maturity).toBe('archived');
    expect(store.get('DEC-002')!.maturity).toBe('archived');
  });
});
