import { KnowledgeLifecycle } from '../../../knowledge/lifecycle';
import type { MaturityChange } from '../../../knowledge/types';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { announce, emitKnowledge, paint } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeOptions } from './shared';

function decayLines(changes: MaturityChange[]): string[] {
  if (changes.length === 0) return [paint('✅ 没有需要衰减的知识条目', 'ok')];
  return [
    paint(`📉 ${changes.length} 条知识发生衰减:`, 'warn'),
    '',
    ...changes.flatMap(change => [
      `  ${change.entryId}: ${paint(change.from, 'error')} → ${paint(change.to, 'ok')}`,
      paint(`    ${change.reason}`, 'muted'),
    ]),
  ];
}

export async function knowledgeDecay(
  options: KnowledgeOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const lifecycle = new KnowledgeLifecycle(openKnowledgeStore(options));
  announce(io, options.json, '🔄 运行衰减周期...');
  const changes = lifecycle.runDecayCycle();
  return emitKnowledge(io, options, { changes }, () => decayLines(changes));
}
