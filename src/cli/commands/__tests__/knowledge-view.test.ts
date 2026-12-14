/**
 * knowledge 九个子命令的对外输出闸：JSON 字段清单、满态/空态人读文案逐行冻结。
 * 共享上色与 JSON 分派只有 knowledge-view.ts 一处。
 */

import { captureIO, lastJsonOutput, type CapturingIO } from '../../../test-setup/capture-io';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Mock chalk（人读断言看的是文本，不看 ANSI）
jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  cyan: jest.fn((s: string) => s),
}));


import { FileKnowledgeStore } from '../../../knowledge/store';
import type { KnowledgeEntry } from '../../../knowledge/types';
import { knowledgeList } from '../knowledge/list';
import { knowledgeSearchCommand } from '../knowledge/search';
import { knowledgeImport } from '../knowledge/import';
import { knowledgeDecay } from '../knowledge/decay';
import { knowledgeStats } from '../knowledge/stats';
import { knowledgeAudit } from '../knowledge/audit';
import { knowledgeSnapshot } from '../knowledge/snapshot';
import { knowledgeIndex } from '../knowledge/index';
import { knowledgeHealth } from '../knowledge/health';
import { emitKnowledge } from '../knowledge-view';

const SRC_DIR = path.join(__dirname, '..');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString();

// ========================================
// fixture：3 条知识 + 消费统计 + README（导入源）
// ========================================

function makeEntry(id: string, overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  return {
    id,
    type: 'guideline',
    title: `条目 ${id}`,
    content: `这是 ${id} 的正文，包含 autolink 关键词，长度足够避开短内容规则所以问题数可控。`,
    maturity: 'verified',
    layer: 'project',
    created: daysAgo(40),
    lastReferenced: daysAgo(5),
    contributors: ['human'],
    projects: ['harness'],
    tags: ['demo'],
    applicablePhases: [],
    sourceReferences: [],
    referencedBy: ['agent-a:2026-09-01'],
    executionResults: [],
    consumptionMode: 'reference',
    origin: 'agent',
    ...overrides,
  } as KnowledgeEntry;
}

/** 每次调用新建一份临时知识库（部分子命令会写盘，fixture 之间必须互不影响） */
function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kview-'));
  const baseDir = path.join(root, '.harness', 'knowledge');
  const store = new FileKnowledgeStore({ baseDir });
  store.save(makeEntry('K-001', { maturity: 'proven', tags: [] }));
  store.save(makeEntry('K-002', { maturity: 'verified' }));
  store.save(makeEntry('K-003', { maturity: 'draft', lastReferenced: '', referencedBy: [], created: daysAgo(200) }));
  fs.writeFileSync(path.join(baseDir, '.consumption-stats.json'), JSON.stringify({ date: '2026-09-02', dailyEvents: 2, searchHits: 1 }));
  fs.writeFileSync(path.join(root, 'README.md'), '# readme\n\n导入用的说明文档，内容足够长以生成一条知识条目记录。\n');
  return root;
}

/** 易变量归一：临时根、ISO 时间戳、快照文件名里的日期 */
function normalize(root: string, text: string): string {
  return text
    .split(root).join('<TMP>')
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<TS>')
    .replace(/\d{4}-\d{2}-\d{2}/g, '<DATE>');
}

/** 9 个子命令的真实 CLI 驱动面。 */
type SubName =
  | 'list' | 'search' | 'import' | 'decay' | 'stats'
  | 'audit' | 'snapshot' | 'index' | 'health';

interface SubDriver {
  name: SubName;
  run(root: string, out: CapturingIO, json: boolean): Promise<unknown> | unknown;
}

const SUBS: SubDriver[] = [
  {
    name: 'list',
    run: (r, out, json) => knowledgeList({ projectPath: r, json }, out),
  },
  {
    name: 'search',
    run: (r, out, json) => knowledgeSearchCommand(['autolink'], { projectPath: r, json, limit: '20' }, out),
  },
  {
    name: 'import',
    run: (r, out, json) => knowledgeImport({ projectPath: r, json, sources: 'docs' }, out),
  },
  {
    name: 'decay',
    run: (r, out, json) => knowledgeDecay({ projectPath: r, json }, out),
  },
  {
    name: 'stats',
    run: (r, out, json) => knowledgeStats({ projectPath: r, json }, out),
  },
  {
    name: 'audit',
    run: (r, out, json) => knowledgeAudit({ projectPath: r, json }, out),
  },
  {
    name: 'snapshot',
    run: (r, out, json) => knowledgeSnapshot({ projectPath: r, json }, out),
  },
  {
    name: 'index',
    run: (r, out, json) => knowledgeIndex({ projectPath: r, json }, out),
  },
  {
    name: 'health',
    run: (r, out, json) => knowledgeHealth({ projectPath: r, json }, out),
  },
];

/** 点分路径解析；数组支持下标。 */
function resolvePath(root: unknown, dotted: string): { found: boolean; value?: unknown } {
  let cursor: unknown = root;
  for (const part of dotted.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return { found: false };
    if (!(part in (cursor as Record<string, unknown>))) return { found: false };
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return { found: true, value: cursor };
}

function keysAt(parsed: unknown, dotted: string): string[] {
  const hit = dotted === '' ? { found: true, value: parsed } : resolvePath(parsed, dotted);
  if (!hit.found || hit.value === null || typeof hit.value !== 'object') {
    throw new Error(`json 路径解析失败: ${dotted || '<root>'}`);
  }
  const target = Array.isArray(hit.value) ? hit.value[0] : hit.value;
  if (target === null || typeof target !== 'object') throw new Error(`json 路径不是对象: ${dotted}`);
  return Object.keys(target).sort();
}

/**
 * KnowledgeEntry 序列化后的 json 键清单（fixture 未设置任何可选键）。
 * 条目类型新增字段 → store 输出多出键 → 本清单对不上即红。
 */
const ENTRY_KEYS = [
  'id', 'type', 'title', 'content', 'maturity', 'layer', 'created', 'lastReferenced',
  'contributors', 'projects', 'tags', 'applicablePhases', 'sourceReferences', 'referencedBy',
  'executionResults', 'consumptionMode', 'origin',
];

/**
 * json 字段清单冻结（验收 1）：9/9 子操作，逐条点名。
 * 路径 '' = 顶层；'entries.0' = 数组首元素的键。比较按排序后的集合。
 */
const JSON_FIELD_FREEZE: Record<SubName, Array<{ path: string; keys: string[] }>> = {
  list: [
    { path: '', keys: ['total', 'entries'] },
    { path: 'entries.0', keys: [...ENTRY_KEYS] },
  ],
  search: [
    { path: '', keys: ['query', 'total', 'entries'] },
    { path: 'entries.0', keys: [...ENTRY_KEYS] },
  ],
  import: [
    { path: '', keys: ['totalImported', 'totalErrors', 'results'] },
    { path: 'results.0', keys: ['source', 'entries', 'errors'] },
  ],
  decay: [
    { path: '', keys: ['changes'] },
    { path: 'changes.0', keys: ['entryId', 'from', 'to', 'reason'] },
  ],
  stats: [
    { path: '', keys: ['total', 'byType', 'byMaturity', 'byLayer', 'flywheel'] },
    { path: 'flywheel', keys: ['refCoverage', 'avgRefs', 'consumptionHitRate'] },
  ],
  audit: [
    { path: '', keys: ['timestamp', 'totalEntries', 'issues', 'summary', 'dimensions', 'autoFixed', 'healthScore'] },
    { path: 'issues.0', keys: ['rule', 'entryId', 'title', 'severity', 'action', 'detail'] },
    { path: 'summary', keys: [
      'frontmatter-missing', 'test-data-pollution', 'daily-audit-noise', 'event-noise', 'zero-content-proven',
      'maturity-inflation', 'short-content', 'title-duplicate', 'source-refs-bloat', 'fragment-cluster',
      'promotion-blocked', 'orphan-draft', 'stale-entry', 'deprecated-domain',
    ] },
    { path: 'dimensions', keys: ['structure', 'content', 'dedup', 'maturity', 'freshness', 'flywheel', 'incremental'] },
    { path: 'healthScore', keys: ['before', 'after'] },
  ],
  snapshot: [
    { path: '', keys: ['snapshotPath'] },
  ],
  index: [
    { path: '', keys: ['path', 'entries', 'size', 'previousSize'] },
  ],
  health: [
    { path: '', keys: ['healthScore', 'summary', 'issues'] },
    { path: 'summary', keys: ['total', 'lowRefEntries', 'staleEntries', 'consumptionData', 'refCoverage', 'avgRefs'] },
    { path: 'issues.0', keys: ['severity', 'entry', 'detail'] },
  ],
};

/**
 * 人读视图逐行冻结（改造前基线，2026-09-15 实测捕获）。
 * 收口只搬排版、不改文案：任一行漂移即红。
 */
const HUMAN_BASELINE: Record<SubName, string[]> = {
  list: [
    '📚 知识库 (3 条)',
    '',
    '  [proven] 条目 K-001',
    '    id: K-001 | type: guideline | layer: project',
    '  [verified] 条目 K-002',
    '    id: K-002 | type: guideline | layer: project',
    '    tags: demo',
    '  [draft] 条目 K-003',
    '    id: K-003 | type: guideline | layer: project',
    '    tags: demo',
  ],
  search: [
    '🔍 搜索 "autolink" (3 条结果)',
    '',
    '  条目 K-001 [proven]',
    '    这是 K-001 的正文，包含 autolink 关键词，长度足够避开短内容规则所以问题数可控。',
    '  条目 K-002 [verified]',
    '    这是 K-002 的正文，包含 autolink 关键词，长度足够避开短内容规则所以问题数可控。',
    '  条目 K-003 [draft]',
    '    这是 K-003 的正文，包含 autolink 关键词，长度足够避开短内容规则所以问题数可控。',
  ],
  import: [
    '📥 开始导入知识 (源: docs)...',
    '  ✅ docs: 1 条',
    '',
    '✅ 导入完成: 1 条，0 个错误',
  ],
  decay: [
    '🔄 运行衰减周期...',
    '📉 1 条知识发生衰减:',
    '',
    '  K-003: draft → archived',
    '    Auto-decay: draft → archived (unreferenced for threshold)',
  ],
  stats: [
    '📊 知识库统计',
    '',
    '  总计: 3 条 (活跃: 3)',
    '',
    '  按类型:',
    '    guideline: 3',
    '',
    '  按成熟度:',
    '    proven: 1',
    '    verified: 1',
    '    draft: 1',
    '',
    '  按层级:',
    '    project: 3',
    '',
    '  飞轮指标:',
    '    引用覆盖: 67%',
    '    平均引用: 0.7',
    '    消费命中率: 67%',
  ],
  audit: [
    '🔍 知识库质量审计...',
    '',
    '  总条目: 3',
    '  健康分: 67/100',
    '',
    '  维度评分:',
    '    D1 结构完整性: 100/100 (0 问题)',
    '    D2 内容质量: 0/100 (3 问题)',
    '    D3 去重有效性: 100/100 (0 问题)',
    '    D4 成熟度健康: 0/100 (1 问题)',
    '    D5 新鲜度: 67/100 (1 问题)',
    '    D6 飞轮验证: 56/100 (0 问题)',
    '    D7 增量存活: 100/100 (0 问题)',
    '',
    '  短内容: 3',
    '  promotion 受阻: 1',
    '  过期条目: 1',
    '',
    '  问题详情 (前 20 条):',
    '',
    '  [medium] K-001: 条目 K-001',
    '    内容 48 字符 (阈值 50) → flag',
    '  [medium] K-002: 条目 K-002',
    '    内容 48 字符 (阈值 50) → flag',
    '  [medium] K-003: 条目 K-003',
    '    内容 48 字符 (阈值 50) → flag',
    '  [medium] K-003: 条目 K-003',
    '    draft 已 200 天未被引用 → flag',
    '  [medium] K-003: 条目 K-003',
    '    超过 200 天未引用 (阈值 90) → flag',
    '',
    '  使用 --fix 自动修复',
    '  📇 索引已重建',
  ],
  snapshot: [
    '✅ 快照已保存: <TMP>/.harness/knowledge/.snapshots/index-<DATE>.json',
  ],
  index: [
    '📇 索引已重建',
    '  路径: <TMP>/.harness/knowledge/_index.md',
    '  条目: 4',
    '  大小: 0.5 KB',
  ],
  health: [
    '🏥 飞轮健康检查',
    '',
    '  健康分: 67/100',
    '  活跃条目: 3',
    '',
    '  数据流状态:',
    '    引用密度: ✓',
    '    新鲜度: ⚠ 1 个过期条目',
    '    消费追踪: ✓',
    '',
    '  飞轮指标:',
    '    引用覆盖: 67%',
    '    平均引用: 0.7',
    '',
    '  问题 (前 20):',
    '    [warn] K-001: 短内容: 内容 48 字符 (阈值 50)',
    '    [warn] K-002: 短内容: 内容 48 字符 (阈值 50)',
    '    [warn] K-003: 短内容: 内容 48 字符 (阈值 50)',
    '    [warn] K-003: promotion 受阻: draft 已 200 天未被引用',
    '    [warn] K-003: 过期条目: 超过 200 天未引用 (阈值 90)',
  ],
};

// ========================================
// 用例
// ========================================

let io: CapturingIO;
beforeEach(() => {
  io = captureIO();
});

// Phase 3 拆分后 knowledge/ 目录一子命令一文件：源形状闸扫整目录（排序后拼接，判据不变）
const knowledgeSource = fs.readdirSync(path.join(SRC_DIR, 'knowledge'))
  .filter(f => f.endsWith('.ts'))
  .sort()
  .flatMap(f => fs.readFileSync(path.join(SRC_DIR, 'knowledge', f), 'utf-8').split('\n'));

describe('闸 1：源形状——投影分派与上色只有一处', () => {
  const viewSource = fs.readFileSync(path.join(SRC_DIR, 'knowledge-view.ts'), 'utf-8').split('\n');
  const code = (lines: string[]): string[] =>
    lines.map(l => l.trim()).filter(l => !l.startsWith('*') && !l.startsWith('//') && !l.startsWith('/*'));

  it('knowledge/ 各文件不含 chalk / JSON.stringify；store 构造只有 store-access 一处', () => {
    const lines = code(knowledgeSource);
    expect(lines.filter(l => l.includes("from 'chalk'"))).toEqual([]);
    expect(lines.filter(l => l.includes('chalk.'))).toEqual([]);
    // store 构造单点 = store-access.ts
    expect(lines.filter(l => /new (File)?KnowledgeStore\(/.test(l))).toEqual([
      'return new FileKnowledgeStore({ baseDir: resolveKnowledgeBaseDir(options) });',
    ]);
    expect(lines.filter(l => l.includes('JSON.stringify'))).toEqual([]);
  });

  it('knowledge/ 的退出码返回值只余冻结的豁免行（投影出口由 emit 单点给）', () => {
    // Phase 3 拆分后按文件字典序拼接：audit.ts 在 search.ts 前，清单顺序跟着文件序走
    expect(code(knowledgeSource).filter(l => l.includes('kind:'))).toEqual([
      // #152：--threshold 脏输入在装配点 fail-loud（原先 parseInt 出 NaN 静默关掉短内容判定）。
      // 豁免理由——入参闸门而非投影出口，取值/排版仍只在 emit 一处。
      "return { kind: 'usage-error', reason: `knowledge audit --threshold 非法阈值: \"${threshold.raw}\"` };",
      // 班次 3 Phase 5：import --sources 枚举白名单校验（原 split+as 强转不校验）。
      // 豁免理由同上——入参闸门而非投影出口。
      "kind: 'usage-error',",
      // 班次 3 Phase 5：list --type/--maturity 枚举白名单校验（同上理由豁免）。
      "if (!typeCheck.ok) return { kind: 'usage-error', reason: typeCheck.reason };",
      "if (!maturityCheck.ok) return { kind: 'usage-error', reason: maturityCheck.reason };",
      "return { kind: 'usage-error', reason: 'knowledge search 缺少关键词位置参数' };",
      // #154：search --limit 脏输入在装配点 fail-loud（原先 parseInt 出 NaN 被 `|| 20`
      // 静默兜成缺省量）。豁免理由同上——入参闸门而非投影出口。
      "return { kind: 'usage-error', reason: `knowledge search --limit 非法限制: \"${limit.raw}\"` };",
    ]);
  });

  it('knowledge/ 的 json 分支判断只余冻结的豁免行（逐行点名，行变形即红）', () => {
    expect(code(knowledgeSource).filter(l => /^(else )?if\s*\(\s*!?options\.json\b/.test(l))).toEqual([
      'if (!options.json) {', // audit 的索引重建策略，理由见本目录 CONTEXT.md「knowledge view 收口模型」
    ]);
  });

  it('knowledge-view.ts 是 json 投影与上色的唯一落点；store 构造唯一落点 = store-access.ts', () => {
    const lines = code(viewSource);
    expect(lines.filter(l => l.includes('JSON.stringify'))).toHaveLength(1);
    expect(lines.filter(l => l.includes('import chalk'))).toHaveLength(1);
    const storeAccess = code(
      fs.readFileSync(path.join(SRC_DIR, 'knowledge', 'store-access.ts'), 'utf-8').split('\n')
    );
    expect(storeAccess.filter(l => /new FileKnowledgeStore\(/.test(l))).toHaveLength(1);
  });

  it('view 模块的 chalk 调用只准出现在角色→样式的单张表里', () => {
    const sites = code(viewSource).filter(l => l.includes('chalk.'));
    for (const line of sites) {
      expect(line).toMatch(/^\w+: chalk\.\w+,$/);
    }
    expect(sites.length).toBeGreaterThan(0);
  });
});

describe('闸 2：9/9 子操作 --json 字段清单冻结', () => {
  for (const sub of SUBS) {
    it(`${sub.name} 的 json 字段清单 = 冻结清单`, async () => {
      const root = fixture();
      try {
        await sub.run(root, io, true);
        const parsed = JSON.parse(io.outText());
        for (const entry of JSON_FIELD_FREEZE[sub.name]) {
          expect({ path: entry.path, keys: keysAt(parsed, entry.path) })
            .toEqual({ path: entry.path, keys: [...entry.keys].sort() });
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it('冻结清单本身覆盖 9 个子命令（漏登记即红）', () => {
    expect(Object.keys(JSON_FIELD_FREEZE).sort()).toEqual(SUBS.map(s => s.name).sort());
  });
});

describe('共享输出口', () => {
  it('JSON 就是 data 的序列化：不加壳、不重排、不删键', () => {
    const data = { b: 1, a: 'x', nested: { list: [1, 2] } };
    const jsonIo = captureIO();
    const result = emitKnowledge(jsonIo, { json: true }, data, () => []);
    expect(jsonIo.outText()).toBe(JSON.stringify(data, null, 2) + '\n');
    expect(result).toEqual({ kind: 'ok' });
  });
});

describe('闸 4：人读视图逐行冻结（改造前基线）', () => {
  for (const sub of SUBS) {
    it(`${sub.name} 的人读输出逐行不变`, async () => {
      const root = fixture();
      const humanIo = captureIO();
      try {
        await sub.run(root, humanIo, false);
        expect(humanIo.outLines().map(l => normalize(root, l))).toEqual(HUMAN_BASELINE[sub.name]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

/**
 * 空知识库态（验收 1 的「每个子操作都有形状断言」的另一半：零条目分支正是两投影
 * 历史上最容易分叉的地方）。以下逐行基线同样取自改造前的实现。
 */
const EMPTY_HUMAN_BASELINE: Record<SubName, string[]> = {
  list: ['知识库为空'],
  search: ['未找到匹配 "autolink" 的知识条目'],
  import: ['📥 开始导入知识 (源: docs)...', '', '✅ 导入完成: 0 条，0 个错误'],
  decay: ['🔄 运行衰减周期...', '✅ 没有需要衰减的知识条目'],
  stats: [
    '📊 知识库统计',
    '',
    '  总计: 0 条 (活跃: 0)',
    '',
    '  按类型:',
    '',
    '  按成熟度:',
    '',
    '  按层级:',
    '',
    '  飞轮指标:',
    '    引用覆盖: 0%',
    '    平均引用: 0',
    '    消费命中率: 0%',
  ],
  audit: [
    '🔍 知识库质量审计...',
    '',
    '  总条目: 0',
    '  健康分: 100/100',
    '',
    '  维度评分:',
    '    D1 结构完整性: 100/100 (0 问题)',
    '    D2 内容质量: 100/100 (0 问题)',
    '    D3 去重有效性: 100/100 (0 问题)',
    '    D4 成熟度健康: 100/100 (0 问题)',
    '    D5 新鲜度: 100/100 (0 问题)',
    '    D6 飞轮验证: 0/100 (0 问题)',
    '    D7 增量存活: 100/100 (0 问题)',
    '',
    '  📇 索引已重建',
  ],
  snapshot: ['✅ 快照已保存: <TMP>/.harness/knowledge/.snapshots/index-<DATE>.json'],
  index: [
    '📇 索引已重建',
    '  路径: <TMP>/.harness/knowledge/_index.md',
    '  条目: 2',
    '  大小: 0.3 KB',
  ],
  health: [
    '🏥 飞轮健康检查',
    '',
    '  健康分: 100/100',
    '  活跃条目: 0',
    '',
    '  数据流状态:',
    '    引用密度: ✓',
    '    新鲜度: ✓',
    '    消费追踪: ○ 未启用',
    '',
    '  飞轮指标:',
    '    引用覆盖: 0%',
    '    平均引用: 0',
    '',
    '  问题 (前 20):',
    '    [info] -: 消费追踪数据不存在（<TMP>/.harness/knowledge/.consumption-stats.json）',
  ],
};

function emptyRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kview-empty-'));
}

describe('闸 4b：空知识库态逐行冻结', () => {
  for (const sub of SUBS) {
    it(`${sub.name} 零条目时的人读输出逐行不变`, async () => {
      const root = emptyRoot();
      const humanIo = captureIO();
      try {
        await sub.run(root, humanIo, false);
        expect(humanIo.outLines().map(l => normalize(root, l))).toEqual(EMPTY_HUMAN_BASELINE[sub.name]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it('零条目态的 --json 仍是同一份 data 的形状（空数组不塌成缺键）', async () => {
    const root = emptyRoot();
    try {
      await knowledgeList({ projectPath: root, json: true }, io);
      expect(lastJsonOutput(io)).toEqual({ total: 0, entries: [] });
      const emptyIo = captureIO();
      await knowledgeDecay({ projectPath: root, json: true }, emptyIo);
      expect(lastJsonOutput(emptyIo)).toEqual({ changes: [] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
