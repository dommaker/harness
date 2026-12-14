/**
 * 治理事件类型（ADR-0046：反激励信号采集形状）
 *
 * 反激励观测（架构评估 §8.1–8.3）需要的四类信号中：
 * - `operation`：trace 行已携带（ExecutionTrace.operation）——已采集；
 * - `changedFiles=[]`：trace 行 v2 字段 changedFilesCount——已采集（接线时）；
 * - `rule-disabled` / `rule-reactivated`：本文件的 disable/reactivate 事件——
 *   已由 constraints disable/reactivate 命令落盘（`.harness/logs/governance-events.log`）。
 *   未实现的 override 机制不预留事件形状。
 *
 * 事件是 append-only JSONL（与 trace 同写链）。
 */

/**
 * 治理事件文件路径（项目相对片段——不是可直接打开的路径；
 * 读写双方锚 projectPath，同 DEFAULT_TRACE_FILE 口径）
 */
export const GOVERNANCE_EVENTS_FILE = '.harness/logs/governance-events.log';

/**
 * 规则禁用事件（harness constraints disable --yes 成功时落盘）
 */
export interface RuleDisabledEvent {
  schemaVersion: 1;
  kind: 'rule-disabled';
  ruleId: string;
  /** 事件时刻（Unix ms） */
  at: number;
  /** 当前唯一写入来源 */
  source: 'cli';
}

/**
 * 规则复活事件（harness constraints reactivate --yes 成功时落盘）
 */
export interface RuleReactivatedEvent {
  schemaVersion: 1;
  kind: 'rule-reactivated';
  ruleId: string;
  at: number;
  source: 'cli';
}

export type GovernanceEvent = RuleDisabledEvent | RuleReactivatedEvent;
