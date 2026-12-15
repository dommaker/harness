import { randomBytes } from 'crypto';
import { ConstraintChecker, type TraceRecorder } from '../constraints/checker';
import { createGitEvidence, type GitEvidence } from '../constraints/git-evidence';
import { createRunEnv, type RunEnv } from '../constraints/run-env';
import { getMergedConstraintsConfig } from '../effective-constraints';
import { hashConfigContent } from '../config-fingerprint';
import { createCommandExecutionPolicy } from '../command-execution-policy';
import type { CommandExecutionPolicy, CommandExecutor } from '../../types/command-execution-policy';
import type { ConstraintResult } from '../../types/constraint';
import type { MergedConstraintsConfig } from '../../types/project-config';
import type { RunFactReport } from '../../types/run-facts';

export interface RunOptions {
  projectPath?: string;
  preset?: string;
  readOnly?: boolean;
  execute?: CommandExecutor;
  traceRecorder?: TraceRecorder;
  customConfig?: MergedConstraintsConfig | null;
  onCheckResult?: (result: ConstraintResult) => void;
  source?: RunFactReport['source'];
}

export interface RunContext {
  projectPath: string;
  merged: MergedConstraintsConfig;
  evidence: GitEvidence;
  runEnv: RunEnv;
  commandPolicy: CommandExecutionPolicy;
  runId: string;
  policyHash: string;
  source: RunFactReport['source'];
  checker: ConstraintChecker;
}

const NOOP_RECORDER: TraceRecorder = { record: () => undefined };

function computePolicyHash(
  merged: MergedConstraintsConfig,
  exec: { readOnly: boolean; executeInjected: boolean }
): string {
  return hashConfigContent(JSON.stringify({
    constraints: merged.constraints,
    disabled: merged.disabled,
    unknownIds: merged.unknownIds ?? [],
    readOnly: exec.readOnly,
    executeInjected: exec.executeInjected,
  }));
}

export function createRun(options: RunOptions = {}): RunContext {
  const projectPath = options.projectPath || process.cwd();
  const runEnv = createRunEnv(projectPath);
  const merged = options.customConfig != null
    ? options.customConfig
    : getMergedConstraintsConfig(runEnv, { preset: options.preset });
  const readOnly = options.readOnly ?? false;
  const traceRecorder = options.traceRecorder ?? NOOP_RECORDER;
  const commandPolicy = createCommandExecutionPolicy({
    readOnly,
    execute: options.execute,
    onExecuted: () => runEnv.snapshot?.()?.invalidate(),
  });
  const runId = `run-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const source = options.source ?? 'library';

  return {
    projectPath,
    merged,
    evidence: createGitEvidence(projectPath),
    runEnv,
    commandPolicy,
    runId,
    policyHash: computePolicyHash(merged, {
      readOnly,
      executeInjected: Boolean(options.execute),
    }),
    source,
    checker: new ConstraintChecker(traceRecorder, commandPolicy, options.onCheckResult, { runId, source }),
  };
}
