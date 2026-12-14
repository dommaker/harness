/**
 * 原子写测试（ADR-0043）：同目录 temp+fsync+rename
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { atomicWriteFileSync, cleanStaleTempFiles, isAtomicTmpFile } from '../atomic-write';
import { FileKnowledgeStore } from '../store';
import { JOURNAL_FILE, WRITE_LOCK_FILE } from '../tree-walker';
import type { KnowledgeEntry } from '../types';

describe('原子写（ADR-0043）', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-atomic-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('写正本后无 tmp 残留：内容是全文，不是半截', () => {
    const target = path.join(dir, 'file.txt');
    const payload = '完整内容\n'.repeat(1000);
    atomicWriteFileSync(target, payload);
    expect(fs.readFileSync(target, 'utf-8')).toBe(payload);
    expect(fs.readdirSync(dir).filter(isAtomicTmpFile)).toHaveLength(0);
  });

  it('rename 失败（目标是已存在的目录）→ 抛错且清掉 tmp，不残留', () => {
    const target = path.join(dir, 'blocked');
    fs.mkdirSync(target);
    expect(() => atomicWriteFileSync(target, 'x')).toThrow();
    expect(fs.readdirSync(dir).filter(isAtomicTmpFile)).toHaveLength(0);
  });

  it('cleanStaleTempFiles 只删本模块形状 <target>.<pid>-<rand>.tmp，不碰任意 *.tmp / 目录 / 正本', () => {
    fs.writeFileSync(path.join(dir, 'index.json.42-deadbe.tmp'), '1', 'utf-8');
    fs.writeFileSync(path.join(dir, 'entry.md.43-abc123.tmp'), '2', 'utf-8');
    fs.writeFileSync(path.join(dir, 'editor-buffer.tmp'), '别人的缓冲，不是本模块残留', 'utf-8'); // 不删
    fs.mkdirSync(path.join(dir, 'shaped.44-abc123.tmp')); // 同名目录：不删
    fs.writeFileSync(path.join(dir, 'real.md'), 'x', 'utf-8');

    cleanStaleTempFiles(dir);
    expect(fs.existsSync(path.join(dir, 'index.json.42-deadbe.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'entry.md.43-abc123.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'editor-buffer.tmp'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'shaped.44-abc123.tmp'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'real.md'))).toBe(true);
  });

  it('store 写完即净：save/saveAll 后目录无锁/journal/tmp，index 与条目可读', () => {
    const store = new FileKnowledgeStore({ baseDir: dir });
    const makeEntry = (id: string): KnowledgeEntry => ({
      id, type: 'decision', title: `T ${id}`, content: `内容 ${id}`,
      maturity: 'draft', layer: 'project', created: '2026-12-01T00:00:00.000Z',
      lastReferenced: '', contributors: [], projects: [], tags: [], applicablePhases: [],
      sourceReferences: [], referencedBy: [], executionResults: [],
      consumptionMode: 'reference', origin: 'agent',
    });
    store.save(makeEntry('AT-001'));
    store.saveAll([makeEntry('AT-002'), makeEntry('AT-003')]);

    const names = fs.readdirSync(dir);
    expect(names).not.toContain(WRITE_LOCK_FILE);
    expect(names).not.toContain(JOURNAL_FILE);
    expect(names.filter(isAtomicTmpFile)).toHaveLength(0);

    // 正本内容完整（frontmatter + 正文）
    const raw = fs.readFileSync(path.join(dir, 'decision-AT-001.md'), 'utf-8');
    expect(raw).toContain('id: AT-001');
    expect(raw).toContain('内容 AT-001');
    expect(store.list().map(e => e.id).sort()).toEqual(['AT-001', 'AT-002', 'AT-003']);
  });

  it('同一文件连续原子写：内容总是旧或新，可读且不残留', () => {
    const target = path.join(dir, 'flip.txt');
    for (let i = 0; i < 50; i++) {
      atomicWriteFileSync(target, `version ${i}`);
      const content = fs.readFileSync(target, 'utf-8');
      expect(content).toMatch(/^version \d+$/);
    }
    expect(fs.readdirSync(dir).filter(isAtomicTmpFile)).toHaveLength(0);
  });
});
