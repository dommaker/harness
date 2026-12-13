/**
 * 治理事件类型（ADR-0046：反激励信号采集形状）
 *
 * 反激励观测（架构评估 §8.1–8.3）需要的四类信号中：
 * - `operation`：trace 行已携带（ExecutionTrace.operation）——已采集；
 * - `changedFiles=[]`：trace 行 v2 字段 changedFilesCount——已采集（接线时）；
 * - `rule-disabled` / `rule-reactivated`：本文件的 disable/reactivate 事件——
 *   已由 constraints disable/reactivate 命令落盘（`.harness/logs/governance-events.log`）；
 * - `override-granted`：**只定形状，无生产者**——政策 override 机制本身尚未上线，
 *   不得声称已采集（缺口明示，见 ADR-0046「采集缺口」）。
 *
 * 事件是 append-only JSONL（与 trace 同写链），读侧经 monitoring 的
 * readGovernanceEvents()。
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
  /** 触发来源（缺省 'cli'；未来 HTTP/MCP 入口接线时填充） */
  source?: 'cli' | 'http' | 'mcp' | 'library';
}

/**
 * 规则复活事件（harness constraints reactivate --yes 成功时落盘）
 */
export interface RuleReactivatedEvent {
  schemaVersion: 1;
  kind: 'rule-reactivated';
  ruleId: string;
  at: number;
  source?: 'cli' | 'http' | 'mcp' | 'library';
}

/**
 * 政策 override 授权事件（ADR-0044 回滚原则：放行一律走显式、带作用域与
 * 过期时间的政策 override）
 *
 * ⚠️ 当前**无生产者**：政策 override 机制未上线，本事件只定义采集形状——
 * 消费方（治理统计）读到本文件无 override-granted 行 = 「没有发生过」，
 * 不能反推「采集已上线受控」。
 */
export interface OverrideGrantedEvent {
  schemaVersion: 1;
  kind: 'override-granted';
  ruleId: string;
  at: number;
  source?: 'cli' | 'http' | 'mcp' | 'library';
  /** 作用域（如 changeSet / 分支 / runId）——override 只改政策放行，不改写原始事实 */
  scope: string;
  /** 过期时刻（Unix ms）——过期未清理数是反激励观测项 */
  expiresAt: number;
  /** 授权理由（人读） */
  reason?: string;
}

export type GovernanceEvent =
  | RuleDisabledEvent
  | RuleReactivatedEvent
  | OverrideGrantedEvent;
