import * as path from 'path';
import { evaluateFlywheel } from '../../../knowledge/flywheel-metrics';
import { readJsonDocIfExists } from '../../../utils/json-doc';
import type { MaturityLevel } from '../../../knowledge/types';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { emitKnowledge, paint, toneForMaturity } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeOptions } from './shared';

function countLines(counts: Record<string, number>): string[] {
  return Object.entries(counts).map(([key, count]) => `    ${key}: ${count}`);
}

export async function knowledgeStats(
  options: KnowledgeOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const store = openKnowledgeStore(options);
  const entries = store.list({ excludeArchived: false });
  const active = entries.filter(e => e.maturity !== 'archived');
  const byType: Record<string, number> = {};
  const byMaturity: Record<string, number> = {};
  const byLayer: Record<string, number> = {};
  for (const entry of entries) {
    byType[entry.type] = (byType[entry.type] || 0) + 1;
    byMaturity[entry.maturity] = (byMaturity[entry.maturity] || 0) + 1;
    byLayer[entry.layer] = (byLayer[entry.layer] || 0) + 1;
  }

  const stats = readJsonDocIfExists<{ dailyEvents?: number }>(path.join(store.getBaseDir(), '.consumption-stats.json'));
  const metrics = evaluateFlywheel({ entries: active, dailyConsumptionEvents: stats?.dailyEvents || 0 });
  const flywheel = {
    refCoverage: Math.round(metrics.refCoverage * 100),
    avgRefs: Math.round(metrics.avgRefs * 10) / 10,
    consumptionHitRate: Math.round(metrics.consumptionHitRate * 100),
  };
  const data = { total: entries.length, byType, byMaturity, byLayer, flywheel };

  return emitKnowledge(io, options, data, () => [
    paint('📊 知识库统计', 'heading'),
    '',
    paint(`  总计: ${data.total} 条 (活跃: ${active.length})`, 'emph'),
    '',
    paint('  按类型:', 'emph'),
    ...countLines(byType),
    '',
    paint('  按成熟度:', 'emph'),
    ...Object.entries(byMaturity).map(([maturity, count]) =>
      `${paint(`    ${maturity}`, toneForMaturity(maturity as MaturityLevel))}: ${count}`),
    '',
    paint('  按层级:', 'emph'),
    ...countLines(byLayer),
    '',
    paint('  飞轮指标:', 'emph'),
    `    引用覆盖: ${flywheel.refCoverage}%`,
    `    平均引用: ${flywheel.avgRefs}`,
    `    消费命中率: ${flywheel.consumptionHitRate}%`,
  ]);
}
