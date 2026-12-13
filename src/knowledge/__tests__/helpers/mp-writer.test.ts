/**
 * 多进程写者助手（ADR-0043 并发验收）
 *
 * 本文件不由 `npm test` 直接驱动（无环境变量时零操作直通）；
 * 由 `store-multiprocess.test.ts` 以「独立 jest 进程」方式拉起，
 * 每个进程持自己的 FileKnowledgeStore 实例对同一 baseDir 并发写。
 *
 * 每进程写 4 批 × 5 条 saveAll + 4 条单条 save，再 applyAll/update/delete 各一遍，
 * 事件经 KNOWLEDGE_MP_STATS 指定的 JSONL 文件回报给父进程。
 */

import { describe, it } from '@jest/globals';
import * as fs from 'fs';
import { FileKnowledgeStore } from '../../store';
import type { KnowledgeEntry } from '../../types';

describe('mp-writer helper（独立进程驱动）', () => {
  it('按环境变量对指定知识库并发写入', () => {
    const baseDir = process.env.KNOWLEDGE_MP_BASE_DIR;
    if (!baseDir) return; // 全量 npm test 场景：无事可做，直通

    const writer = process.env.KNOWLEDGE_MP_WRITER ?? '0';
    const statsPath = process.env.KNOWLEDGE_MP_STATS;
    const key = (n: number): string => `MP-${writer}-E${String(n).padStart(3, '0')}`;

    const makeEntry = (n: number): KnowledgeEntry => ({
      id: key(n),
      type: 'decision',
      title: `Multi-process entry ${writer}/${n}`,
      content: `并发写入条目内容 ${writer}/${n}。`,
      maturity: 'draft',
      layer: 'project',
      created: '2026-12-12T00:00:00.000Z',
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
    });

    const events: string[] = [];
    const store = new FileKnowledgeStore({
      baseDir,
      onWriteEvent: e => events.push(e.kind),
    });

    // 多批交替制造锁竞争；每批内 saveAll 一次索引写
    for (let batch = 0; batch < 4; batch++) {
      store.saveAll(Array.from({ length: 5 }, (_, i) => makeEntry(batch * 5 + i)));
      store.save(makeEntry(100 + batch));
    }
    // 更新/删除也走变异锁
    store.applyAll([{ id: key(0), partial: { title: 'updated via applyAll' } }]);
    store.update(key(1), { title: 'updated via update' });
    store.delete(key(2));

    if (statsPath) {
      const lines = events.map(kind => JSON.stringify({ writer, kind }));
      fs.appendFileSync(statsPath, lines.join('\n') + '\n', 'utf-8');
    }
  });
});
