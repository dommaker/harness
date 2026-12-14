/**
 * 命令实现的返回值与输出流契约。退出码只由 bin 按 CommandResult.kind 映射；
 * 命令经注入的 CommandIO 输出，缺省为 process 标准流。
 */

import { format } from 'util';
import type { CommandIO } from '../types/command-io';

export type { CommandIO } from '../types/command-io';

export type CommandKind = 'ok' | 'skip' | 'incomplete' | 'fail' | 'usage-error';

export type CommandResult =
  | { kind: 'ok' }
  | { kind: 'skip'; reason?: string }
  | { kind: 'incomplete'; reason: string }
  | { kind: 'fail'; reason: string }
  | { kind: 'usage-error'; reason: string };

export const processIO: CommandIO = {
  stdout: process.stdout,
  stderr: process.stderr,
};

/** 与 console.log/console.error 相同的 util.format + 换行语义。 */
export function log(io: CommandIO, ...args: unknown[]): void {
  io.stdout.write(format(...args) + '\n');
}

export function logError(io: CommandIO, ...args: unknown[]): void {
  io.stderr.write(format(...args) + '\n');
}
