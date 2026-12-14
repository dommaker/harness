/**
 * VerificationEvidence 只读校验（reader）
 *
 * no_completion_without_verification 等消费方的唯一读口：只读校验记录结构、
 * 结论与 subject 自洽性，不执行任何内容、不做 TAP/JUnit 式输出解析（推断
 * 测试充分性不在契约内）。校验是全有或全无的——任何一项不过，这条记录就
 * 不能充当成功证据：
 *
 * - JSON 解析失败 / 非对象 / schemaVersion 不符 → 不过
 * - 必填字段缺失或类型不对（invocation/outcome/executionPath/startedOn/finishedOn）→ 不过
 * - status 非 'passed'（failed/not_run/unavailable 不得被描述成通过）→ 不过
 * - status='passed' 但 exitCode 非零 → 不过（passed 必须伴随观察到的零退出）
 * - executionDefinitionDigest ≠ sha256(resolvedCommand)，或 subject 不是
 *   `<kind>:<digest>` 自洽形状 → 不过（拿别的命令的记录冒名过不了）
 * - executionPath 是绝对路径 → 不过（记录不许泄机器拓扑）
 * - startedOn/finishedOn 非合法 ISO 时间或时序倒挂 → 不过
 *
 * 调用方可再传 expectedSubject 收窄（subject 不匹配即不过）。
 */

import * as fs from 'fs';
import { digestCommand, VERIFICATION_EVIDENCE_SCHEMA_VERSION, type VerificationEvidence, type VerificationStatus, type VerificationSubject } from './evidence';

/** reader 校验结果：通过（带记录与文件 mtime）或拒绝（带可给人看的理由） */
export type VerificationEvidenceRead =
  | { ok: true; record: VerificationEvidence; mtimeMs: number }
  | { ok: false; reason: string };

const STATUSES: VerificationStatus[] = ['passed', 'failed', 'not_run', 'unavailable'];

const SUBJECT_KINDS = ['local-execution', 'git-commit', 'workspace-snapshot', 'external-run'] as const;
const EXECUTION_PATHS = ['passes-gate', 'studio-verify', 'studio-wu', 'external-ci'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDateString(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isValidSubject(subject: unknown): boolean {
  if (!isPlainObject(subject) || typeof subject.kind !== 'string') return false;
  if (!SUBJECT_KINDS.includes(subject.kind as typeof SUBJECT_KINDS[number])) return false;
  switch (subject.kind) {
    case 'local-execution':
      return typeof subject.invocationId === 'string' && subject.invocationId.length > 0;
    case 'git-commit':
      return typeof subject.commit === 'string' && subject.commit.length > 0;
    case 'workspace-snapshot':
      return typeof subject.digest === 'string' && typeof subject.algorithm === 'string';
    case 'external-run':
      return typeof subject.provider === 'string' && typeof subject.runId === 'string';
    default:
      return false;
  }
}

/** 校验一条已解析的候选对象；结构合法即返回记录，不核 mtime（mtime 由调用方 stat） */
export function validateVerificationEvidence(candidate: unknown): { ok: true; record: VerificationEvidence } | { ok: false; reason: string } {
  if (!isPlainObject(candidate)) return { ok: false, reason: '记录不是 JSON 对象' };
  const record: Record<string, unknown> = candidate;
  if (record.schemaVersion !== VERIFICATION_EVIDENCE_SCHEMA_VERSION) {
    return { ok: false, reason: `schemaVersion 缺失或不等于 ${VERIFICATION_EVIDENCE_SCHEMA_VERSION}` };
  }
  if (!isValidSubject(record.subject)) {
    return { ok: false, reason: 'subject 缺失或不是合法的 VerificationSubject 判别联合形状' };
  }
  if (!isPlainObject(record.invocation)) return { ok: false, reason: 'invocation 缺失' };
  const { resolvedCommand, executionDefinitionDigest } = record.invocation;
  if (typeof resolvedCommand !== 'string' || resolvedCommand.length === 0) {
    return { ok: false, reason: 'invocation.resolvedCommand 缺失或为空' };
  }
  if (executionDefinitionDigest !== digestCommand(resolvedCommand)) {
    return { ok: false, reason: 'executionDefinitionDigest 与 resolvedCommand 摘要不自洽（疑似冒名记录）' };
  }
  if (!isPlainObject(record.outcome)) return { ok: false, reason: 'outcome 缺失' };
  const { status, exitCode } = record.outcome;
  if (typeof status !== 'string' || !STATUSES.includes(status as VerificationStatus)) {
    return { ok: false, reason: `outcome.status 缺失或非法（只认 ${STATUSES.join('/')}）` };
  }
  if (status !== 'passed') {
    // 先核状态与退出码自洽（区分「结构损坏」与「如实记录的非通过」），再拒绝：
    // reader 是成功证据的接受闸，failed/not_run/unavailable 结构再自洽也不放行，
    // 且 reason 点名状态——失败/未运行/不可用必须可被区分，不得被描述成通过
    if (status === 'failed') {
      if (typeof exitCode !== 'number' || exitCode === 0) {
        return { ok: false, reason: `status='failed' 但 exitCode 不是非零数值，状态与退出码矛盾` };
      }
    } else if (exitCode !== null) {
      return { ok: false, reason: `status='${status}' 但 exitCode 非空，状态与退出码矛盾（未运行/不可用不得携带退出码）` };
    }
    return { ok: false, reason: `status='${status}' 不是 passed（失败/未运行/不可用不得充当成功证据）` };
  }
  if (exitCode !== 0) return { ok: false, reason: `status='passed' 但 exitCode=${String(exitCode)}（passed 必须伴随观察到的零退出）` };
  if (typeof record.executionPath !== 'string' || !EXECUTION_PATHS.includes(record.executionPath as typeof EXECUTION_PATHS[number])) {
    return { ok: false, reason: `executionPath 缺失或非法（只认 ${EXECUTION_PATHS.join('/')}）` };
  }
  const { startedOn, finishedOn } = record;
  if (!isIsoDateString(startedOn) || !isIsoDateString(finishedOn)) {
    return { ok: false, reason: 'startedOn/finishedOn 缺失或不是合法时间' };
  }
  if (Date.parse(startedOn) > Date.parse(finishedOn)) {
    return { ok: false, reason: 'startedOn 晚于 finishedOn（时序倒挂）' };
  }
  return { ok: true, record: record as unknown as VerificationEvidence };
}

/**
 * 读取并校验一条记录文件
 *
 * 文件读失败 / 解析失败 / 结构不过 → ok:false（可给人看的 reason）；
 * 通过时附文件 mtime 供新鲜度判定，调用方不必再 stat。
 */
export function readVerificationEvidence(
  filePath: string,
  options?: { expectedSubject?: VerificationSubject }
): VerificationEvidenceRead {
  let raw: string;
  let mtimeMs: number;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
    mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch (err) {
    return { ok: false, reason: `证据文件不可读（${(err as NodeJS.ErrnoException).code ?? 'unknown'}）` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: '不是合法 JSON（旧 .log 输出不构成成功证据）' };
  }

  const validated = validateVerificationEvidence(parsed);
  if (!validated.ok) return validated;
  if (options?.expectedSubject !== undefined && JSON.stringify(validated.record.subject) !== JSON.stringify(options.expectedSubject)) {
    return { ok: false, reason: `subject 不匹配：期望 ${JSON.stringify(options.expectedSubject)}，实际 ${JSON.stringify(validated.record.subject)}` };
  }
  return { ok: true, record: validated.record, mtimeMs };
}
