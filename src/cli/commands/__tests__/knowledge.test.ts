/**
 * knowledge 命令测试 — knowledgeAudit
 */

import { knowledgeAudit } from '../knowledge/audit';
import { knowledgeStats } from '../knowledge/stats';
import { knowledgeHealth } from '../knowledge/health';
import { knowledgeSearchCommand } from '../knowledge/search';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import type { AuditReport } from '../../../knowledge/audit-dimensions';

// Mock chalk
jest.mock('chalk', () => ({
  blue: jest.fn((str: string) => str),
  bold: jest.fn((str: string) => str),
  green: jest.fn((str: string) => str),
  yellow: jest.fn((str: string) => str),
  red: jest.fn((str: string) => str),
  gray: jest.fn((str: string) => str),
  cyan: jest.fn((str: string) => str),
}));

// Mock KnowledgeAudit
const mockRun = jest.fn();
jest.mock('../../../knowledge/audit', () => ({
  KnowledgeAudit: jest.fn().mockImplementation(() => ({
    run: mockRun,
  })),
}));

// Mock KnowledgeIndexGenerator (avoids real fs writes in CLI tests)
jest.mock('../../../knowledge/index-generator', () => ({
  KnowledgeIndexGenerator: jest.fn().mockImplementation(() => ({
    regenerate: jest.fn(),
  })),
}));

/**
 * 审计报告的 mock 与真实类型同源（harness#133 验收 3）：标注成 AuditReport 后，
 * 7 个维度、14 条规则键由编译期穷尽性管住——缺键补偿（原先手写 6 键再 splice incremental）写不出来。
 */
const MOCK_REPORT: AuditReport = {
  timestamp: '2026-06-02T00:00:00.000Z',
  totalEntries: 100,
  issues: [
    {
      rule: 'short-content',
      entryId: 'GUI-001',
      title: 'Short Entry',
      severity: 'medium',
      action: 'flag',
      detail: 'content 30 chars',
    },
  ],
  summary: {
    'frontmatter-missing': 0,
    'test-data-pollution': 0,
    'daily-audit-noise': 0,
    'event-noise': 0,
    'zero-content-proven': 0,
    'short-content': 1,
    'maturity-inflation': 0,
    'title-duplicate': 0,
    'source-refs-bloat': 0,
    'fragment-cluster': 0,
    'promotion-blocked': 0,
    'orphan-draft': 0,
    'stale-entry': 0,
    'deprecated-domain': 0,
  },
  dimensions: {
    structure: { score: 100, issues: 0, details: {} },
    content: { score: 95, issues: 1, details: {} },
    dedup: { score: 100, issues: 0, details: {} },
    maturity: { score: 100, issues: 0, details: {} },
    freshness: { score: 100, issues: 0, details: {} },
    flywheel: { score: 50, issues: 0, details: {} },
    incremental: { score: 80, issues: 0, details: {} },
  },
  autoFixed: 0,
  healthScore: { before: 95, after: 95 },
};


let io: CapturingIO;
beforeEach(() => {
  io = captureIO();
});

// 解析函数本体自 #133 起住 knowledge-view.ts（resolveKnowledgeBaseDir），行为面不变：
// 这里经 knowledgeStats 观测 `-p` / KNOWLEDGE_BASE_DIR / 缺省目录三条路径的解析结果
// （ADR-0034：旧消费方数据区兼容沿用已退役，不再属观测面）
describe('getKnowledgeDir', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const storeModule = require('../../../knowledge/store');
  let storeCtorSpy: jest.SpyInstance;
  let homedirSpy: jest.SpyInstance;
  let tmpHome: string;

  beforeEach(() => {
    delete process.env.KNOWLEDGE_BASE_DIR;
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kdir-'));
    homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(tmpHome);
    storeCtorSpy = jest.spyOn(storeModule, 'FileKnowledgeStore').mockImplementation(() => ({
      list: jest.fn().mockReturnValue([]),
      getBaseDir: jest.fn().mockReturnValue(tmpHome),
    }));
  });

  afterEach(() => {
    storeCtorSpy.mockRestore();
    homedirSpy.mockRestore();
    delete process.env.KNOWLEDGE_BASE_DIR;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('should use KNOWLEDGE_BASE_DIR env var when set', async () => {
    process.env.KNOWLEDGE_BASE_DIR = '/custom/knowledge';
    await knowledgeStats({ json: true }, io);
    expect(storeCtorSpy).toHaveBeenCalledWith(expect.objectContaining({
      baseDir: '/custom/knowledge',
    }));
  });

  it('should default to ~/.harness/knowledge when no env var', async () => {
    await knowledgeStats({ json: true }, io);
    expect(storeCtorSpy).toHaveBeenCalledWith(expect.objectContaining({
      baseDir: path.join(tmpHome, '.harness', 'knowledge'),
    }));
  });

  it('should NOT fall back to legacy consumer data dir even when it has data (ADR-0034 目录收编：兼容沿用已退役)', async () => {
    const legacyDir = path.join(tmpHome, '.legacy', 'knowledge');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'guideline-x.md'), 'data');
    await knowledgeStats({ json: true }, io);
    // 旧目录有数据也不再沿用：落缺省 ~/.harness/knowledge，无兼容提示
    expect(storeCtorSpy).toHaveBeenCalledWith(expect.objectContaining({
      baseDir: path.join(tmpHome, '.harness', 'knowledge'),
    }));
    expect(io.errText()).not.toContain('旧目录');
  });

  it('should use projectPath when provided', async () => {
    await knowledgeStats({ projectPath: '/my/project', json: true }, io);
    expect(storeCtorSpy).toHaveBeenCalledWith(expect.objectContaining({
      baseDir: '/my/project/.harness/knowledge',
    }));
  });
});

describe('knowledgeAudit CLI', () => {
  // 引擎改收 store（#134）后，视图层会真构造 FileKnowledgeStore（构造即 mkdir），
  // 本 describe 判定的是接线，不落真目录：把 store 构造点换成替身
  let storeCtorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRun.mockReturnValue(MOCK_REPORT);
    storeCtorSpy = jest.spyOn(require('../../../knowledge/store'), 'FileKnowledgeStore').mockImplementation(() => ({
      list: jest.fn().mockReturnValue([]),
      get: jest.fn(),
      getBaseDir: jest.fn().mockReturnValue('/tmp/knowledge'),
    }));
  });

  afterEach(() => {
    storeCtorSpy.mockRestore();
  });

  it('should output JSON when --json is set', async () => {
    await knowledgeAudit({ json: true }, io);

    expect(io.outText()).toBe(JSON.stringify(MOCK_REPORT, null, 2) + '\n');
  });

  it('should call audit.run with autoFix=true when --fix is set', async () => {
    await knowledgeAudit({ fix: true }, io);
    expect(mockRun).toHaveBeenCalledWith({ autoFix: true });
  });

  it('should call audit.run with autoFix falsy when --dry-run is set', async () => {
    await knowledgeAudit({ dryRun: true }, io);
    expect(mockRun).toHaveBeenCalledWith({ autoFix: undefined });
  });

  it('should call audit.run with autoFix falsy by default', async () => {
    await knowledgeAudit({}, io);
    expect(mockRun).toHaveBeenCalledWith({ autoFix: undefined });
  });

  it('should display total entries and health score', async () => {
    await knowledgeAudit({}, io);
    const output = io.outText();
    expect(output).toContain('总条目: 100');
    expect(output).toContain('95/100');
  });

  it('should display dimension scores', async () => {
    await knowledgeAudit({}, io);
    const output = io.outText();
    expect(output).toContain('D1 结构完整性');
    expect(output).toContain('D6 飞轮验证');
  });

  it('should display autoFixed count when > 0', async () => {
    mockRun.mockReturnValue({ ...MOCK_REPORT, autoFixed: 5, healthScore: { before: 90, after: 95 } });
    await knowledgeAudit({ fix: true }, io);
    const output = io.outText();
    expect(output).toContain('自动修复: 5');
    expect(output).toContain('修复后: 95/100');
  });

  it('引擎收 store：目录解析落 openKnowledgeStore，阈值走第二形参（#134）', async () => {
    const { KnowledgeAudit } = require('../../../knowledge/audit');
    await knowledgeAudit({ dir: '/custom/path', threshold: '30' }, io);
    expect(storeCtorSpy).toHaveBeenCalledWith({ baseDir: '/custom/path' });
    const store = storeCtorSpy.mock.results[0].value;
    expect(KnowledgeAudit).toHaveBeenCalledWith(store, { shortContentThreshold: 30 });
  });

  it('规则 label 闭环：event-noise / deprecated-domain 显示中文 label，不回落英文键名（#109）', async () => {
    mockRun.mockReturnValue({
      ...MOCK_REPORT,
      issues: [],
      summary: {
        ...MOCK_REPORT.summary,
        'event-noise': 2,
        'deprecated-domain': 1,
      },
    });
    await knowledgeAudit({}, io);
    const output = io.outText();
    expect(output).toContain('运维事件噪音: 2');
    expect(output).toContain('废弃领域残留: 1');
    expect(output).not.toContain('event-noise');
    expect(output).not.toContain('deprecated-domain');
  });

  it('维度 label 闭环：incremental 维度显示中文 label，不回落英文键名（#109）', async () => {
    // mock 与 AuditReport 同源后不必再补 incremental 键（#133 验收 3）
    mockRun.mockReturnValue(MOCK_REPORT);
    await knowledgeAudit({}, io);
    const output = io.outText();
    expect(output).toContain('D7 增量存活');
    expect(output).not.toContain('incremental');
  });
});

describe('knowledgeHealth CLI', () => {
  const storeModule = require('../../../knowledge/store');
  let storeSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (storeSpy) storeSpy.mockRestore();
  });

  // 健康判定已并回 audit 规则组（ADR-0040 Phase 4）：mock 条目须带齐规则读取的字段
  // （真实 store 的 parseFile 会补默认值，mock 绕过该层）
  function healthEntry(overrides: Record<string, unknown>): Record<string, unknown> {
    return {
      id: 'GUI-000',
      type: 'guideline',
      title: 'GUI 条目',
      content: '内容足够长，不触发短内容与零内容规则。',
      maturity: 'verified',
      created: new Date().toISOString(),
      lastReferenced: new Date().toISOString(),
      contributors: ['human'],
      projects: ['harness'],
      tags: [],
      sourceReferences: [],
      referencedBy: [],
      ...overrides,
    };
  }

  it('should output health score and summary in JSON mode', async () => {
    storeSpy = jest.spyOn(storeModule, 'FileKnowledgeStore').mockImplementation(() => ({
      list: jest.fn().mockReturnValue([
        healthEntry({ id: 'GUI-001', maturity: 'verified', referencedBy: ['GUI-002'] }),
        healthEntry({ id: 'GUI-002', maturity: 'draft' }),
      ]),
      getBaseDir: jest.fn().mockReturnValue('/tmp/knowledge'),
    }));

    await knowledgeHealth({ json: true }, io);
    const output = io.outText();
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty('healthScore');
    expect(parsed.summary).toHaveProperty('total', 2);
  });

  it('should detect low-reference verified entries', async () => {
    storeSpy = jest.spyOn(storeModule, 'FileKnowledgeStore').mockImplementation(() => ({
      list: jest.fn().mockReturnValue([
        healthEntry({ id: 'GUI-001', maturity: 'verified' }),
      ]),
      getBaseDir: jest.fn().mockReturnValue('/tmp/knowledge'),
    }));

    await knowledgeHealth({ json: true }, io);
    const output = io.outText();
    const parsed = JSON.parse(output);
    expect(parsed.summary.lowRefEntries).toBe(1);
  });

  it('should detect stale draft entries', async () => {
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString(); // 100 days ago
    storeSpy = jest.spyOn(storeModule, 'FileKnowledgeStore').mockImplementation(() => ({
      list: jest.fn().mockReturnValue([
        healthEntry({ id: 'GUI-001', maturity: 'draft', created: oldDate, lastReferenced: '' }),
      ]),
      getBaseDir: jest.fn().mockReturnValue('/tmp/knowledge'),
    }));

    await knowledgeHealth({ json: true }, io);
    const output = io.outText();
    const parsed = JSON.parse(output);
    expect(parsed.summary.staleEntries).toBe(1);
  });
});

/**
 * knowledgeSearchCommand 回归测试 — harness#63
 * bug：先按 token budget 截断再文本匹配，新条目（lastReferenced 为空、排序队尾）
 * 在语料超过 budget 时永远进不了匹配阶段。
 */
describe('knowledgeSearchCommand CLI (harness#63)', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { FileKnowledgeStore } = require('../../../knowledge/store');

  let tmpProject: string;
  let knowledgeDir: string;

  const FILLER_COUNT = 25; // 25 × ~800 tokens ≈ 20000 > maxTokens 10000
  const TARGET_ID = 'PIT-020';

  function makeEntry(overrides: Record<string, any>): any {
    return {
      id: 'X-000',
      type: 'pitfall',
      title: '条目',
      content: '内容',
      maturity: 'proven',
      layer: 'project',
      created: '2026-08-01T00:00:00.000Z',
      lastReferenced: '2026-08-01T00:00:00.000Z',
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
    };
  }

  beforeEach(() => {
    tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-k63-'));
    knowledgeDir = path.join(tmpProject, '.harness', 'knowledge');
    fs.mkdirSync(knowledgeDir, { recursive: true });

    const store = new FileKnowledgeStore({ baseDir: knowledgeDir });
    // 高成熟度 + 有 lastReferenced 的填充条目排在前面，吃满 token budget
    for (let i = 0; i < FILLER_COUNT; i++) {
      store.save(makeEntry({
        id: `FILL-${String(i).padStart(3, '0')}`,
        title: `填充条目 ${i}`,
        content: '填'.repeat(399) + '共同词',
      }));
    }
    // 目标条目：新条目，draft + lastReferenced 为空，排在队尾
    store.save(makeEntry({
      id: TARGET_ID,
      title: '新条目',
      maturity: 'draft',
      lastReferenced: '',
      content: 'autolink 相关条目 共同词',
    }));
  });

  afterEach(() => {
    fs.rmSync(tmpProject, { recursive: true, force: true });
  });

  async function searchJson(query: string, limit: number): Promise<any> {
    await knowledgeSearchCommand([query], { projectPath: tmpProject, json: true, limit: String(limit) }, io);
    const output = io.outText();
    return JSON.parse(output);
  }

  it('语料超过 token budget 时，排在队尾的新条目仍可被搜到', async () => {
    const result = await searchJson('autolink', 200);
    expect(result.total).toBe(1);
    expect(result.entries[0].id).toBe(TARGET_ID);
  });

  it('超高频关键词的返回数 = 实际匹配数（截断只发生在匹配之后）', async () => {
    const result = await searchJson('共同词', 200);
    expect(result.total).toBe(FILLER_COUNT + 1);
  });
});
