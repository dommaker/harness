import type { KnowledgeEntry, KnowledgeSubsystem, MaturityLevel, QueryFilter } from '../../../knowledge/types';
import { MATURITY_LEVELS } from '../../../knowledge/types';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { emitKnowledge, paint, toneForMaturity } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeOptions } from './shared';

const KNOWLEDGE_SUBSYSTEMS: readonly KnowledgeSubsystem[] = ['model', 'decision', 'guideline', 'pitfall', 'process', 'architecture'];

function listFilter(options: KnowledgeListOptions): QueryFilter {
  const filter: QueryFilter = { excludeArchived: false };
  if (options.type) filter.types = options.type.split(',') as KnowledgeSubsystem[];
  if (options.maturity) filter.maturity = options.maturity.split(',') as MaturityLevel[];
  if (options.tag) filter.tags = options.tag.split(',');
  return filter;
}

function validateEnumFlag(flag: string, raw: string | undefined, allowed: readonly string[]) {
  if (raw === undefined) return { ok: true as const };
  const bad = raw.split(',').filter(v => !allowed.includes(v));
  return bad.length === 0
    ? { ok: true as const }
    : { ok: false as const, reason: `knowledge list ${flag} 非法值: ${bad.join(', ')}（可用: ${allowed.join(', ')}）` };
}

export interface KnowledgeListOptions extends KnowledgeOptions {
  type?: string;
  maturity?: string;
  tag?: string;
}

function listLines(entries: KnowledgeEntry[]): string[] {
  if (entries.length === 0) return [paint('知识库为空', 'warn')];
  return [
    paint(`📚 知识库 (${entries.length} 条)`, 'heading'),
    '',
    ...entries.flatMap(entry => [
      `  ${paint(`[${entry.maturity}]`, toneForMaturity(entry.maturity))}${paint(` ${entry.title}`, 'emph')}`,
      paint(`    id: ${entry.id} | type: ${entry.type} | layer: ${entry.layer}`, 'muted'),
      ...(entry.tags.length > 0 ? [paint(`    tags: ${entry.tags.join(', ')}`, 'muted')] : []),
    ]),
  ];
}

export async function knowledgeList(
  options: KnowledgeListOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const typeCheck = validateEnumFlag('--type', options.type, KNOWLEDGE_SUBSYSTEMS);
  if (!typeCheck.ok) return { kind: 'usage-error', reason: typeCheck.reason };
  const maturityCheck = validateEnumFlag('--maturity', options.maturity, MATURITY_LEVELS);
  if (!maturityCheck.ok) return { kind: 'usage-error', reason: maturityCheck.reason };

  const entries = openKnowledgeStore(options).list(listFilter(options));
  return emitKnowledge(io, options, { total: entries.length, entries }, () => listLines(entries));
}
