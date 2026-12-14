/** 六个门禁命令共用的结果映射与人类视图。 */

import chalk from 'chalk';
import { errorMessage } from '../utils/error';
import type { GateResult } from '../types/gate';
import { log, type CommandIO, type CommandResult } from './command-contract';

export interface GateCommandView {
  /** 与注册表一致，决定失败 reason 的前缀 */
  gateId: string;
  /** 横幅用词，如「代码审查门控」「验收标准」 */
  label: string;
  /** 通过时追加的指标行；空串表示空行 */
  onPass?: (result: GateResult) => string[];
  /** 未通过时在原因行之后追加的详情行 */
  onFail?: (result: GateResult) => string[];
}

export function gateCommandResult(gateId: string, result: GateResult): CommandResult {
  return result.passed
    ? { kind: 'ok' }
    : { kind: 'fail', reason: `${gateId} gate denied: ${result.message}` };
}

export function reportGateResult(
  io: CommandIO,
  view: GateCommandView,
  result: GateResult,
): CommandResult {
  log(io);
  if (result.passed) {
    log(io, chalk.green(`✅ ${view.label}检查通过`));
    for (const line of view.onPass?.(result) ?? []) log(io, line);
  } else {
    log(io, chalk.red(`❌ ${view.label}检查失败`));
    log(io, chalk.red(`   ${result.message}`));
    for (const line of view.onFail?.(result) ?? []) log(io, line);
  }
  return gateCommandResult(view.gateId, result);
}

/** 门禁之外的 git/fs 异常 → 出错横幅 + fail。 */
export function reportGateError(
  io: CommandIO,
  gateId: string,
  label: string,
  error: unknown,
  extra?: (message: string) => string[],
): CommandResult {
  const message = errorMessage(error);
  log(io);
  log(io, chalk.red(`❌ ${label}检查出错`));
  log(io, chalk.red(`   ${message}`));
  for (const line of extra?.(message) ?? []) log(io, line);
  return { kind: 'fail', reason: `${gateId} gate error: ${message}` };
}
