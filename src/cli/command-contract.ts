/**
 * CLI 命令契约（架构评审候选7）
 *
 * 命令实现的 interface 由两部分组成，都在本模块定义：
 * - **返回值 `CommandResult`**：判定结果（哪个 kind、为什么）。退出码不再由命令
 *   自己 `process.exit`，而是由 bin 依 kind 唯一映射（`process.exit` 因此只出现在
 *   bin/harness.js 一处）。
 * - **写入面 `CommandIO`**：流式输出去向。命令一律经注入的 io 打印，缺省 process
 *   标准流——长命令（如 release）边跑边输出，不憋到结束由 bin 统一打印。
 *   类型正本在 `src/types/command-io.ts`（core 消费造成的 core→cli 倒挂修正，
 *   Phase 4 下沉），本模块 re-export，CLI 消费路径不变。
 *
 * 对外行为护栏：`processIO` 下 log/logError 的输出字节与 console.log/console.error
 * 逐字一致（见 __tests__/command-contract.test.ts），CLI 语法与文案冻结。
 */

import { format } from 'util';
import type { CommandIO } from '../types/command-io';

// 类型正本下沉 types 层（core 也消费，倒挂修正）；本模块 re-export，CLI 消费路径不变
export type { CommandIO } from '../types/command-io';

/**
 * 命令判定类别。
 * 对外退出码历史面为 0/1，`incomplete` 新增专用码 2，语义放进 kind，码值映射收敛在 bin。
 *
 * `skip` 与 `incomplete` 的分界（2026-12-12 重写评估 §5.6）：skip 同时承载
 * 无 Spec / 已退役 / 用户取消 / 只读未执行等语义，其中只有「CI 中必需验证未完成」
 * 收紧为 incomplete（非零）——CI 需要把「没查成」与「查实违规」分开路由；
 * 其余 no-op skip 一律保持退出 0，不全局收紧。
 */
export type CommandKind = 'ok' | 'skip' | 'incomplete' | 'fail' | 'usage-error';

/**
 * 命令实现返回值（判别联合）。
 * `fail` / `usage-error` / `incomplete` 必附 `reason`，且 reason 要能唯一定位
 * 失败点（多闸门命令须含闸门标识）；`skip` 可选附原因。
 */
export type CommandResult =
  | { kind: Extract<CommandKind, 'ok'> }
  | { kind: Extract<CommandKind, 'skip'>; reason?: string }
  | { kind: Extract<CommandKind, 'incomplete'>; reason: string }
  | { kind: Extract<CommandKind, 'fail'>; reason: string }
  | { kind: Extract<CommandKind, 'usage-error'>; reason: string };

/**
 * 命令输出流注入面：类型正本已下沉 `src/types/command-io.ts`（core 消费造成的
 * core→cli 倒挂修正，Phase 4），上方经 re-export 保持本模块消费路径不变。
 */

/** 缺省 io：process 标准流（bin 不注入时的现状行为） */
export const processIO: CommandIO = {
  stdout: process.stdout,
  stderr: process.stderr,
};

/**
 * 与 console.log 同语义（util.format + 换行）写入 io.stdout
 */
export function log(io: CommandIO, ...args: unknown[]): void {
  io.stdout.write(format(...args) + '\n');
}

/**
 * 与 console.error 同语义（util.format + 换行）写入 io.stderr
 */
export function logError(io: CommandIO, ...args: unknown[]): void {
  io.stderr.write(format(...args) + '\n');
}

/**
 * 捕获型 io：测试注入面，替代 `spyOn(process, 'exit')` 时代的彩色字符串断言。
 */
export interface CapturingIO extends CommandIO {
  /** 已写入 stdout 的全部文本 */
  outText(): string;
  /** 已写入 stderr 的全部文本 */
  errText(): string;
  /** stdout 按行切分（末尾换行不产生空尾行） */
  outLines(): string[];
  /** stderr 按行切分（末尾换行不产生空尾行） */
  errLines(): string[];
  /** stdout 每次写入的原始文本（一次 log 调用 = 一条记录，等价旧的 console.log 调用参数视图） */
  outRecords(): string[];
  /** stderr 每次写入的原始文本 */
  errRecords(): string[];
}

export function captureIO(): CapturingIO {
  let out = '';
  let err = '';
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const split = (text: string): string[] =>
    text.endsWith('\n') ? text.slice(0, -1).split('\n') : (text === '' ? [] : text.split('\n'));
  return {
    stdout: { write: (chunk: string) => { out += chunk; outChunks.push(chunk); return true; } },
    stderr: { write: (chunk: string) => { err += chunk; errChunks.push(chunk); return true; } },
    outText: () => out,
    errText: () => err,
    outLines: () => split(out),
    errLines: () => split(err),
    outRecords: () => [...outChunks],
    errRecords: () => [...errChunks],
  };
}

/**
 * 解析 --json 命令的捕获输出（测试断言面，harness#108）
 *
 * 与 captureIO 同住一处：它是 captureIO 的消费端正本，此前散在各命令测试里
 * 逐字复制（JSON.parse(outText())）。缺省返回 Record 形状；消费方已知字段
 * 形状时传泛型（如 lastJsonOutput<any>(io) 做任意字段穿透）。
 */
export function lastJsonOutput<T = Record<string, unknown>>(capture: CapturingIO): T {
  return JSON.parse(capture.outText());
}
