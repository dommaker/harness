/**
 * 检查点 command_* 族处理器（工单 23；ADR-0045 Phase 3 收口）
 *
 * 命令执行一律经 CommandExecutionPolicy（不再各自 spawn/execAsync 绕过）：
 * - readOnly：三态 skipped（原因由策略统一措辞，handler 只透传）
 * - command_success：走策略内部执行口 runForExitCode（退出码判定 + 4KiB 末段
 *   输出契约，不受输出体量左右）
 * - command_output：走策略 execute 口取 stdout；非零退出照旧判失败
 *   （旧 execAsync 拒绝语义），spawn 启动失败/超时译成工具故障
 * - 工具故障（spawnError/timedOut）→ CheckResult.toolFailed + reasonCode：
 *   事实层映射 execution='failed'（executionSuccessful=false），与对象检查
 *   fail（completed + fail）分开
 */

import { errorMessage } from '../../../utils/error';
import { failResult } from './fail-result';
import { createCommandExecutionPolicy, DEFAULT_INTERNAL_TIMEOUT_MS } from '../../command-execution-policy';
import type {
  CommandSuccessCheck,
  CommandOutputCheck,
  CheckResult,
  CheckpointContext,
  CheckpointToolFailureCode,
} from '../../../types/checkpoint';
import type { CommandExecutionPolicy } from '../../../types/command-execution-policy';

/** 消费方未注入策略时缺省真实执行（库直调兼容；readOnly 语义只来自注入的策略） */
function policyFor(context: CheckpointContext): CommandExecutionPolicy {
  return context.commandPolicy ?? createCommandExecutionPolicy();
}

/**
 * read-only 策略跳过：声明命令未执行，三态 skipped（passed=false + skipReason）。
 * 跳过原因由策略统一措辞，handler 只透传。
 */
function skippedForReadOnly(checkId: string, command: string, policy: CommandExecutionPolicy): CheckResult {
  return {
    checkId,
    passed: false,
    skipped: true,
    skipReason: policy.skipReason(command),
    message: `跳过检查（命令未执行）: ${command}`,
  };
}

/** 工具/执行通道故障结果：事实层映射 execution='failed'，与普通 fail 分开 */
function toolFailureResult(
  checkId: string,
  message: string,
  detail: string,
  expected: unknown,
  reasonCode: CheckpointToolFailureCode
): CheckResult {
  return {
    checkId,
    passed: false,
    toolFailed: true,
    reasonCode,
    message,
    actual: detail,
    expected,
    error: detail,
  };
}

export async function checkCommandSuccess(check: CommandSuccessCheck, context: CheckpointContext): Promise<CheckResult> {
  const command = check.config.command;
  const policy = policyFor(context);

  if (policy.readOnly) return skippedForReadOnly(check.id, command, policy);

  try {
    const { code, tail, timedOut, spawnError } = await policy.runForExitCode(command, context.workdir, check.config.timeout);
    if (spawnError) {
      // 命令从未启动（shell 不可用等）：执行通道故障，不是对象失败
      return toolFailureResult(check.id, `命令执行失败: ${command}`, spawnError, 'exit code 0', 'CommandSpawnFailed');
    }
    if (timedOut) {
      return toolFailureResult(check.id, `命令超时已终止: ${command}`, `命令超时（>${check.config.timeout ?? DEFAULT_INTERNAL_TIMEOUT_MS}ms）已终止`, 'exit code 0', 'CommandTimedOut');
    }
    if (code === 0) {
      return {
        checkId: check.id,
        passed: true,
        message: `命令执行成功: ${command}`,
        actual: 'exit code 0',
        expected: 'exit code 0',
      };
    }
    return {
      checkId: check.id,
      passed: false,
      message: `命令执行失败: ${command}（退出码 ${code}）`,
      actual: `exit code ${code}`,
      expected: 'exit code 0',
      error: tail ? `输出末段:\n${tail}` : `exit code ${code}`,
    };
  } catch (error) {
    // 执行口自身抛错（非预期路径）：与 spawn 失败同口径，工具故障回带
    return toolFailureResult(check.id, `命令执行失败: ${command}`, errorMessage(error), 'exit code 0', 'CommandSpawnFailed');
  }
}

export async function checkCommandOutput(check: CommandOutputCheck, context: CheckpointContext): Promise<CheckResult> {
  const command = check.config.command;
  const expected = String(check.config.expected);
  const policy = policyFor(context);

  if (policy.readOnly) return skippedForReadOnly(check.id, command, policy);

  try {
    const result = await policy.execute(command, context.workdir, check.config.timeout ?? DEFAULT_INTERNAL_TIMEOUT_MS);
    if (result.spawnError) {
      return toolFailureResult(check.id, `命令执行失败: ${command}`, result.spawnError, expected, 'CommandSpawnFailed');
    }
    if (result.timedOut) {
      return toolFailureResult(check.id, `命令超时已终止: ${command}`, `命令超时已终止: ${command}`, expected, 'CommandTimedOut');
    }
    if (result.code !== 0) {
      // 非零退出：普通失败（completed + fail），不误标工具故障——与旧 execAsync
      // 拒绝语义一致，message 保持「命令执行失败」口径
      const detail = result.stderr.trim() ? `exit code ${result.code}\n${result.stderr.trim()}` : `exit code ${result.code}`;
      return failResult(check.id, `命令执行失败: ${command}`, detail, expected);
    }
    const actual = result.stdout.trim();
    const matches = actual.includes(expected);

    return {
      checkId: check.id,
      passed: matches,
      message: matches ? `命令输出匹配: ${expected}` : `命令输出不匹配: ${expected}`,
      actual,
      expected,
    };
  } catch (error) {
    return toolFailureResult(check.id, `命令执行失败: ${command}`, errorMessage(error), expected, 'CommandSpawnFailed');
  }
}
