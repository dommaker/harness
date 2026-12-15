import { KnowledgeQuery } from '../../../knowledge/query';
import type { KnowledgeEntry } from '../../../knowledge/types';
import { logError, processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { parseNumericFlagOrReport } from '../../../utils/numeric-flag';
import { emitKnowledge, paint } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeOptions } from './shared';
function searchLines(query: string, matched: KnowledgeEntry[]): string[] {
  if (matched.length === 0) return [paint(`未找到匹配 "${query}" 的知识条目`, 'warn')];
  return [
    paint(`🔍 搜索 "${query}" (${matched.length} 条结果)`, 'heading'),
    '',
    ...matched.flatMap(entry => {
      const preview = entry.content.slice(0, 100).replace(/\n/g, ' ') + (entry.content.length > 100 ? '...' : '');
      return [
        `${paint(`  ${entry.title}`, 'emph')}${paint(` [${entry.maturity}]`, 'muted')}`,
        paint(`    ${preview}`, 'muted'),
      ];
    }),
  ];
}

export async function knowledgeSearchCommand(
  positionals: (string | undefined)[],
  options: KnowledgeOptions & Record<string, unknown>,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const query = positionals[0];
  if (!query) {
    logError(io, '请提供搜索关键词');
    return { kind: 'usage-error', reason: 'knowledge search 缺少关键词位置参数' };
  }
  const limit = parseNumericFlagOrReport(io, '--limit', options.limit as string | undefined, 'int');
  if (!limit.ok) {
    return { kind: 'usage-error', reason: `knowledge search --limit 非法限制: "${limit.raw}"` };
  }
  const text = String(query);
  const matched = new KnowledgeQuery(openKnowledgeStore(options)).search(text, { limit: limit.value ?? 20 });
  return emitKnowledge(io, options, { query: text, total: matched.length, entries: matched }, () => searchLines(text, matched));
}
