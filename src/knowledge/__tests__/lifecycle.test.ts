/**
 * KnowledgeLifecycle 测试
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { FileKnowledgeStore as KnowledgeStore } from '../store';
import { KnowledgeLifecycle } from '../lifecycle';
import type { KnowledgeEntry } from '../types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('KnowledgeLifecycle', () => {
  let tempDir: string;
  let store: KnowledgeStore;
  let lifecycle: KnowledgeLifecycle;

  const makeEntry = (overrides?: Partial<KnowledgeEntry>): KnowledgeEntry => ({
    id: 'DEC-001',
    type: 'decision',
    title: 'Test Decision',
    content: 'Content.',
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

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-test-lifecycle-'));
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  beforeEach(() => {
    const files = fs.readdirSync(tempDir);
    for (const f of files) {
      fs.unlinkSync(path.join(tempDir, f));
    }
    store = new KnowledgeStore({ baseDir: tempDir });
    lifecycle = new KnowledgeLifecycle(store);
  });

  describe('recordReference', () => {
    it('should update lastReferenced', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001');
      const entry = store.get('DEC-001');
      expect(entry!.lastReferenced).toBeTruthy();
    });

    it('should add contributor', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice');
      const entry = store.get('DEC-001');
      expect(entry!.contributors).toContain('alice');
    });

    it('should not duplicate contributor', () => {
      store.save(makeEntry({ contributors: ['alice'] }));
      lifecycle.recordReference('DEC-001', 'alice');
      const entry = store.get('DEC-001');
      expect(entry!.contributors).toEqual(['alice']);
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.recordReference('NON-EXISTENT')).toBeUndefined();
    });
  });

  describe('recordReference with execution result', () => {
    it('should record success execution result', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice', true);
      const entry = store.get('DEC-001');
      expect(entry!.executionResults).toHaveLength(1);
      expect(entry!.executionResults[0].success).toBe(true);
      expect(entry!.executionResults[0].contributor).toBe('alice');
    });

    it('should record failure execution result', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'bob', false);
      const entry = store.get('DEC-001');
      expect(entry!.executionResults).toHaveLength(1);
      expect(entry!.executionResults[0].success).toBe(false);
    });

    it('should not record execution result when success is undefined', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice');
      const entry = store.get('DEC-001');
      expect(entry!.executionResults).toHaveLength(0);
    });

    it('should record execution result even on same-day dedup', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice', true);
      lifecycle.recordReference('DEC-001', 'alice', false); // same day, but different result
      const entry = store.get('DEC-001');
      expect(entry!.referencedBy).toHaveLength(1); // deduped
      expect(entry!.executionResults).toHaveLength(2); // both recorded
    });
  });

  describe('getExecutionSuccessRate', () => {
    it('should return undefined when no execution data', () => {
      store.save(makeEntry());
      expect(lifecycle.getExecutionSuccessRate('DEC-001')).toBeUndefined();
    });

    it('should compute success rate correctly', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'a', true);
      lifecycle.recordReference('DEC-001', 'b', true);
      lifecycle.recordReference('DEC-001', 'c', false);
      const rate = lifecycle.getExecutionSuccessRate('DEC-001');
      expect(rate).toBeDefined();
      expect(rate!.total).toBe(3);
      expect(rate!.rate).toBeCloseTo(2 / 3);
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.getExecutionSuccessRate('NON-EXISTENT')).toBeUndefined();
    });
  });

  describe('getHumanSuccessRate', () => {
    it('should return undefined when no execution data', () => {
      store.save(makeEntry());
      expect(lifecycle.getHumanSuccessRate('DEC-001')).toBeUndefined();
    });

    it('should return undefined when no human-sourced results', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'auto-bot', true, 'auto');
      lifecycle.recordReference('DEC-001', 'auto-bot', true, 'auto');
      expect(lifecycle.getHumanSuccessRate('DEC-001')).toBeUndefined();
    });

    it('should compute human-only success rate', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice', true, 'human');
      lifecycle.recordReference('DEC-001', 'bob', true, 'human');
      lifecycle.recordReference('DEC-001', 'auto-bot', true, 'auto');
      lifecycle.recordReference('DEC-001', 'charlie', false, 'human');
      const rate = lifecycle.getHumanSuccessRate('DEC-001');
      expect(rate).toBeDefined();
      expect(rate!.total).toBe(3); // 3 human results
      expect(rate!.rate).toBeCloseTo(2 / 3); // 2 success out of 3 human
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.getHumanSuccessRate('NON-EXISTENT')).toBeUndefined();
    });
  });

  describe('recordReference with source', () => {
    it('should store source in execution result', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice', true, 'human');
      const entry = store.get('DEC-001');
      expect(entry!.executionResults[0].source).toBe('human');
    });

    it('should default source to undefined when not provided', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice', true);
      const entry = store.get('DEC-001');
      expect(entry!.executionResults[0].source).toBeUndefined();
    });

    it('should auto-detect source for auto- prefixed contributors', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'auto-deploy', true);
      const entry = store.get('DEC-001');
      expect(entry!.executionResults[0].source).toBe('auto');
    });
  });

  describe('onReference callback', () => {
    it('should fire callback on recordReference()', () => {
      store.save(makeEntry());
      const events: any[] = [];
      lifecycle.onReference((event) => events.push(event));

      lifecycle.recordReference('DEC-001', 'alice');

      expect(events).toHaveLength(1);
      expect(events[0].entryId).toBe('DEC-001');
      expect(events[0].contributor).toBe('alice');
      expect(events[0].timestamp).toBeDefined();
    });

    it('should fire multiple callbacks', () => {
      store.save(makeEntry());
      const events1: any[] = [];
      const events2: any[] = [];
      lifecycle.onReference((event) => events1.push(event));
      lifecycle.onReference((event) => events2.push(event));

      lifecycle.recordReference('DEC-001', 'bob');

      expect(events1).toHaveLength(1);
      expect(events2).toHaveLength(1);
    });

    it('should not fire callback on same-day dedup', () => {
      store.save(makeEntry());
      const events: any[] = [];
      lifecycle.onReference((event) => events.push(event));

      lifecycle.recordReference('DEC-001', 'alice');
      lifecycle.recordReference('DEC-001', 'alice'); // same day dedup

      expect(events).toHaveLength(1); // only first call fires
    });

    it('should not fire callback for non-existent entry', () => {
      const events: any[] = [];
      lifecycle.onReference((event) => events.push(event));

      lifecycle.recordReference('NONEXISTENT', 'alice');

      expect(events).toHaveLength(0);
    });
  });

  describe('recordReference same-day dedup (B4)', () => {
    it('should skip file write when same contributor references on same day', () => {
      store.save(makeEntry());
      const result1 = lifecycle.recordReference('DEC-001', 'alice');
      expect(result1).toBeDefined();
      expect(result1!.referencedBy).toHaveLength(1);

      // Second call same day, same contributor — should return entry unchanged
      const result2 = lifecycle.recordReference('DEC-001', 'alice');
      expect(result2).toBeDefined();
      expect(result2!.referencedBy).toHaveLength(1); // no new refKey added
      expect(result2!.lastReferenced).toBe(result1!.lastReferenced); // unchanged
    });

    it('should add ref for different contributor on same day', () => {
      store.save(makeEntry());
      lifecycle.recordReference('DEC-001', 'alice');
      const result = lifecycle.recordReference('DEC-001', 'bob');
      expect(result!.referencedBy).toHaveLength(2);
    });
  });

  describe('referencedBy cap at 20 (B4)', () => {
    it('should cap referencedBy at MAX_REFERENCED_BY (20)', () => {
      // Pre-fill with 19 referencedBy entries
      const refs = Array.from({ length: 19 }, (_, i) => `user-${i}:2026-05-${String(i + 1).padStart(2, '0')}`);
      store.save(makeEntry({ referencedBy: refs }));

      // Add a new unique ref
      const result = lifecycle.recordReference('DEC-001', 'new-user');
      expect(result!.referencedBy).toHaveLength(20);
      expect(result!.referencedBy[19]).toMatch(/^new-user:/);
    });

    it('should drop oldest refs when exceeding cap', () => {
      // Pre-fill with 25 referencedBy entries
      const refs = Array.from({ length: 25 }, (_, i) => `user-${i}:2026-05-${String(i + 1).padStart(2, '0')}`);
      store.save(makeEntry({ referencedBy: refs }));

      // Add a new unique ref — total would be 26, should cap to 20
      const result = lifecycle.recordReference('DEC-001', 'brand-new');
      expect(result!.referencedBy).toHaveLength(20);
      // Should have dropped the 6 oldest (indices 0-5)
      expect(result!.referencedBy[0]).toBe('user-6:2026-05-07');
    });
  });

  describe('recordReferences（P1.3 批量形）', () => {
    it('N 条引用一次 applyAll 落盘：只重写一次 index.json', () => {
      for (const id of ['DEC-001', 'DEC-002', 'DEC-003']) {
        store.save(makeEntry({ id, title: id }));
      }

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        lifecycle.recordReferences(['DEC-001', 'DEC-002', 'DEC-003'], 'alice');
        // 只数 index 重写（缩进 2 的三参 stringify；锁文件与 journal 是单参，ADR-0043 新增）
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1);
      } finally {
        stringifySpy.mockRestore();
      }

      for (const id of ['DEC-001', 'DEC-002', 'DEC-003']) {
        const entry = store.get(id)!;
        expect(entry.referencedBy).toHaveLength(1);
        expect(entry.referencedBy[0]).toMatch(/^alice:/);
        expect(entry.lastReferenced).not.toBe('');
        expect(entry.contributors).toEqual(['alice']);
      }
    });

    it('空批与全未知 id 零读写', () => {
      store.save(makeEntry());
      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        lifecycle.recordReferences([], 'alice');
        lifecycle.recordReferences(['NOPE-001', 'NOPE-002'], 'alice');
        expect(stringifySpy).toHaveBeenCalledTimes(0);
      } finally {
        stringifySpy.mockRestore();
      }
      expect(store.get('DEC-001')!.referencedBy).toHaveLength(0);
    });

    it('同日同贡献者去重：二次批量调用零写入且不触发回调', () => {
      store.save(makeEntry());
      const events: string[] = [];
      lifecycle.onReference(e => events.push(e.entryId));

      lifecycle.recordReferences(['DEC-001'], 'alice');
      expect(events).toEqual(['DEC-001']);

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        lifecycle.recordReferences(['DEC-001'], 'alice');
        expect(stringifySpy).toHaveBeenCalledTimes(0);
      } finally {
        stringifySpy.mockRestore();
      }
      expect(events).toEqual(['DEC-001']); // 去重跳过不补触发
      expect(store.get('DEC-001')!.referencedBy).toHaveLength(1);
    });

    it('去重批次带 success 时仍补记 executionResults（与逐条版一致）', () => {
      store.save(makeEntry());
      lifecycle.recordReferences(['DEC-001'], 'alice');

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        lifecycle.recordReferences(['DEC-001'], 'alice', true);
        // 只数 index 重写（缩进 2 的三参 stringify；锁文件与 journal 是单参，ADR-0043 新增）
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1); // 真有一次落盘，非空跑
      } finally {
        stringifySpy.mockRestore();
      }

      const entry = store.get('DEC-001')!;
      expect(entry.referencedBy).toHaveLength(1); // 引用键不重复
      expect(entry.executionResults).toHaveLength(1);
      expect(entry.executionResults[0]).toMatchObject({ contributor: 'alice', success: true });
    });

    it('带 success 的新引用逐条触发回调（contributor 缺省 unknown）', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002' }));
      const events: Array<{ entryId: string; success?: boolean }> = [];
      lifecycle.onReference(e => events.push({ entryId: e.entryId, success: e.success }));

      lifecycle.recordReferences(['DEC-001', 'DEC-002'], undefined, false);
      expect(events).toEqual([
        { entryId: 'DEC-001', success: false },
        { entryId: 'DEC-002', success: false },
      ]);
    });

    it('回调在批量落盘成功后触发：回调执行时 store.get 已可见本次引用', () => {
      store.save(makeEntry());
      const observed: Array<{ refCount: number; lastReferenced: string }> = [];
      lifecycle.onReference(e => {
        const entry = store.get(e.entryId)!;
        observed.push({ refCount: entry.referencedBy.length, lastReferenced: entry.lastReferenced });
      });

      lifecycle.recordReferences(['DEC-001'], 'alice');

      expect(observed).toEqual([{ refCount: 1, lastReferenced: expect.any(String) }]);
      expect(observed[0].lastReferenced).not.toBe('');
    });

    it('applyAll 抛错：回调不触发、异常向外抛（由调用方 fail-open 兜底）', () => {
      store.save(makeEntry());
      const events: string[] = [];
      lifecycle.onReference(e => events.push(e.entryId));

      const applyAllSpy = jest.spyOn(store, 'applyAll').mockImplementation(() => {
        throw new Error('disk full');
      });
      try {
        expect(() => lifecycle.recordReferences(['DEC-001'], 'alice')).toThrow('disk full');
      } finally {
        applyAllSpy.mockRestore();
      }
      expect(events).toEqual([]); // 未持久化成功，回调一条都不许触发
    });

    it('批内同 id 重复只记账一次（与逐条循环结果一致）', () => {
      store.save(makeEntry());
      lifecycle.recordReferences(['DEC-001', 'DEC-001', 'DEC-001'], 'alice');
      const entry = store.get('DEC-001')!;
      expect(entry.referencedBy).toHaveLength(1);
      expect(entry.contributors).toEqual(['alice']);
    });
  });

  describe('recordReferences 引用复用（D7 preloaded）', () => {
    // 夹具纪律（回修）：每轮独立 mkdtemp + afterEach 清理，内层 let 遮蔽外层共享夹具
    let tempDir: string;
    let store: KnowledgeStore;
    let lifecycle: KnowledgeLifecycle;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7-lifecycle-preload-'));
      store = new KnowledgeStore({ baseDir: tempDir });
      lifecycle = new KnowledgeLifecycle(store);
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    // 宽松函数类型：旧实现下编译通过、多余实参被忽略 → get 照常调用 → 行为真红
    const recordRefs = (
      ids: string[],
      contributor?: string,
      success?: boolean,
      preloaded?: ReadonlyMap<string, KnowledgeEntry>,
    ): void => {
      (lifecycle.recordReferences as (...args: unknown[]) => void)(
        ids, contributor, success, undefined, preloaded);
    };

    it('preloaded 全链路零 store.get：lifecycle 不再取盘、applyAll 用预载基线，记账语义与取盘一致', () => {
      store.save(makeEntry({ id: 'DEC-001' }));
      store.save(makeEntry({ id: 'DEC-002' }));
      const preloaded = new Map([
        ['DEC-001', store.get('DEC-001')!],
        ['DEC-002', store.get('DEC-002')!],
      ]);

      const getSpy = jest.spyOn(store, 'get');
      try {
        recordRefs(['DEC-001', 'DEC-002'], 'alice', true, preloaded);
        expect(getSpy).not.toHaveBeenCalled();
      } finally {
        getSpy.mockRestore();
      }

      for (const id of ['DEC-001', 'DEC-002']) {
        const entry = store.get(id)!;
        expect(entry.referencedBy).toHaveLength(1);
        expect(entry.referencedBy[0]).toMatch(/^alice:/);
        expect(entry.contributors).toEqual(['alice']);
        expect(entry.executionResults).toHaveLength(1);
        expect(entry.executionResults[0]).toMatchObject({ contributor: 'alice', success: true });
      }
    });

    it('preloaded 未覆盖的未知 id 仍跳过（原四参公共调用兼容）', () => {
      store.save(makeEntry());
      const preloaded = new Map([['DEC-001', store.get('DEC-001')!]]);

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        recordRefs(['DEC-001', 'GHOST-001'], 'alice', undefined, preloaded);
        // 只有 DEC-001 一条真更新落盘
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1);
      } finally {
        stringifySpy.mockRestore();
      }
      expect(store.get('DEC-001')!.referencedBy).toHaveLength(1);
    });

    it('preloaded 条目带当日 refKey 仍走去重：零写入、去重带 success 补记 executionResults', () => {
      store.save(makeEntry());
      lifecycle.recordReferences(['DEC-001'], 'alice');
      const entry = store.get('DEC-001')!;
      expect(entry.referencedBy).toHaveLength(1);

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        recordRefs(['DEC-001'], 'alice', true, new Map([['DEC-001', store.get('DEC-001')!]]));
        // 只数 index 重写（缩进 2 的三参 stringify；锁文件与 journal 是单参，ADR-0043 新增）
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1); // 真有一次落盘（补记），非空跑
      } finally {
        stringifySpy.mockRestore();
      }
      const after = store.get('DEC-001')!;
      expect(after.referencedBy).toHaveLength(1); // 引用键不重复
      expect(after.executionResults).toHaveLength(1);
    });

    it('回调不早于持久化成功：preloaded 路径回调执行时 store.get 已可见本次引用', () => {
      store.save(makeEntry());
      const observed: Array<{ refCount: number }> = [];
      lifecycle.onReference(e => {
        observed.push({ refCount: store.get(e.entryId)!.referencedBy.length });
      });

      recordRefs(['DEC-001'], 'alice', undefined, new Map([['DEC-001', store.get('DEC-001')!]]));

      expect(observed).toEqual([{ refCount: 1 }]);
    });
  });

  describe('checkPromotion', () => {
    it('should promote draft to verified when referenced', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '2026-05-01', content: 'a'.repeat(60) }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('verified');
    });

    it('should NOT promote draft with content < 50 chars', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '2026-05-01', content: 'short' }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should promote draft with exactly 50 chars content', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '2026-05-01', content: 'a'.repeat(50) }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('verified');
    });

    it('should not promote unreferenced draft', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '' }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should promote verified to proven when criteria met', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        contributors: ['a', 'b', 'c'],
        projects: ['p1', 'p2'],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven');
    });

    it('should not promote verified without enough contributors', () => {
      store.save(makeEntry({
        maturity: 'verified',
        contributors: ['a'],
        projects: ['p1', 'p2'],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should not promote verified without enough projects', () => {
      store.save(makeEntry({
        maturity: 'verified',
        contributors: ['a', 'b', 'c'],
        projects: ['p1'],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });
  });

  describe('checkEntryDecay', () => {
    it('should decay proven after 12 months', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 13);
      store.save(makeEntry({
        maturity: 'proven',
        lastReferenced: oldDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('verified');
    });

    it('should not decay proven within 12 months', () => {
      const recentDate = new Date();
      recentDate.setMonth(recentDate.getMonth() - 6);
      store.save(makeEntry({
        maturity: 'proven',
        lastReferenced: recentDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBeUndefined();
    });

    it('should decay verified after 6 months', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 7);
      store.save(makeEntry({
        maturity: 'verified',
        lastReferenced: oldDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('draft');
    });

    it('should decay draft after 3 months', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 4);
      store.save(makeEntry({
        maturity: 'draft',
        lastReferenced: oldDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('archived');
    });
  });

  describe('runDecayCycle', () => {
    it('should apply decay to all eligible entries', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 13);
      store.save(makeEntry({ id: 'DEC-001', maturity: 'proven', lastReferenced: oldDate.toISOString() }));
      const recentDate = new Date();
      recentDate.setMonth(recentDate.getMonth() - 1);
      // DEC-002 不应 decay：lastReferenced 必须相对当前时间（硬编码日期会随时间越过阈值，2026-08 已爆雷）
      store.save(makeEntry({ id: 'DEC-002', maturity: 'draft', lastReferenced: recentDate.toISOString() }));

      const changes = lifecycle.runDecayCycle();
      expect(changes).toHaveLength(1);
      expect(changes[0].entryId).toBe('DEC-001');
      expect(changes[0].from).toBe('proven');
      expect(changes[0].to).toBe('verified');
    });

    it('一次 cycle 的 K 条衰减只重写一次 index.json（harness#134 走 applyAll）', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 4);
      for (const id of ['DEC-001', 'DEC-002', 'DEC-003']) {
        store.save(makeEntry({ id, maturity: 'draft', lastReferenced: oldDate.toISOString() }));
      }

      const stringifySpy = jest.spyOn(JSON, 'stringify');
      try {
        const changes = lifecycle.runDecayCycle();
        // 正对照：3 条真衰减，否则「1 次重写」是空跑出来的
        expect(changes.map(c => c.entryId)).toEqual(['DEC-001', 'DEC-002', 'DEC-003']);
        // 只数 index 重写（缩进 2 的三参 stringify；锁文件与 journal 是单参，ADR-0043 新增）
        expect(stringifySpy.mock.calls.filter(args => args[2] === 2)).toHaveLength(1);
      } finally {
        stringifySpy.mockRestore();
      }
      for (const id of ['DEC-001', 'DEC-002', 'DEC-003']) {
        expect(store.get(id)!.maturity).toBe('archived');
      }
    });
  });

  describe('tryPromote', () => {
    it('should promote eligible entry', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '2026-05-01', content: 'a'.repeat(60) }));
      const change = lifecycle.tryPromote('DEC-001');
      expect(change).toBeDefined();
      expect(change!.from).toBe('draft');
      expect(change!.to).toBe('verified');

      const entry = store.get('DEC-001');
      expect(entry!.maturity).toBe('verified');
    });

    it('should return undefined for non-eligible entry', () => {
      store.save(makeEntry({ maturity: 'draft', lastReferenced: '' }));
      expect(lifecycle.tryPromote('DEC-001')).toBeUndefined();
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.tryPromote('NON-EXISTENT')).toBeUndefined();
    });
  });

  describe('checkPromotion edge cases', () => {
    it('should return undefined for proven entry', () => {
      store.save(makeEntry({ maturity: 'proven', lastReferenced: '2026-05-01' }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should return undefined for archived entry', () => {
      store.save(makeEntry({ maturity: 'archived' }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.checkPromotion('NON-EXISTENT')).toBeUndefined();
    });

    // RC2: test ID exclusion
    it('should NOT promote draft with test-* ID', () => {
      store.save(makeEntry({ id: 'test-search-123', maturity: 'draft', lastReferenced: '2026-05-01', content: 'a'.repeat(60) }));
      expect(lifecycle.checkPromotion('test-search-123')).toBeUndefined();
    });

    it('should NOT promote draft with inj-test-* ID', () => {
      store.save(makeEntry({ id: 'inj-test-123', maturity: 'draft', lastReferenced: '2026-05-01', content: 'a'.repeat(60) }));
      expect(lifecycle.checkPromotion('inj-test-123')).toBeUndefined();
    });

    // RC2: verified→proven content quality gate
    it('should NOT promote verified to proven with content < 100 chars', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'short content',
        contributors: ['a', 'b', 'c'],
        projects: ['p1', 'p2'],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should promote verified to proven with content >= 100 chars', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        contributors: ['a', 'b', 'c'],
        projects: ['p1', 'p2'],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven');
    });

    it('should NOT promote verified via Path B with content < 100 chars', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'short',
        referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03'],
        sourceReferences: [
          { workflow: 'pattern:monitor', timestamp: '2026-05-01' },
          { workflow: 'pattern:triage', timestamp: '2026-05-02' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    // Path C: execution success rate promotion
    it('should promote verified to proven via execution success rate >= 80%', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
          { contributor: 'c', success: true, timestamp: '2026-05-03' },
          { contributor: 'd', success: true, timestamp: '2026-05-04' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven'); // 4/4 = 100%
    });

    it('should promote verified to proven with exactly 80% success rate', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
          { contributor: 'c', success: true, timestamp: '2026-05-03' },
          { contributor: 'd', success: true, timestamp: '2026-05-04' },
          { contributor: 'e', success: false, timestamp: '2026-05-05' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven'); // 4/5 = 80%
    });

    it('should NOT promote verified with execution success rate just below 80%', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
          { contributor: 'c', success: true, timestamp: '2026-05-03' },
          { contributor: 'd', success: false, timestamp: '2026-05-04' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined(); // 3/4 = 75%
    });

    it('should NOT promote verified with execution success rate < 80%', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: false, timestamp: '2026-05-02' },
          { contributor: 'c', success: false, timestamp: '2026-05-03' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined(); // 1/3 = 33%
    });

    it('should NOT promote verified with < 3 execution results', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined(); // only 2 results
    });

    it('should NOT promote verified via Path C with content < 100 chars', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'short',
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
          { contributor: 'c', success: true, timestamp: '2026-05-03' },
        ],
      }));
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined(); // content gate blocks
    });

    // Path C: human source preference
    it('should promote verified via human success rate when mixed with auto', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'alice', success: true, timestamp: '2026-05-01', source: 'human' },
          { contributor: 'bob', success: true, timestamp: '2026-05-02', source: 'human' },
          { contributor: 'charlie', success: true, timestamp: '2026-05-03', source: 'human' },
          { contributor: 'auto-bot', success: false, timestamp: '2026-05-04', source: 'auto' },
        ],
      }));
      // Human rate: 3/3 = 100%, auto fails but human succeeds → promote
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven');
    });

    it('should NOT promote when human rate < 80% even if overall rate >= 80%', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'alice', success: false, timestamp: '2026-05-01', source: 'human' },
          { contributor: 'bob', success: false, timestamp: '2026-05-02', source: 'human' },
          { contributor: 'charlie', success: true, timestamp: '2026-05-03', source: 'human' },
          { contributor: 'auto-1', success: true, timestamp: '2026-05-04', source: 'auto' },
          { contributor: 'auto-2', success: true, timestamp: '2026-05-05', source: 'auto' },
          { contributor: 'auto-3', success: true, timestamp: '2026-05-06', source: 'auto' },
        ],
      }));
      // Human rate: 1/3 = 33%, overall: 4/6 = 67% — neither meets threshold
      expect(lifecycle.checkPromotion('DEC-001')).toBeUndefined();
    });

    it('should fall back to overall rate when no human results', () => {
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        executionResults: [
          { contributor: 'auto-1', success: true, timestamp: '2026-05-01', source: 'auto' },
          { contributor: 'auto-2', success: true, timestamp: '2026-05-02', source: 'auto' },
          { contributor: 'auto-3', success: true, timestamp: '2026-05-03', source: 'auto' },
          { contributor: 'auto-4', success: true, timestamp: '2026-05-04', source: 'auto' },
        ],
      }));
      // No human results → fall back to overall: 4/4 = 100%
      expect(lifecycle.checkPromotion('DEC-001')).toBe('proven');
    });
  });

  describe('checkEntryDecay edge cases', () => {
    it('should not decay verified within threshold', () => {
      const recentDate = new Date();
      recentDate.setMonth(recentDate.getMonth() - 3);
      store.save(makeEntry({
        maturity: 'verified',
        lastReferenced: recentDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBeUndefined();
    });

    it('should return undefined for archived entry', () => {
      store.save(makeEntry({ maturity: 'archived' }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBeUndefined();
    });

    it('should return undefined for non-existent entry', () => {
      expect(lifecycle.checkEntryDecay('NON-EXISTENT')).toBeUndefined();
    });

    it('should use created date when lastReferenced is empty', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 13);
      store.save(makeEntry({
        maturity: 'proven',
        lastReferenced: '',
        created: oldDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('verified');
    });
  });

  // ── decayAt hard expiry ────────────────────────────────────

  describe('decayAt hard expiry', () => {
    it('should archive entry when decayAt is in the past', () => {
      store.save(makeEntry({
        maturity: 'proven',
        decayAt: '2026-01-01T00:00:00.000Z',
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('archived');
    });

    it('should NOT archive entry when decayAt is in the future', () => {
      const future = new Date();
      future.setFullYear(future.getFullYear() + 1);
      store.save(makeEntry({
        maturity: 'proven',
        decayAt: future.toISOString(),
        lastReferenced: new Date().toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBeUndefined();
    });

    it('should take precedence over mode-specific decay', () => {
      // proven entry with decayAt in the past should go straight to archived
      // even though proven→verified takes 12 months normally
      store.save(makeEntry({
        maturity: 'proven',
        decayAt: '2026-01-01T00:00:00.000Z',
        lastReferenced: new Date().toISOString(), // recent
      }));
      expect(lifecycle.checkEntryDecay('DEC-001')).toBe('archived');
    });
  });

  // ── rule lifecycle ─────────────────────────────────────────

  describe('rule lifecycle', () => {
    it('should promote draft→active with 1 success execution', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'draft',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: true, timestamp: '2026-05-01T00:00:00.000Z', source: 'human' },
        ],
      }));
      expect(lifecycle.checkPromotion('RULE-001')).toBe('active');
    });

    it('should NOT promote draft→active with 0 executions', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'draft',
        content: 'API port must be 13101',
        executionResults: [],
      }));
      expect(lifecycle.checkPromotion('RULE-001')).toBeUndefined();
    });

    it('should NOT promote draft→active with failure execution', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'draft',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: false, timestamp: '2026-05-01T00:00:00.000Z', source: 'human' },
        ],
      }));
      expect(lifecycle.checkPromotion('RULE-001')).toBeUndefined();
    });

    it('should decay active→deprecated when fail rate >= 50% with 3+ results', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'active',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: false, timestamp: '2026-05-01T00:00:00.000Z' },
          { contributor: 'bob', success: false, timestamp: '2026-05-02T00:00:00.000Z' },
          { contributor: 'charlie', success: true, timestamp: '2026-05-03T00:00:00.000Z' },
        ],
      }));
      expect(lifecycle.checkEntryDecay('RULE-001')).toBe('deprecated');
    });

    it('边界钉：成功率恰 0.5（失败率恰 50%）即降级（harness#161 修边界差一）', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'active',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: true, timestamp: '2026-05-01T00:00:00.000Z' },
          { contributor: 'bob', success: false, timestamp: '2026-05-02T00:00:00.000Z' },
          { contributor: 'charlie', success: true, timestamp: '2026-05-03T00:00:00.000Z' },
          { contributor: 'dave', success: false, timestamp: '2026-05-04T00:00:00.000Z' },
        ],
      }));
      expect(lifecycle.checkEntryDecay('RULE-001')).toBe('deprecated');
    });

    it('成功率略高于 0.5（3 成 2 败）不降级', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'active',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: true, timestamp: '2026-05-01T00:00:00.000Z' },
          { contributor: 'bob', success: true, timestamp: '2026-05-02T00:00:00.000Z' },
          { contributor: 'charlie', success: true, timestamp: '2026-05-03T00:00:00.000Z' },
          { contributor: 'dave', success: false, timestamp: '2026-05-04T00:00:00.000Z' },
          { contributor: 'erin', success: false, timestamp: '2026-05-05T00:00:00.000Z' },
        ],
      }));
      expect(lifecycle.checkEntryDecay('RULE-001')).toBeUndefined();
    });

    it('should NOT decay active→deprecated when fail rate < 50%', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'active',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: true, timestamp: '2026-05-01T00:00:00.000Z' },
          { contributor: 'bob', success: true, timestamp: '2026-05-02T00:00:00.000Z' },
          { contributor: 'charlie', success: false, timestamp: '2026-05-03T00:00:00.000Z' },
        ],
      }));
      expect(lifecycle.checkEntryDecay('RULE-001')).toBeUndefined();
    });

    it('should NOT decay active with < 3 results', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'active',
        content: 'API port must be 13101',
        executionResults: [
          { contributor: 'alice', success: false, timestamp: '2026-05-01T00:00:00.000Z' },
        ],
      }));
      expect(lifecycle.checkEntryDecay('RULE-001')).toBeUndefined();
    });

    it('should NOT promote or decay deprecated', () => {
      store.save(makeEntry({
        id: 'RULE-001',
        consumptionMode: 'rule',
        maturity: 'deprecated',
        content: 'Old rule',
      }));
      expect(lifecycle.checkPromotion('RULE-001')).toBeUndefined();
      expect(lifecycle.checkEntryDecay('RULE-001')).toBeUndefined();
    });
  });

  // ── context lifecycle ──────────────────────────────────────

  describe('context lifecycle', () => {
    it('should promote draft→active with 1 reference', () => {
      store.save(makeEntry({
        id: 'CTX-001',
        consumptionMode: 'context',
        maturity: 'draft',
        content: 'Project uses TypeScript 5.0',
        referencedBy: ['user:2026-05-01'],
      }));
      expect(lifecycle.checkPromotion('CTX-001')).toBe('active');
    });

    it('should NOT promote draft→active with 0 references', () => {
      store.save(makeEntry({
        id: 'CTX-001',
        consumptionMode: 'context',
        maturity: 'draft',
        content: 'Project uses TypeScript 5.0',
        referencedBy: [],
      }));
      expect(lifecycle.checkPromotion('CTX-001')).toBeUndefined();
    });

    it('should decay active→archived after 3 months unreferenced', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 4);
      store.save(makeEntry({
        id: 'CTX-001',
        consumptionMode: 'context',
        maturity: 'active',
        content: 'Project uses TypeScript 5.0',
        lastReferenced: oldDate.toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('CTX-001')).toBe('archived');
    });

    it('should NOT decay active when recently referenced', () => {
      store.save(makeEntry({
        id: 'CTX-001',
        consumptionMode: 'context',
        maturity: 'active',
        content: 'Project uses TypeScript 5.0',
        lastReferenced: new Date().toISOString(),
      }));
      expect(lifecycle.checkEntryDecay('CTX-001')).toBeUndefined();
    });

    it('should NOT promote active or archived', () => {
      store.save(makeEntry({
        id: 'CTX-001',
        consumptionMode: 'context',
        maturity: 'active',
        content: 'Project uses TypeScript 5.0',
      }));
      expect(lifecycle.checkPromotion('CTX-001')).toBeUndefined();
    });
  });

  // ── signal lifecycle ───────────────────────────────────────

  describe('signal lifecycle', () => {
    it('should NOT promote signal entries', () => {
      store.save(makeEntry({
        id: 'SIG-001',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'CPU usage spike detected',
        tags: ['monitoring'],
      }));
      expect(lifecycle.checkPromotion('SIG-001')).toBeUndefined();
    });

    it('should archive saturated signal with newer same-tag entry', () => {
      store.save(makeEntry({
        id: 'SIG-001',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'Old monitoring alert',
        tags: ['monitoring'],
        created: '2026-05-01T00:00:00.000Z',
        referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03'],
      }));
      store.save(makeEntry({
        id: 'SIG-002',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'New monitoring alert',
        tags: ['monitoring'],
        created: '2026-05-10T00:00:00.000Z',
      }));
      expect(lifecycle.checkEntryDecay('SIG-001')).toBe('archived');
    });

    it('should NOT archive saturated signal without newer same-tag entry', () => {
      store.save(makeEntry({
        id: 'SIG-001',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'Latest monitoring alert',
        tags: ['monitoring'],
        created: '2026-05-10T00:00:00.000Z',
        referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03'],
      }));
      expect(lifecycle.checkEntryDecay('SIG-001')).toBeUndefined();
    });

    it('should NOT archive unsaturated signal even with newer entry', () => {
      store.save(makeEntry({
        id: 'SIG-001',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'Old monitoring alert',
        tags: ['monitoring'],
        created: '2026-05-01T00:00:00.000Z',
        referencedBy: ['a:2026-05-01'], // only 1 reference, not saturated
      }));
      store.save(makeEntry({
        id: 'SIG-002',
        consumptionMode: 'signal',
        maturity: 'active',
        content: 'New monitoring alert',
        tags: ['monitoring'],
        created: '2026-05-10T00:00:00.000Z',
      }));
      expect(lifecycle.checkEntryDecay('SIG-001')).toBeUndefined();
    });
  });

  describe('checkConstraintCandidate（块 3 子项 6，ADR-0033）', () => {
    /** 达标基线：proven + 5 条引用 + 3 个不同来源会话 */
    const eligible = (overrides?: Partial<KnowledgeEntry>): KnowledgeEntry => makeEntry({
      maturity: 'proven',
      referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03', 'a:2026-05-04', 'b:2026-05-05'],
      contributors: ['a', 'b', 'c'],
      ...overrides,
    });

    it('达标：打 constraintCandidate 标 + 触发 constraintCandidate:marked 事件，返回 true', () => {
      const events: Array<{ entryId: string; context?: string }> = [];
      lifecycle.onReference(e => events.push({ entryId: e.entryId, context: e.context }));
      store.save(eligible());

      expect(lifecycle.checkConstraintCandidate('DEC-001')).toBe(true);
      expect(store.get('DEC-001')!.tags).toContain('constraintCandidate');
      expect(events).toEqual([{ entryId: 'DEC-001', context: 'constraintCandidate:marked' }]);
    });

    it('不达标不打标：非 proven / 引用不足 5 / 来源会话不足 3', () => {
      store.save(eligible({ id: 'E-1', maturity: 'verified' }));
      store.save(eligible({ id: 'E-2', referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03', 'a:2026-05-04'] }));
      store.save(eligible({ id: 'E-3', contributors: ['a', 'b'] }));

      for (const id of ['E-1', 'E-2', 'E-3']) {
        expect(lifecycle.checkConstraintCandidate(id)).toBe(false);
        expect(store.get(id)!.tags).not.toContain('constraintCandidate');
      }
    });

    it('幂等：已打标不重复打、不重复触发事件', () => {
      const events: string[] = [];
      lifecycle.onReference(e => { if (e.context) events.push(e.context); });
      store.save(eligible({ tags: ['constraintCandidate'] }));

      expect(lifecycle.checkConstraintCandidate('DEC-001')).toBe(false);
      expect(store.get('DEC-001')!.tags.filter(t => t === 'constraintCandidate')).toHaveLength(1);
      expect(events).toEqual([]);
    });

    it('不存在的条目返回 false', () => {
      expect(lifecycle.checkConstraintCandidate('NON-EXISTENT')).toBe(false);
    });

    it('与 skillCandidate 互不干扰：达标条目可同时挂两标', () => {
      store.save(eligible({
        content: 'a'.repeat(200),
        executionResults: [
          { contributor: 'a', success: true, timestamp: '2026-05-01' },
          { contributor: 'b', success: true, timestamp: '2026-05-02' },
          { contributor: 'c', success: true, timestamp: '2026-05-03' },
          { contributor: 'a', success: true, timestamp: '2026-05-04' },
          { contributor: 'b', success: true, timestamp: '2026-05-05' },
        ],
      }));

      expect(lifecycle.checkSkillCandidate('DEC-001')).toBe(true);
      expect(lifecycle.checkConstraintCandidate('DEC-001')).toBe(true);
      const tags = store.get('DEC-001')!.tags;
      expect(tags).toContain('skillCandidate');
      expect(tags).toContain('constraintCandidate');
    });

    it('tryPromote 升到 proven 后自动触发判定（与 checkSkillCandidate 同位）', () => {
      const events: string[] = [];
      lifecycle.onReference(e => { if (e.context) events.push(e.context); });
      store.save(makeEntry({
        maturity: 'verified',
        content: 'a'.repeat(100),
        contributors: ['a', 'b', 'c'],
        projects: ['p1', 'p2'],
        referencedBy: ['a:2026-05-01', 'b:2026-05-02', 'c:2026-05-03', 'a:2026-05-04', 'b:2026-05-05'],
      }));

      const change = lifecycle.tryPromote('DEC-001');
      expect(change?.to).toBe('proven');
      expect(store.get('DEC-001')!.tags).toContain('constraintCandidate');
      expect(events).toContain('constraintCandidate:marked');
    });
  });
});
