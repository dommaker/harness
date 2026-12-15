/**
 * 统一命令执行策略（D3，P0.5 Phase 1 副作用授权）
 *
 * check / validate / report 三命令共用同一授权与跳过语义：
 * - createCommandExecutionPolicy：CLI 组合根唯一创建点。readOnly 缺省 false =
 *   默认执行（Phase 1 不改默认行为）；execute 缺省 = 真实 spawn 执行
 *   （由 exec 模板迁入，detached 进程组、超时 SIGKILL、8KiB 流截断语义逐字不动）
 * - skipReason：read-only 跳过原因唯一措辞来源（消费方只透传）
 * - 检查点 command_success / command_output / 带 command 的 output_* 族自 Phase 3
 *   （ADR-0045）全部经本策略执行，不得各自 spawn/execAsync 绕过：command_success
 *   走内部执行口 runForExitCode（退出码判定 + 4KiB 末段输出契约），其余命令族走
 *   execute 口；spawn 启动失败/超时等执行通道故障由消费方译成 toolFailed，
 *   与对象检查 fail 分开（事实层 execution='failed'）
 * - onExecuted（内部钩子）：任一执行口真实完成后回调，createRun 据此推进
 *   项目快照观察代际（副作用后文件缓存失效）；read-only 零执行不触发
 * - 命令发现（plan*）：项目 YAML 声明命令的清单数据源 + 人读渲染（formatCommandPlan），
 *   三命令共享，不各抄一份。清单只收**会执行**的声明命令：
 *   约束侧 = gate 通道 checker=exec + params.command；检查点侧 = command_success /
 *   command_output 的 config.command + 带 command 的 output_contains /
 *   output_not_contains / output_matches（json_path 当前不执行 command，不纳入）
 * - HTTP（http_status/http_body 的 fetch）是网络请求不是命令执行通道，不纳入清单、
 *   不受 read-only 跳过；custom handlers 与 harness 自身 git 取证同理不混入
 */

import { spawn } from 'child_process';
import type {
  CommandExecutionPolicy,
  CommandExecutor,
  CommandExitResult,
  CommandPlanItem,
  ExecutedCommand,
} from '../types/command-execution-policy';
import type { Constraint, ConstraintContext } from '../types/constraint';
import type { Checkpoint, CheckpointCheck } from '../types/checkpoint';
import { isGateConstraint } from './constraints/definitions';
import { matchesTrigger } from './constraints/triggers';

/** stdout/stderr 各自保留的字符上限（超出只记截断标记，不拖垮证据面与 trace） */
const MAX_STREAM_CHARS = 8_192;

/** command_success 内部执行口（runForExitCode）失败时回带的输出末段字节数（回归钉：判成败只看退出码，末段够诊断即可） */
const FAILURE_TAIL_BYTES = 4096;

/**
 * 内部执行口缺省超时（毫秒）：检查点命令此前无超时（挂死即挂死），Phase 3 经策略
 * 收口时补上失控保护。唯一正本——检查点 command_* 消费方的缺省回退一律引本常量，
 * 不得另写字面量（三处漂移回修）
 */
export const DEFAULT_INTERNAL_TIMEOUT_MS = 300_000;

interface ShellExecution {
  execution: ExecutedCommand;
  tail: string;
}

/** 进程管理只此一份；两种执行口分别消费首段分流通和末段合并流。 */
function spawnShell(command: string, cwd: string, timeoutMs: number): Promise<ShellExecution> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, detached: true });
    let stdout = '';
    let stderr = '';
    let tail = Buffer.alloc(0);
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const collect = (chunk: Buffer, current: string): string => {
      const merged = Buffer.concat([tail, chunk]);
      tail = merged.length > FAILURE_TAIL_BYTES ? merged.subarray(merged.length - FAILURE_TAIL_BYTES) : merged;
      if (current.length >= MAX_STREAM_CHARS) {
        truncated = true;
        return current;
      }
      const next = current + chunk.toString('utf-8');
      if (next.length > MAX_STREAM_CHARS) truncated = true;
      return next.slice(0, MAX_STREAM_CHARS);
    };

    const finish = (partial: { code: number | null; signal: NodeJS.Signals | null; spawnError?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        execution: { ...partial, timedOut, stdout, stderr, truncated },
        tail: tail.toString('utf8').trim(),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => { stdout = collect(chunk, stdout); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = collect(chunk, stderr); });
    child.on('error', (err) => finish({ code: null, signal: null, spawnError: err.message }));
    child.on('close', (code, signal) => finish({ code, signal }));
  });
}

/** 默认执行口：stdout/stderr 各保留首段 8KiB。 */
export function runShellCommand(command: string, cwd: string, timeoutMs: number): Promise<ExecutedCommand> {
  return spawnShell(command, cwd, timeoutMs).then(({ execution }) => execution);
}

/** command_success 执行口：只看退出码，合并流只保留末尾 4KiB。 */
export function runShellCommandForExitCode(command: string, cwd: string, timeoutMs: number): Promise<CommandExitResult> {
  return spawnShell(command, cwd, timeoutMs).then(({ execution, tail }) => ({
    code: execution.code === null ? 1 : execution.code,
    tail,
    timedOut: execution.timedOut,
    spawnError: execution.spawnError,
  }));
}

/**
 * 创建统一命令执行策略（CLI 组合根唯一创建点）
 *
 * - readOnly 缺省 false：默认执行（Phase 1 不改变默认行为）
 * - execute 注入 = 执行缝（测试注入计数替身，证明 read-only 下零调用；
 *   普通模式证明经替身真实执行）
 * - 库调用方不创建策略 = 消费方缺省默认执行（行为兼容）
 * - onExecuted（内部钩子，createRun 接线）：任一执行口真实完成后回调——
 *   推进项目快照观察代际（ADR-0045 Phase 3）。read-only/未授权零执行，回调不触发
 */
export function createCommandExecutionPolicy(options?: {
  readOnly?: boolean;
  execute?: CommandExecutor;
  onExecuted?: () => void;
}): CommandExecutionPolicy {
  const injected = options?.execute;
  const execute = injected ?? runShellCommand;
  const notify = options?.onExecuted ?? (() => undefined);
  return {
    readOnly: options?.readOnly ?? false,
    skipReason: (command) => `--read-only：跳过命令执行（未执行）：${command}`,
    execute: async (command, cwd, timeoutMs) => {
      const result = await execute(command, cwd, timeoutMs);
      notify();
      return result;
    },
    runForExitCode: injected
      ? async (command, cwd, timeoutMs = DEFAULT_INTERNAL_TIMEOUT_MS) => {
          // 注入执行缝：command_success 同样经替身（零执行证明、计数断言都覆盖本族）。
          // 末段由替身回流的 stdout/stderr 近似合成（真实路径才是 4KiB 字节级末段契约）。
          const result = await injected(command, cwd, timeoutMs);
          notify();
          return {
            code: result.code === null ? 1 : result.code,
            tail: (result.stdout + result.stderr).slice(-FAILURE_TAIL_BYTES).trim(),
            timedOut: result.timedOut,
            spawnError: result.spawnError,
          };
        }
      : async (command, cwd, timeoutMs = DEFAULT_INTERNAL_TIMEOUT_MS) => {
          const result = await runShellCommandForExitCode(command, cwd, timeoutMs);
          notify();
          return result;
        },
  };
}

/**
 * 检查点侧会执行声明命令的 check type（判别联合收窄）
 *
 * json_path 刻意不在列：当前实现不执行 config.command（未裁决不改），
 * 不纳入清单也不被 read-only 跳过。
 */
function checkpointCheckCommand(check: CheckpointCheck): string | undefined {
  switch (check.type) {
    case 'command_success':
    case 'command_output':
      // command 是这两族的必填字段（加载期 assertCheckpointShape 校验）
      return check.config.command;
    case 'output_contains':
    case 'output_not_contains':
    case 'output_matches': {
      const command = check.config.command;
      return typeof command === 'string' && command.length > 0 ? command : undefined;
    }
    default:
      // file_* / json_path / http_* / custom：不执行项目声明命令
      return undefined;
  }
}

/**
 * 从生效约束集提取声明命令清单（check / report 的运行前清单数据源）
 *
 * 只收 gate 通道 checker=exec 且 params.command 非空的条目；workflow/discipline
 * 通道不进入检查分发，不执行，不进清单。
 *
 * **触发域过滤与 checker 分发同口径**（review 回修）：context 必填，按
 * `[operation, ...extraTriggers]` 过 `matchesTrigger`——清单只列本次真正会
 * 分发（将执行/跳过）的命令，trigger 不匹配的约束不进清单也不执行。
 */
export function planCommandsFromConstraints(
  constraints: Record<string, Constraint> | undefined,
  context: ConstraintContext
): CommandPlanItem[] {
  // 与 ConstraintChecker.findApplicableConstraints 同一 operations 口径
  const operations = [context.operation, ...(context.extraTriggers ?? [])];
  const plan: CommandPlanItem[] = [];
  for (const constraint of Object.values(constraints ?? {})) {
    if (!isGateConstraint(constraint)) continue;
    if (!matchesTrigger(constraint, operations)) continue;
    if (constraint.checker !== 'exec') continue;
    const command = constraint.params?.command;
    if (typeof command === 'string' && command.length > 0) {
      plan.push({ source: constraint.id, command });
    }
  }
  return plan;
}

/**
 * 从检查点列表提取声明命令清单（validate 的运行前清单数据源）
 *
 * 只收会执行 config.command 的族：command_success / command_output（command 必填）
 * 与带 command 的 output_contains / output_not_contains / output_matches。
 * json_path 当前不执行 command（未裁决不改），不纳入清单也不被 read-only 跳过。
 */
export function planCommandsFromCheckpoints(checkpoints: Checkpoint[]): CommandPlanItem[] {
  const plan: CommandPlanItem[] = [];
  for (const checkpoint of checkpoints) {
    for (const check of checkpoint.checks ?? []) {
      const command = checkpointCheckCommand(check);
      if (command !== undefined) {
        plan.push({ source: `${checkpoint.id}/${check.id}`, command });
      }
    }
  }
  return plan;
}

/** 清单渲染（人读行形状对外可见，由测试钉住） */
export function formatCommandPlan(plan: CommandPlanItem[]): string[] {
  return plan.map(item => `   - ${item.command}（${item.source}）`);
}
