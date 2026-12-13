/**
 * 真实多进程并发写测试（ADR-0043 验收：并发写不丢条目）
 *
 * 手法：以独立 jest 进程（ts-jest 现场编译，跑的是真实 FileKnowledgeStore 源码）
 * 拉起 N 个 writer 对同一 baseDir 并发写，父进程断言：
 * - 每个 writer 的存活条目一条不丢
 * - index.json 为 v2、generation 前进
 * - 目录无锁/journal/tmp 残留
 * - 锁等待/stale 恢复等事件经 JSONL 回报（并发真实发生过的证据）
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileKnowledgeStore } from '../store';
import { JOURNAL_FILE, WRITE_LOCK_FILE } from '../tree-walker';
import { isAtomicTmpFile } from '../atomic-write';

const WRITERS = 4;
const BATCHES = 4;
const BATCH_SIZE = 5;
const SINGLES = 4;
const DELETED_PER_WRITER = 1;

jest.setTimeout(300_000);

describe('真实多进程并发写（ADR-0043）', () => {
  let dir: string;
  let statsPath: string;

  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const jestBin = path.join(repoRoot, 'node_modules', 'jest', 'bin', 'jest.js');
  const helper = path.join(__dirname, 'helpers', 'mp-writer.test.ts');

  const expectedSurvivorIds = (writer: number): string[] => {
    const ids: string[] = [];
    for (let batch = 0; batch < BATCHES; batch++) {
      for (let i = 0; i < BATCH_SIZE; i++) {
        const n = batch * BATCH_SIZE + i;
        if (n === 2) continue; // delete(key(2))：每 writer 删一条
        ids.push(`MP-${writer}-E${String(n).padStart(3, '0')}`);
      }
    }
    for (let s = 0; s < SINGLES; s++) {
      ids.push(`MP-${writer}-E${String(100 + s).padStart(3, '0')}`);
    }
    return ids;
  };

  const runChild = (writer: number): Promise<{ code: number | null; output: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          jestBin,
          '--runTestsByPath', helper,
          '--silent',
          '--runInBand',
          `--cache=${path.join(os.tmpdir(), `mp-jest-cache-w${writer}`)}`,
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            KNOWLEDGE_MP_BASE_DIR: dir,
            KNOWLEDGE_MP_WRITER: String(writer),
            KNOWLEDGE_MP_STATS: statsPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '';
      child.stdout.on('data', d => { output += String(d); });
      child.stderr.on('data', d => { output += String(d); });
      child.on('error', reject);
      child.on('close', code => resolve({ code, output }));
    });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-multiprocess-'));
    statsPath = path.join(dir, '.mp-stats.jsonl');

    const results = await Promise.all(
      Array.from({ length: WRITERS }, (_, w) => runChild(w)),
    );
    const failed = results.filter(r => r.code !== 0);
    if (failed.length > 0) {
      throw new Error(
        `多进程 writer 有 ${failed.length} 个非零退出：\n` +
        failed.map(r => r.output.slice(-3000)).join('\n----\n'),
      );
    }
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('并发写不丢条目：每个 writer 的存活条目全在', () => {
    const store = new FileKnowledgeStore({ baseDir: dir });
    const listed = new Set(store.list({ excludeArchived: false }).map(e => e.id));

    const expectedTotal = WRITERS * (BATCHES * BATCH_SIZE - DELETED_PER_WRITER + SINGLES);
    expect(listed.size).toBe(expectedTotal);
    for (let w = 0; w < WRITERS; w++) {
      for (const id of expectedSurvivorIds(w)) {
        expect(listed.has(id)).toBe(true);
      }
    }
    // 被删的一条确实不在
    for (let w = 0; w < WRITERS; w++) {
      expect(listed.has(`MP-${w}-E002`)).toBe(false);
    }
  });

  it('index.json 为 v2 且 generation 前进到「写次数」量级', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'));
    expect(doc.schemaVersion).toBe(2);
    const mutationsPerWriter = BATCHES + SINGLES + 3; // saveAll×4 + save×4 + applyAll/update/delete
    expect(doc.generation).toBeGreaterThan(WRITERS * (BATCHES + SINGLES));
    expect(doc.generation).toBeLessThanOrEqual(WRITERS * mutationsPerWriter + 1); // +1 = 本测试进程可能的恢复/rebuild 余量
    expect(doc.entries).toHaveLength(
      WRITERS * (BATCHES * BATCH_SIZE - DELETED_PER_WRITER + SINGLES),
    );
  });

  it('并发结束后目录干净：无锁/journal/tmp 残留', () => {
    const names = fs.readdirSync(dir);
    expect(names).not.toContain(WRITE_LOCK_FILE);
    expect(names).not.toContain(JOURNAL_FILE);
    expect(names.filter(isAtomicTmpFile)).toHaveLength(0);
  });

  it('事件回报：锁等待真实发生过（并发证据），计数与 stats 一致', () => {
    const lines = fs.readFileSync(statsPath, 'utf-8').trim().split('\n').filter(Boolean);
    const events = lines.map(l => JSON.parse(l) as { writer: string; kind: string });
    expect(events.length).toBeGreaterThan(WRITERS * 5); // 每 writer 至少 10 次变异，事件不应缺席

    const lockWaits = events.filter(e => e.kind === 'lock-wait');
    expect(lockWaits.length).toBeGreaterThanOrEqual(1); // N 进程抢一把锁，等待几乎必然
    for (const e of events) {
      expect(['lock-wait', 'stale-lock-recovered', 'journal-recovered', 'temp-cleaned', 'rebuild']).toContain(e.kind);
    }

    // 无 stale 锁的人造现场：stale 恢复计数必须为 0（mtime 都新鲜）
    expect(events.filter(e => e.kind === 'stale-lock-recovered')).toHaveLength(0);
    expect(events.filter(e => e.kind === 'journal-recovered')).toHaveLength(0);
  });

  it('写后 readIndex 的实例缓存指纹不被并发搞乱：新实例立即可读全量', () => {
    const fresh = new FileKnowledgeStore({ baseDir: dir });
    const indexIds = fresh.readIndex().map(e => e.id);
    expect(indexIds).toHaveLength(WRITERS * (BATCHES * BATCH_SIZE - DELETED_PER_WRITER + SINGLES));
    expect(fresh.getWriteStats().mutations).toBe(0); // 纯读路径零持锁变异
  });
});
