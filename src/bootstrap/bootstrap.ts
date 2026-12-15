import { ConstraintChecker, type TraceRecorder } from '../core/constraints/checker';
import { SessionManager } from '../context/session-manager';
import { ProjectConfigLoader } from '../core/project-config-loader';
import { TraceCollector } from '../monitoring/traces';
import type { MergedConstraintsConfig } from '../types/project-config';

export interface HarnessBootstrap {
  checker: ConstraintChecker;
  sessions: SessionManager;
  projectPath: string;
  mergedConstraints: MergedConstraintsConfig;
}

export function createTraceRecorder(projectPath: string): TraceRecorder {
  return new TraceCollector({ projectPath });
}

export async function bootstrapHarness(projectPath?: string): Promise<HarnessBootstrap> {
  return bootstrapHarnessSync(projectPath);
}

export function bootstrapHarnessSync(projectPath?: string): HarnessBootstrap {
  const resolvedPath = projectPath || process.cwd();
  const loader = new ProjectConfigLoader(resolvedPath);
  loader.load();
  return {
    checker: new ConstraintChecker(new TraceCollector({ projectPath: resolvedPath })),
    sessions: new SessionManager(resolvedPath),
    projectPath: resolvedPath,
    mergedConstraints: loader.mergeConstraints(),
  };
}
