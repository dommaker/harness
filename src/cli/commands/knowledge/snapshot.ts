import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { emitKnowledge, paint } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeDirOption, KnowledgeOptions } from './shared';

export function knowledgeSnapshot(
  options: KnowledgeOptions & KnowledgeDirOption,
  io: CommandIO = processIO,
): CommandResult {
  const snapshotPath = openKnowledgeStore(options).snapshot();
  return emitKnowledge(io, options, { snapshotPath }, () => [paint(`✅ 快照已保存: ${snapshotPath}`, 'ok')]);
}
