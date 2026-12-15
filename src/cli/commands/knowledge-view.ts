/** knowledge 子命令共用的输出、颜色和进度提示。 */

import chalk from 'chalk';
import type { AuditIssue } from '../../knowledge/audit-rules';
import type { MaturityLevel } from '../../knowledge/types';
import { log, type CommandIO, type CommandResult } from '../command-contract';

export type DisplayTone = 'heading' | 'accent' | 'emph' | 'muted' | 'ok' | 'warn' | 'error';

const TONE_STYLES: Record<DisplayTone, (text: string) => string> = {
  heading: chalk.blue,
  accent: chalk.cyan,
  emph: chalk.bold,
  muted: chalk.gray,
  ok: chalk.green,
  warn: chalk.yellow,
  error: chalk.red,
};

export type SeverityName = AuditIssue['severity'] | 'error' | 'warn' | 'info';

const SEVERITY_TONES: Record<SeverityName, DisplayTone> = {
  critical: 'error', high: 'warn', medium: 'muted', low: 'muted',
  error: 'error', warn: 'warn', info: 'muted',
};

export function toneForSeverity(severity: SeverityName): DisplayTone {
  return SEVERITY_TONES[severity];
}

export function toneForMaturity(level: MaturityLevel): DisplayTone {
  return level === 'proven' ? 'ok'
    : level === 'verified' ? 'accent'
    : level === 'archived' ? 'muted'
    : 'warn';
}

export function toneForScore(score: number): DisplayTone {
  return score >= 80 ? 'ok' : score >= 60 ? 'warn' : 'error';
}

export function paint(text: string, tone?: DisplayTone): string {
  return tone ? TONE_STYLES[tone](text) : text;
}

export function announce(
  io: CommandIO,
  json: boolean | undefined,
  text: string,
  tone: DisplayTone = 'heading',
): void {
  if (!json) log(io, paint(text, tone));
}

export function emitKnowledge<T>(
  io: CommandIO,
  options: { json?: boolean },
  data: T,
  human: (data: T) => string[],
): CommandResult {
  if (options.json) {
    log(io, JSON.stringify(data, null, 2));
  } else {
    for (const line of human(data)) log(io, line);
  }
  return { kind: 'ok' };
}
