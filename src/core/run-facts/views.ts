/**
 * 约束逻辑视图（ADR-0044：配置与逻辑视图解耦）
 *
 * gate / workflow / discipline 共用物理配置名册，但下游消费意图不同：
 * - 治理/进化盘面读 **catalog**（登记名册全量，含 discipline 登记记录——
 *   evolution 扫描只读 executable 会让 discipline 从进化视野消失）；
 * - 执行面读 **executable policy**（仅 gate 通道可执行策略 + merged 配置——
 *   治理盘面只读 catalog 会把登记条目误算为已自动阻断）。
 *
 * 两个视图都是 ProjectConfigLoader 之上的薄逻辑层：下游不再各自解析 YAML 猜字段。
 * 双视图混用缺陷（架构评估 §8.9）由各自消费方按语义选择视图规避。
 */

import type {
  Constraint,
  ConstraintChannel,
  ConstraintSeverity,
  ConstraintSource,
} from '../../types/constraint';
import type { MergedConstraintsConfig } from '../../types/project-config';
import { ProjectConfigLoader } from '../project-config-loader';
import { isGateConstraint } from '../constraints/definitions';
import { computePolicyHash } from './run-factory';
import { resolveRunEnv, type RunEnv, type RunTarget } from '../constraints/run-env';

/** 名册条目（catalog 视图的一行；executable 与否按 channel 推导） */
export interface ConstraintCatalogEntry {
  id: string;
  channel: ConstraintChannel;
  severity: ConstraintSeverity;
  rule: string;
  message: string;
  source: ConstraintSource;
  /** 是否进入检查分发（gate 通道 = 可执行；workflow/discipline 仅登记） */
  executable: boolean;
}

/** 约束登记名册（catalog 视图：gate/workflow/discipline 全量，保留名册差异） */
export interface ConstraintCatalog {
  projectPath: string;
  /** 全量登记条目（生效集链路线序） */
  entries: ConstraintCatalogEntry[];
  /** 按 channel 分桶（名册差异的显式表达） */
  channels: Record<ConstraintChannel, ConstraintCatalogEntry[]>;
  /** 诊断：config.yml 中的未知 id 残留 */
  unknownIds: string[];
}

function toEntry(constraint: Constraint): ConstraintCatalogEntry {
  return {
    id: constraint.id,
    channel: constraint.channel ?? 'gate',
    severity: constraint.severity,
    rule: constraint.rule,
    message: constraint.message,
    source: constraint.source ?? 'builtin',
    executable: isGateConstraint(constraint),
  };
}

/** 加载一次 merged config 并按需构建两个视图（本模块唯一的加载点） */
function loadMerged(target: RunTarget): { runEnv: RunEnv; merged: MergedConstraintsConfig } {
  const runEnv = resolveRunEnv(target);
  const loader = new ProjectConfigLoader(runEnv);
  loader.load();
  return { runEnv, merged: loader.mergeConstraints() };
}

/**
 * 读约束登记名册（catalog 视图）
 *
 * @param target 项目根或本 run 的运行级观察面（传 RunEnv = 与本 run 其余消费方
 *   共用同一份 config.yml 读取，ADR-0023 决策 2）
 */
export function readConstraintCatalog(target: RunTarget): ConstraintCatalog {
  const { runEnv, merged } = loadMerged(target);
  const entries = Object.values(merged.constraints).map(toEntry);
  return {
    projectPath: runEnv.projectPath,
    entries,
    channels: {
      gate: entries.filter(e => e.channel === 'gate'),
      workflow: entries.filter(e => e.channel === 'workflow'),
      discipline: entries.filter(e => e.channel === 'discipline'),
    },
    unknownIds: merged.unknownIds ?? [],
  };
}

/** 可执行策略（executable 视图：仅 gate 通道 + merged 配置诊断） */
export interface ExecutablePolicy {
  projectPath: string;
  /** 可执行约束（gate 通道全量，含 source='app'） */
  constraints: Record<string, Constraint>;
  /** merged 配置原样透出（disabled/unknownIds 诊断消费面） */
  merged: MergedConstraintsConfig;
  /** 生效配置内容哈希（与 RunFactory 的 policyHash 同口径：constraints+disabled+unknownIds+执行授权面；视图按缺省执行口径计算） */
  policyHash: string;
}

/**
 * 取可执行策略（executable 视图）
 *
 * 仅含 channel='gate' 的条目——workflow/discipline 不进入检查分发
 * （编排层过滤同口径 isGateConstraint），本视图替下游把这道过滤做掉。
 */
export function getExecutablePolicy(target: RunTarget): ExecutablePolicy {
  const { runEnv, merged } = loadMerged(target);
  const constraints: Record<string, Constraint> = {};
  for (const [id, constraint] of Object.entries(merged.constraints)) {
    if (isGateConstraint(constraint)) constraints[id] = constraint;
  }
  return {
    projectPath: runEnv.projectPath,
    constraints,
    merged,
    policyHash: computePolicyHash(merged),
  };
}
