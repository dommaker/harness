import * as fs from 'fs';
import * as path from 'path';
import { KnowledgeIndexGenerator } from '../../../knowledge/index-generator';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { emitKnowledge, paint } from '../knowledge-view';
import { openKnowledgeStore, resolveKnowledgeBaseDir } from './store-access';
import type { KnowledgeDirOption, KnowledgeOptions } from './shared';

export function knowledgeIndex(
  options: KnowledgeOptions & KnowledgeDirOption,
  io: CommandIO = processIO,
): CommandResult {
  const baseDir = resolveKnowledgeBaseDir(options);
  const indexPath = path.join(baseDir, '_index.md');
  const beforeSize = fs.existsSync(indexPath) ? fs.statSync(indexPath).size : 0;
  const output = new KnowledgeIndexGenerator(baseDir).regenerate();
  openKnowledgeStore({ dir: baseDir }).rebuildIndex();
  const data = {
    path: indexPath,
    entries: output.split('\n').filter(line => !line.startsWith('#')).length,
    size: Buffer.byteLength(output, 'utf-8'),
    previousSize: beforeSize,
  };
  return emitKnowledge(io, options, data, () => [
    paint('📇 索引已重建', 'heading'),
    paint(`  路径: ${indexPath}`, 'muted'),
    paint(`  条目: ${data.entries}`, 'ok'),
    paint(`  大小: ${(data.size / 1024).toFixed(1)} KB`, 'ok'),
    ...(beforeSize > 0
      ? [paint(`  旧大小: ${(beforeSize / 1024).toFixed(1)} KB`, 'muted')]
      : []),
  ]);
}
