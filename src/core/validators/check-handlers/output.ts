/**
 * 检查点 output_* 族处理器（工单 23；ADR-0045 Phase 3 收口）
 *
 * 修复（工单 23 / 工单 06 决议）：output_* 族此前只读 context.output，
 * 从不执行 config.command——dogfooding 的 no-console 检查点因此形同虚设。
 * 现语义：context.output 已提供则用之；否则执行 config.command 取其 stdout。
 * expected/content 为空串时按「输出应为空」判定（'' 恒被 includes 匹配的老 bug 移除）。
 *
 * 命令执行经 CommandExecutionPolicy（不再各自 execAsync 绕过，ADR-0045 Phase 3）：
 * readOnly 三态 skipped；非零退出照旧普通失败（completed + fail）；
 * spawn 启动失败/超时译成工具故障（toolFailed，事实层 execution='failed'）。
 */

import { errorMessage } from '../../../utils/error';
import { failResult } from './fail-result';
import { createCommandExecutionPolicy, DEFAULT_INTERNAL_TIMEOUT_MS } from '../../command-execution-policy';
import type {
  OutputContentCheck,
  OutputMatchesCheck,
  JsonPathCheck,
  CheckResult,
  CheckpointContext,
  CheckpointToolFailureCode,
} from '../../../types/checkpoint';

/** output_* 三族共享的 check 形状（resolveOutput 读可选 config.command） */
type OutputCheck = OutputContentCheck | OutputMatchesCheck | JsonPathCheck;

/** 工具故障分流：resolveOutput 报出时各 output_* 族译成 toolFailed 结果 */
interface ToolFailure {
  reasonCode: CheckpointToolFailureCode;
  detail: string;
}

export function stringifyOutput(output: unknown): string {
  if (typeof output === 'string') {
    return output;
  }
  if (output === null || output === undefined) {
    return '';
  }
  return JSON.stringify(output);
}

/**
 * 取得待检查的输出：context.output 优先；未提供且配置了 command 时经策略执行之。
 * 返回 [输出文本, 命令执行错误（若有）, 工具故障（若有）]
 *
 * read-only 策略（D3）：context.output 未提供且需执行 command 时，不执行，
 * 返回 skipped 原因（三态），由各 output_* 族译成 skipped 的 CheckResult。
 *
 * 失败口径（ADR-0045 Phase 3）：
 * - 非零退出 = 普通失败（commandError，completed + fail，不误标工具故障）；
 * - spawn 启动失败 / 超时 = 工具故障（toolFailure，事实层 execution='failed'）。
 */
async function resolveOutput(
  check: OutputCheck,
  context: CheckpointContext
): Promise<{ output: string; commandError?: string; skipReason?: string; toolFailure?: ToolFailure }> {
  if (context.output !== undefined && context.output !== null) {
    return { output: stringifyOutput(context.output) };
  }
  const command = check.config.command;
  if (typeof command === 'string' && command.length > 0) {
    const policy = context.commandPolicy ?? createCommandExecutionPolicy();
    if (policy.readOnly) {
      return { output: '', skipReason: policy.skipReason(command) };
    }
    try {
      const result = await policy.execute(command, context.workdir, check.config.timeout ?? DEFAULT_INTERNAL_TIMEOUT_MS);
      if (result.spawnError) {
        return { output: '', toolFailure: { reasonCode: 'CommandSpawnFailed', detail: result.spawnError } };
      }
      if (result.timedOut) {
        return { output: '', toolFailure: { reasonCode: 'CommandTimedOut', detail: `命令超时已终止: ${command}` } };
      }
      if (result.code !== 0) {
        // 非零退出：普通失败（与旧 execAsync 拒绝语义一致，文本即诊断）
        const detail = result.stderr.trim() ? `exit code ${result.code}\n${result.stderr.trim()}` : `exit code ${result.code}`;
        return { output: '', commandError: detail };
      }
      return { output: result.stdout };
    } catch (error) {
      // 执行口自身抛错（非预期路径）：工具故障口径回带
      return { output: '', toolFailure: { reasonCode: 'CommandSpawnFailed', detail: errorMessage(error) } };
    }
  }
  return { output: '' };
}

/** output_* 族共用的 read-only 跳过结果（resolveOutput 报出 skipReason 时） */
function skippedFromResolve(checkId: string, command: string | undefined, skipReason: string): CheckResult {
  return {
    checkId,
    passed: false,
    skipped: true,
    skipReason,
    message: `跳过检查（命令未执行）: ${command ?? ''}`,
  };
}

/** output_* 族共用的工具故障结果（resolveOutput 报出 toolFailure 时） */
function toolFailureFromResolve(
  checkId: string,
  command: string | undefined,
  toolFailure: ToolFailure
): CheckResult {
  const message = `命令执行失败: ${command ?? ''}`;
  return {
    checkId,
    passed: false,
    toolFailed: true,
    reasonCode: toolFailure.reasonCode,
    message,
    actual: toolFailure.detail,
    expected: 'exit code 0',
    error: toolFailure.detail,
  };
}

/** output_* 族共用的命令失败结果（resolveOutput 报出 commandError 时，普通失败口径） */
function commandErrorResult(checkId: string, command: string | undefined, commandError: string): CheckResult {
  return failResult(checkId, `命令执行失败: ${command ?? ''}`, commandError, 'exit code 0');
}

export async function checkOutputContains(check: OutputContentCheck, context: CheckpointContext): Promise<CheckResult> {
  const { output, commandError, skipReason, toolFailure } = await resolveOutput(check, context);
  if (skipReason) return skippedFromResolve(check.id, check.config.command, skipReason);
  if (toolFailure) return toolFailureFromResolve(check.id, check.config.command, toolFailure);
  if (commandError) {
    return commandErrorResult(check.id, check.config.command, commandError);
  }

  const content = check.config.content || String(check.config.expected || '');
  // 空内容恒真（包含空串无意义）
  const contains = content === '' ? true : output.includes(content);

  return {
    checkId: check.id,
    passed: contains,
    message: contains ? `输出包含内容: ${content}` : `输出不包含内容: ${content}`,
    actual: contains,
    expected: true,
  };
}

export async function checkOutputNotContains(check: OutputContentCheck, context: CheckpointContext): Promise<CheckResult> {
  const { output, commandError, skipReason, toolFailure } = await resolveOutput(check, context);
  if (skipReason) return skippedFromResolve(check.id, check.config.command, skipReason);
  if (toolFailure) return toolFailureFromResolve(check.id, check.config.command, toolFailure);
  if (commandError) {
    return commandErrorResult(check.id, check.config.command, commandError);
  }

  const content = check.config.content || String(check.config.expected || '');
  // 空内容 → 语义为「输出应为空」（修复 '' 恒被 includes 匹配的老 bug）
  const notContains = content === '' ? output.trim().length === 0 : !output.includes(content);

  return {
    checkId: check.id,
    passed: notContains,
    message: notContains ? `输出不包含内容: ${content}` : `输出包含内容: ${content}`,
    actual: !notContains,
    expected: false,
  };
}

export async function checkOutputMatches(check: OutputMatchesCheck, context: CheckpointContext): Promise<CheckResult> {
  const { output, commandError, skipReason, toolFailure } = await resolveOutput(check, context);
  if (skipReason) return skippedFromResolve(check.id, check.config.command, skipReason);
  if (toolFailure) return toolFailureFromResolve(check.id, check.config.command, toolFailure);
  if (commandError) {
    return commandErrorResult(check.id, check.config.command, commandError);
  }

  const pattern = check.config.pattern;
  const regex = new RegExp(pattern, 'gm');
  const matches = regex.test(output);

  return {
    checkId: check.id,
    passed: matches,
    message: matches ? `输出匹配正则: ${pattern}` : `输出不匹配正则: ${pattern}`,
    actual: matches,
    expected: true,
  };
}

export async function checkJsonPath(check: JsonPathCheck, context: CheckpointContext): Promise<CheckResult> {
  const jsonPath = check.config.jsonPath;
  const expected = check.config.expected;

  let actual: unknown;
  try {
    actual = getJsonValue(context.output, jsonPath);
  } catch (error) {
    return {
      checkId: check.id,
      passed: false,
      message: `JSON 路径无效: ${jsonPath}`,
      actual: null,
      expected,
      error: (error as Error).message,
    };
  }

  const matches = JSON.stringify(actual) === JSON.stringify(expected);

  return {
    checkId: check.id,
    passed: matches,
    message: matches ? `JSON 路径匹配: ${jsonPath}` : `JSON 路径不匹配: ${jsonPath}`,
    actual,
    expected,
  };
}

function getJsonValue(obj: unknown, jsonPath: string): unknown {
  const parts = jsonPath.split('.');
  let current = obj;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}
