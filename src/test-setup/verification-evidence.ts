/**
 * 测试夹具：往项目 `.harness/evidence/` 写入一条符合契约的 passed 结构化记录
 * （2026-12-14 P0 后，旧 `.log` 不再被 no_completion_without_verification 接受）
 *
 * 本文件不 import core 实现（test-setup 零越界值 import 分层约束），
 * 仅按 core/verification/evidence.ts 的公开契约手工构造记录。
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export function writePassedVerificationEvidence(
  projectRoot: string,
  options?: {
    fileName?: string;
    resolvedCommand?: string;
    mtime?: Date;
  }
): string {
  const evidenceDir = path.join(projectRoot, '.harness', 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const startedOn = options?.mtime ?? new Date();
  const finishedOn = new Date(startedOn.getTime() + 1000);
  const resolvedCommand = options?.resolvedCommand ?? 'npm test';
  const executionDefinitionDigest = createHash('sha256').update(resolvedCommand, 'utf8').digest('hex');
  const record = {
    schemaVersion: 1,
    subject: {
      kind: 'local-execution',
      invocationId: `test-command:${executionDefinitionDigest}`,
    },
    invocation: { resolvedCommand, executionDefinitionDigest },
    outcome: { status: 'passed', exitCode: 0 },
    executionPath: 'passes-gate',
    startedOn: startedOn.toISOString(),
    finishedOn: finishedOn.toISOString(),
  };
  const fileName = options?.fileName ?? 'test-passed.json';
  const filePath = path.join(evidenceDir, fileName);
  fs.writeFileSync(filePath, JSON.stringify(record));
  if (options?.mtime) {
    fs.utimesSync(filePath, options.mtime, options.mtime);
  }
  return filePath;
}
