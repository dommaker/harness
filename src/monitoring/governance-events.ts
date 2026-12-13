/**
 * 治理事件记录/读取（ADR-0046：反激励信号采集）
 *
 * append-only JSONL，写链与 trace 同原语（appendJsonl）。生产点：
 * - constraints disable/reactivate 命令（cli 层薄壳，成功落盘后记录）；
 * - override-granted：**无生产点**（机制未上线，缺口明示——见 types/governance-events.ts）。
 *
 * 只读读取不创建目录；坏行策略 skip 并透传计数（harness#100 同口径）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl, readJsonl } from '../utils/jsonl';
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

/**
 * 读取项目治理事件（只读；目录/文件不存在 → 空 + 0 坏行）
 */
export function readGovernanceEvents(target: RunTarget): {
  events: GovernanceEvent[];
  skippedLines: number;
} {
  const projectPath = typeof target === 'string' ? target : target.projectPath;
  const file = path.resolve(projectPath, GOVERNANCE_EVENTS_FILE);
  // 坏行策略：skip；计数去向：透传给调用方（同 harness#100 口径）
  const { records, skippedLines } = readJsonl<GovernanceEvent>(file, 'skip');
  return { events: records, skippedLines };
}
