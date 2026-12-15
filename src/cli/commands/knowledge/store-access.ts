import * as os from 'os';
import * as path from 'path';
import { FileKnowledgeStore } from '../../../knowledge/store';

const KNOWLEDGE_DATA_DIR = path.join('.harness', 'knowledge');

export interface KnowledgePathOptions {
  dir?: string;
  projectPath?: string;
}

/** --dir > --project-path > KNOWLEDGE_BASE_DIR > 用户 home 下的缺省目录。 */
export function resolveKnowledgeBaseDir(options: KnowledgePathOptions): string {
  if (options.dir) return options.dir;
  if (options.projectPath) return path.join(options.projectPath, KNOWLEDGE_DATA_DIR);
  if (process.env.KNOWLEDGE_BASE_DIR) return process.env.KNOWLEDGE_BASE_DIR;
  return path.join(os.homedir(), KNOWLEDGE_DATA_DIR);
}

export function openKnowledgeStore(options: KnowledgePathOptions): FileKnowledgeStore {
  return new FileKnowledgeStore({ baseDir: resolveKnowledgeBaseDir(options) });
}
