/**
 * VerificationEvidence 记录契约（2026-12-14 P0 修复：失败测试输出被当成成功证据）
 *
 * 旧链路里 PassesGate 无论测试成败都把原始输出写成 `test-*.log` 丢进
 * `.harness/evidence/`，no_completion_without_verification 只核文件存在性与
 * mtime——失败日志与成功证据同形，假绿。本模块把「成功证据」收窄为一条结构化
 * 记录契约：
 *
 * - 只有执行器自己观察过命令真实运行（退出码来自 exec 观察，不接受调用方
 *   自报 exitCode=0）才允许生成 status='passed' 的记录（runAndRecord）
 * - 读取方（reader）做只读结构校验：字段缺失、status != 'passed'、exitCode
 *   非零、subject 与 invocation 摘要不自洽（拿别的命令的记录冒名）一律不通过
 * - 失败诊断与成功证据物理分开：失败输出只落诊断位（`.harness/evidence/failed/`），
 *   不生成任何能被成功检查接受的记录
 *
 * 本模块是包内模块，不进 src/index.ts 导出面（对齐 test-output.ts 先例，
 * ADR-0022 公共面收缩同判据）。命令记录做最小化与脱敏：resolvedCommand 经
 * sanitizeCommand 收敛（敏感旗标值打码）后才进记录，digest 也按脱敏后口径算。
 */

import { createHash } from 'crypto';

/** 记录 schema 版本：字段集变更即 +1，reader 只读本版 */
export const VERIFICATION_EVIDENCE_SCHEMA_VERSION = 1;

/** 验证结论状态（显式四态，互不伪装：failed/not_run/unavailable 不得被描述成 passed） */
export type VerificationStatus = 'passed' | 'failed' | 'not_run' | 'unavailable';

/**
 * 被验证对象的身份（按阶段与执行路径选择，spec §5.4）
 *
 * - local-execution：本地一次性执行，只代表本次调用；invocationId 由执行器生成
 * - git-commit：本地已提交检查，绑定 HEAD/tree
 * - workspace-snapshot：本地未提交检查且确需跨调用复用时才建立；必须明确包含
 *   tracked/untracked 源文件、排除 ignored 与 harness 内部产物
 * - external-run：外部 CI，绑定 provider run 与 commit
 */
export type VerificationSubject =
  | { kind: 'local-execution'; invocationId: string }
  | { kind: 'git-commit'; commit: string; base?: string }
  | { kind: 'workspace-snapshot'; digest: string; algorithm: string }
  | { kind: 'external-run'; provider: string; runId: string; commit?: string };

/**
 * 一次验证调用的身份与执行定义
 *
 * executionDefinitionDigest = sha256(脱敏后的 resolvedCommand)。不哈希工作区
 * （不默认哈希整个工作区是硬约束）：subject 只绑定到「哪条命令被执行过」，
 * 代码内容的新鲜度由 checker 的 mtime 因果口径另行把守。
 */
export interface VerificationInvocation {
  /** 真实执行的命令（脱敏后口径） */
  resolvedCommand: string;
  /** resolvedCommand 的 SHA-256（hex），subject 自洽校验的锚 */
  executionDefinitionDigest: string;
}

/** 验证结论：状态 + 执行器自己观察到的退出码 + 可给人看的理由 */
export interface VerificationOutcome {
  status: VerificationStatus;
  /** 观察到的进程退出码；not_run/unavailable 恒为 null */
  exitCode: number | null;
  /** 非 passed 时的原因（失败摘要 / 未运行原因 / 不可用原因） */
  reason?: string;
}

/** 执行路径标识：信任来自实际调用路径与隔离边界，不来自记录里的自报字符串 */
export type VerificationExecutionPath = 'passes-gate' | 'studio-verify' | 'studio-wu' | 'external-ci';

/** 验证证据记录（成功证据的唯一可接受形状） */
export interface VerificationEvidence {
  schemaVersion: typeof VERIFICATION_EVIDENCE_SCHEMA_VERSION;
  /** 被验证对象的身份（判别联合，按阶段选择） */
  subject: VerificationSubject;
  invocation: VerificationInvocation;
  outcome: VerificationOutcome;
  /** 执行路径标识（哪条受控链产生本记录） */
  executionPath: VerificationExecutionPath;
  /** 开始/结束时间（ISO 8601，startedOn <= finishedOn） */
  startedOn: string;
  finishedOn: string;
}

/** 成功证据记录文件名前缀（.harness/evidence/ 顶层） */
export const SUCCESS_RECORD_PREFIX = 'test-';
/** 成功证据记录扩展名；checker 只扫本扩展名的顶层文件 */
export const SUCCESS_RECORD_EXT = '.json';
/** 失败诊断落点子目录（相对证据目录）；诊断输出不进成功证据集合 */
export const FAILED_DIAGNOSTICS_DIR = 'failed';
/** 失败诊断文件名前缀 */
export const FAILED_DIAGNOSTICS_PREFIX = 'failed-';
/** 失败诊断扩展名（保留旧 log 形状，人审排查用途） */
export const FAILED_DIAGNOSTICS_EXT = '.log';

/** 脱敏旗标：值部分打码的开关形状（`--token=xxx` / `--token xxx` 的值） */
const SENSITIVE_FLAG_VALUE = /(\b(?:api[-_]?key|token|secret|password|passwd|credential|auth)[\w-]*\b\s*[=:]\s*)(['"]?)[^'"\s]+\2/gi;
/** 脱敏环境注入：TOKEN=xxx 这类键值对里的值（键名不脱，值打码） */
const SENSITIVE_ENV_ASSIGNMENT = /(\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*\b=)([^\s]+)/g;

/**
 * 命令最小化脱敏：只打码敏感旗标/环境变量的值，其余原样保留。
 * 脱敏是确定性的（同一输入同一输出），digest 按脱敏后口径计算。
 */
export function sanitizeCommand(command: string): string {
  return command
    .replace(SENSITIVE_FLAG_VALUE, '$1$2***$2')
    .replace(SENSITIVE_ENV_ASSIGNMENT, '$1***');
}

/** resolvedCommand → executionDefinitionDigest（sha256 hex） */
export function digestCommand(resolvedCommand: string): string {
  return createHash('sha256').update(resolvedCommand, 'utf8').digest('hex');
}

/**
 * 组装一条记录：invocation 的 digest 在这里绑定，subject 由调用方按阶段构造
 * （record.ts 是唯一写方入口）。
 */
export function buildRecord(input: {
  subject: VerificationSubject;
  resolvedCommand: string;
  outcome: VerificationOutcome;
  executionPath: VerificationExecutionPath;
  startedOn: Date;
  finishedOn: Date;
}): VerificationEvidence {
  const sanitized = sanitizeCommand(input.resolvedCommand);
  const digest = digestCommand(sanitized);
  return {
    schemaVersion: VERIFICATION_EVIDENCE_SCHEMA_VERSION,
    subject: input.subject,
    invocation: {
      resolvedCommand: sanitized,
      executionDefinitionDigest: digest,
    },
    outcome: input.outcome,
    executionPath: input.executionPath,
    startedOn: input.startedOn.toISOString(),
    finishedOn: input.finishedOn.toISOString(),
  };
}
