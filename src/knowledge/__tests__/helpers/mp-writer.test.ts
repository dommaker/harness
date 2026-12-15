import { describe, it } from '@jest/globals';
import { FileKnowledgeStore } from '../../store';
import type { KnowledgeEntry } from '../../types';

describe('mp-writer helper（独立进程驱动）', () => {
  it('按环境变量对指定知识库并发写入', () => {
    const baseDir = process.env.KNOWLEDGE_MP_BASE_DIR;
    if (!baseDir) return;

    const writer = process.env.KNOWLEDGE_MP_WRITER ?? '0';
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

    const store = new FileKnowledgeStore({ baseDir });
    for (let batch = 0; batch < 4; batch++) {
      store.saveAll(Array.from({ length: 5 }, (_, i) => makeEntry(batch * 5 + i)));
      store.save(makeEntry(100 + batch));
    }
    store.applyAll([{ id: key(0), partial: { title: 'updated via applyAll' } }]);
    store.update(key(1), { title: 'updated via update' });
    store.delete(key(2));
  });
});
