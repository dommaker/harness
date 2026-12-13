/**
 * harness constraints disable —— 约束裸禁用（harness#190，ADR-0032 决策 6.6 的另一侧）
 *
 * 裸禁用 = config.yml `constraints.<id>.enabled:false`，无 retired 墓碑、无知识沉淀
 * （墓碑与沉淀是 retire 专有语义）。与 retire 的分工：
 *
 * - disable：临时停用，幂等 already_disabled，不写沉淀；恢复 = 删 enabled 键
 * - retire：永久退役，写 retired 墓碑 + `constraint-retired-<id>` 沉淀；
 *   对裸 disabled 条目会接管补墓碑+沉淀（constraints-retire.ts 头部注释）
 *
 * 语义与下游消费方 applier 的 applyDisable 对齐（经下游裁定
 * config.yml 归 harness，本命令是下游切换的落点）：
 * 只认内置 + 应用层（.harness/constraints.yml）check 约束（findRetireTarget 同路径，
 * ADR-0033）；写后验证生效集已缩小，失败回滚备份。
 *
 * retired 墓碑不接管不动：已退役条目返回 already_retired（要恢复请 reactivate）。
 * 人确认闸门与 retire/reactivate 同形（ADR-0001 决策 2）：直达必须显式 --yes，
 * 不提供交互模式——禁用是低频点对点操作（同 reactivate 定位）。
 *
 * harness#198：纯执行逻辑（disableConstraint 与结果类型）已搬入
 * `core/constraint-lifecycle` 并上公共 barrel（下游消费方改调库函数，
 * 不再直写 config.yml）；本模块是 CLI 薄壳——打印与人确认闸门。
 */

import { log, logError, processIO, type CommandIO, type CommandResult } from '../command-contract';
import chalk from 'chalk';
import { logCommitHint } from './constraints-retire';
import { disableConstraint, type DisableResult } from '../../core/constraint-lifecycle';
import { recordGovernanceEvent } from '../../monitoring/governance-events';

export { disableConstraint };
export type { DisableStatus, DisableResult } from '../../core/constraint-lifecycle';

export interface ConstraintsDisableOptions {
  projectPath?: string;
  /** 直达模式显式确认（--yes）：与 retire/reactivate 同一道人确认闸门，无此 flag 直达拒绝执行 */
  yes?: boolean;
}

/**
 * 打印单条禁用结果
 */
export function printDisableResult(result: DisableResult, io: CommandIO = processIO, projectRoot?: string): CommandResult {
  switch (result.status) {
    case 'unknown_id':
      log(io, chalk.red(`❌ ${result.id}: 约束不存在（内置与应用层约束中都未找到），未做任何变更`));
      return { kind: 'skip', reason: `${result.id}: 约束不存在，未做任何变更` };
    case 'already_disabled':
      log(io, chalk.yellow(`⚠️  ${result.id}: 已处于禁用状态（config.yml enabled:false 无墓碑），跳过`));
      return { kind: 'skip', reason: `${result.id}: 已处于禁用状态，跳过` };
    case 'already_retired':
      log(io, chalk.yellow(`⚠️  ${result.id}: 已处于退役状态（有 retired 墓碑）——disable 不动墓碑，未做任何变更；要恢复请 harness constraints reactivate ${result.id} --yes`));
      return { kind: 'skip', reason: `${result.id}: 已处于退役状态，未做任何变更` };
    case 'verify_failed':
      logError(io, chalk.red(`❌ ${result.id}: 禁用后约束仍在生效集，写后验证失败，已回滚 config.yml`));
      return { kind: 'fail', reason: `${result.id}: disable 写后验证失败，已回滚 config.yml` };
    case 'disabled': {
      log(io, chalk.green(`✅ ${result.id}: 已禁用（config.yml enabled:false，无 retired 墓碑、无知识沉淀）`));
      log(io, chalk.gray(`   disable 是裸禁用不是退役——恢复：删 config.yml constraints.${result.id} 的 enabled 键；要永久退役走 harness constraints retire ${result.id}（会接管补墓碑+沉淀）`));
      if (projectRoot) logCommitHint(projectRoot, io);
      break;
    }
  }
  return { kind: 'ok' };
}

/**
 * CLI handler: harness constraints disable <id>
 *
 * 人确认闸门与 retire/reactivate 同形：直达必须显式 `--yes`，无 `--yes` 报错 +
 * 非零退出码，不落盘任何文件。无交互模式（点对点操作，同 reactivate）。
 */
export async function constraintsDisable(
  id?: string,
  options: ConstraintsDisableOptions = {},
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const projectRoot = options.projectPath || process.cwd();

  if (!id) {
    logError(io, chalk.red('❌ 用法：harness constraints disable <id> --yes（禁用是点对点操作，无交互模式）'));
    return { kind: 'usage-error', reason: 'disable 缺少约束 id，未做任何变更' };
  }

  if (!options.yes) {
    logError(io,
      chalk.red(`❌ 直达禁用需要显式人确认（与 retire 同一闸门），未做任何变更\n`) +
        `   带 --yes 显式确认直达：harness constraints disable ${id} --yes`
    );
    return { kind: 'usage-error', reason: `直达禁用 ${id} 缺少显式 --yes 人确认，未做任何变更` };
  }

  const result = disableConstraint(projectRoot, id);
  // 反激励信号采集（ADR-0046）：禁用成功落盘治理事件——disable 率是
  // 架构评估 §8.1 的观测项；旁路观测失败不影响命令结果
  if (result.status === 'disabled') {
    try {
      recordGovernanceEvent(projectRoot, {
        schemaVersion: 1,
        kind: 'rule-disabled',
        ruleId: id,
        at: Date.now(),
        source: 'cli',
      });
    } catch {
      // 观测旁路：吞掉（与 trace 旁路同口径——主链不背观测的锅）
    }
  }
  return printDisableResult(result, io, projectRoot);
}
