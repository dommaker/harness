/**
 * 治理事件记录（ADR-0046：反激励信号采集）
 *
 * append-only JSONL，写链与 trace 同原语（appendJsonl）。生产点：
 * constraints disable/reactivate 命令（cli 层薄壳，成功落盘后记录）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl } from '../utils/jsonl';
import {
  GOVERNANCE_EVENTS_FILE,
  type GovernanceEvent,
} from '../types/governance-events';
import type { RunTarget } from '../core/constraints/run-env';

/**
 * 记录一条治理事件（项目相对路径锚 projectPath）
 *
 * 写失败不让命令失败——治理观测是旁路信号，不进约束检查主链
 * （fail-fast 口径只管配置/正本，不管观测旁路）。
 */
export function recordGovernanceEvent(target: RunTarget, event: GovernanceEvent): void {
  const projectPath = typeof target === 'string' ? target : target.projectPath;
  const file = path.resolve(projectPath, GOVERNANCE_EVENTS_FILE);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  appendJsonl(file, event);
}
