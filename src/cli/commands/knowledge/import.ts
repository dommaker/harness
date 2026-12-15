import { ColdStartImporter } from '../../../knowledge/cold-start';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { announce, emitKnowledge, paint } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeOptions } from './shared';

const IMPORT_SOURCES = ['code', 'git', 'docs', 'manual'] as const;
type ImportOutcome = Awaited<ReturnType<ColdStartImporter['importAll']>>;

function importLines(data: { totalImported: number; totalErrors: number; results: ImportOutcome }): string[] {
  return [
    ...data.results.flatMap(result => [
      ...(result.entries.length > 0
        ? [paint(`  ✅ ${result.source.type}: ${result.entries.length} 条`, 'ok')]
        : []),
      ...result.errors.map(error => paint(`  ❌ ${result.source.type}: ${error.message}`, 'error')),
    ]),
    '',
    paint(`✅ 导入完成: ${data.totalImported} 条，${data.totalErrors} 个错误`, 'ok'),
  ];
}

export async function knowledgeImport(
  options: KnowledgeOptions & { sources?: string; reset?: boolean },
  io: CommandIO = processIO,
): Promise<CommandResult> {
  if (options.sources !== undefined) {
    const bad = options.sources.split(',').filter(v => !(IMPORT_SOURCES as readonly string[]).includes(v));
    if (bad.length > 0) return {
      kind: 'usage-error',
      reason: `knowledge import --sources 非法值: ${bad.join(', ')}（可用: ${IMPORT_SOURCES.join(', ')}）`,
    };
  }

  const store = openKnowledgeStore(options);
  const sources = options.sources
    ? options.sources.split(',') as Array<'code' | 'git' | 'docs' | 'manual'>
    : ['code', 'git', 'docs'] as Array<'code' | 'git' | 'docs'>;
  const importer = new ColdStartImporter({
    projectRoot: options.projectPath || process.cwd(),
    store,
    sources,
  });
  if (options.reset) {
    importer.resetState();
    announce(io, options.json, '🔄 已重置导入状态', 'warn');
  }
  announce(io, options.json, `📥 开始导入知识 (源: ${sources.join(', ')})...`);
  const results = await importer.importAll();
  const data = {
    totalImported: results.reduce((sum, r) => sum + r.entries.length, 0),
    totalErrors: results.reduce((sum, r) => sum + r.errors.length, 0),
    results,
  };
  return emitKnowledge(io, options, data, importLines);
}
