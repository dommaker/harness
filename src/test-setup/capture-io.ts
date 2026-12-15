import type { CommandIO } from '../types/command-io';

export interface CapturingIO extends CommandIO {
  outText(): string;
  errText(): string;
  outLines(): string[];
  errLines(): string[];
  outRecords(): string[];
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

export function lastJsonOutput<T = Record<string, unknown>>(capture: CapturingIO): T {
  return JSON.parse(capture.outText());
}
