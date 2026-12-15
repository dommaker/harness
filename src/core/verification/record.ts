/**
 * 验证执行与记录落盘（runAndRecord）
 *
 * 唯一允许生成成功证据记录的写方：本模块调用默认 shell 或调用方受控执行器，
 * 退出码来自执行观察（resolve/reject + code 字段窄化），绝不接受调用方以普通
 * 字段自报 exitCode=0——「调用方说跑过了」不构成证据。
 *
 * 用途边界：passed=true 只是本次命令的退出观察（含文本交叉否决），不证明测试充分性、
 * 需求正确性或环境可复现；记录只作一致性/审计证据，不能单独授权业务完成。
 * 消费方 checker 的证据新鲜度判定仍只是本地 mtime 启发式，不绑定 commit/tree。
 *
 * 判定仍收口在 validators/test-output.ts 的 judgeTestRun（ADR-0014：退出码为主
 * + 文本交叉否决），本模块只做执行 + 记录，不另写判定 if。
 *
 * 落盘分工：
 * - 判过 → 结构化 JSON 记录写证据目录顶层（`.harness/evidence/test-*.json`），
 *   这是唯一能被 no_completion_without_verification 接受的形状
 * - 判负 → 失败诊断（命令 / 退出码 / 时间 / 原始输出）写诊断子目录
 *   （`.harness/evidence/failed/failed-*.log`，保留旧 log 形状供人审排查），
 *   不生成任何成功记录
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { execAsync } from '../../utils/exec';
import { judgeTestRun } from '../validators/test-output';
import {
  buildRecord,
  digestCommand,
  FAILED_DIAGNOSTICS_DIR,
  FAILED_DIAGNOSTICS_EXT,
  FAILED_DIAGNOSTICS_PREFIX,
  sanitizeCommand,
  SUCCESS_RECORD_EXT,
  SUCCESS_RECORD_PREFIX,
  type VerificationEvidence,
  type VerificationExecutionPath,
} from './evidence';

export interface VerificationExecutionResult {
  stdout: string;
  stderr: string;
}

export type VerificationExecutor = () => Promise<VerificationExecutionResult>;

/** runAndRecord 入参 */
export interface RunAndRecordOptions {
  /** 要执行的 shell 命令串（调用方自己控制完整命令串，同 execAsync 口径） */
  command: string;
  /** 执行根（cwd） */
  cwd: string;
  /** 成功证据目录（绝对路径，通常 = <projectRoot>/.harness/evidence） */
  evidenceDir: string;
  /** 失败诊断目录（绝对路径，缺省 = evidenceDir/failed） */
  diagnosticsDir?: string;
  /** subject 的 kind 段（缺省 'test-command'） */
  subjectKind?: string;
  /** 允许部分通过（只作用于文本否决那一维，同 PassesGateConfig.allowPartialPass） */
  allowPartialPass?: boolean;
  /** stdout/stderr 缓冲上限（缺省 10MB，仅默认 shell 执行器使用） */
  maxBuffer?: number;
  /** 受控执行路径；缺省 PassesGate */
  executionPath?: VerificationExecutionPath;
  /** 调用方受控执行器；缺省由 harness 经 execAsync 执行 command */
  execute?: VerificationExecutor;
  /** 证据写失败政策；缺省抛出，WU 可用 best-effort 保持执行结论不变 */
  evidenceWritePolicy?: 'strict' | 'best-effort';
}

/** runAndRecord 出参：执行观察 + 落盘结果 */
export interface RunAndRecordResult {
  /** judgeTestRun 判定结论（仅本次命令退出观察，不证明测试充分性，不单独授权业务完成） */
  passed: boolean;
  /** 执行器观察到的退出码（spawn 失败等非数形状归 1） */
  exitCode: number;
  /** 合并输出 */
  output: string;
  startedOn: Date;
  finishedOn: Date;
  /** 文本里读出的失败用例名（judgeTestRun 同一次判定的产出，不二次判定） */
  failures: string[];
  /** 判过时写出的结构化记录与其路径 */
  record?: VerificationEvidence;
  recordPath?: string;
  /** 判负时写出的失败诊断路径（不含成功记录） */
  diagnosticPath?: string;
  /** best-effort 模式下被吞掉的落盘错误 */
  writeError?: string;
}

/** 文件名时间戳段（与旧 test-*.log 同款口径，ISO 去冒号点号） */
function fileTimestamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, '-');
}

/**
 * 真实执行命令并记录本次退出观察：判过写 test-*.json，判负只写 failed/ 诊断。
 * 成功仅作一致性/审计证据，不证明测试充分/需求正确/环境可复现。
 */
export async function runAndRecord(options: RunAndRecordOptions): Promise<RunAndRecordResult> {
  const startedOn = new Date();
  const maxBuffer = options.maxBuffer ?? 10 * 1024 * 1024;

  let exitCode = 0;
  let output = '';
  try {
    const result = options.execute
      ? await options.execute()
      : await execAsync(options.command, { cwd: options.cwd, maxBuffer });
    output = result.stdout + result.stderr;
  } catch (error) {
    // 非零退出（超时 / buffer 溢出等执行失败也落这里）：退出码取 exec 自己
    // 报的数字，取不到才归 1——观察值，不是调用方自报
    const execError = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
    exitCode = typeof execError.code === 'number' ? execError.code : 1;
    output = [
      typeof execError.stdout === 'string' ? execError.stdout : '',
      typeof execError.stderr === 'string' ? execError.stderr : '',
      error instanceof Error ? error.message : String(error),
    ].filter(Boolean).join('\n');
  }

  const finishedOn = new Date();
  const { passed, failures } = judgeTestRun({
    exitCode,
    output,
    allowPartialPass: options.allowPartialPass,
  });

  const base = {
    passed,
    exitCode,
    output,
    startedOn,
    finishedOn,
    failures,
  };

  try {
    if (passed) {
      await fs.mkdir(options.evidenceDir, { recursive: true });
      const record = buildRecord({
        subject: {
          kind: 'local-execution',
          invocationId: `${options.subjectKind ?? 'test-command'}:${digestCommand(sanitizeCommand(options.command))}`,
        },
        resolvedCommand: options.command,
        outcome: { status: 'passed', exitCode },
        executionPath: options.executionPath ?? 'passes-gate',
        startedOn,
        finishedOn,
      });
      const recordPath = path.join(
        options.evidenceDir,
        `${SUCCESS_RECORD_PREFIX}${fileTimestamp(finishedOn)}-${randomUUID()}${SUCCESS_RECORD_EXT}`
      );
      await fs.writeFile(recordPath, JSON.stringify(record, null, 2) + '\n');
      return { ...base, record, recordPath };
    }

    const diagnosticsDir = options.diagnosticsDir ?? path.join(options.evidenceDir, FAILED_DIAGNOSTICS_DIR);
    await fs.mkdir(diagnosticsDir, { recursive: true });
    const diagnosticPath = path.join(
      diagnosticsDir,
      `${FAILED_DIAGNOSTICS_PREFIX}${fileTimestamp(finishedOn)}-${randomUUID()}${FAILED_DIAGNOSTICS_EXT}`
    );
    const diagnostic = [
      `command: ${sanitizeCommand(options.command)}`,
      `exitCode: ${exitCode}`,
      `startedOn: ${startedOn.toISOString()}`,
      `finishedOn: ${finishedOn.toISOString()}`,
      '',
      output,
    ].join('\n');
    await fs.writeFile(diagnosticPath, diagnostic);
    return { ...base, diagnosticPath };
  } catch (error) {
    if (options.evidenceWritePolicy !== 'best-effort') throw error;
    return { ...base, writeError: String(error) };
  }
}
