/**
 * run-facts — 统一事实层（ADR-0044）
 *
 * 对外面：createProjectHarness（两个窄执行入口，只返回五轴事实报告）与
 * readConstraintCatalog / getExecutablePolicy 两个逻辑视图。
 * RunFactory 是内部装配件：不进包根公共面、不依赖 CLI、不 value-import monitoring
 * （core/run-facts 的 barrel 刻意不导出它——消费方经 project-harness/命令装配，
 * 测试与 CLI 深 import run-factory 文件本身）。
 */

export {
  createProjectHarness,
} from './project-harness';
export type {
  ProjectHarness,
  ProjectHarnessOptions,
  CheckConstraintsRequest,
  ValidateCheckpointsRequest,
} from './project-harness';

export {
  readConstraintCatalog,
  getExecutablePolicy,
} from './views';
export type {
  ConstraintCatalog,
  ConstraintCatalogEntry,
  ExecutablePolicy,
} from './views';

export {
  loadCheckpointsFile,
  runCheckpointValidation,
  DEFAULT_CHECKPOINTS_FILE,
} from './checkpoint-run';
export type {
  CheckpointRunRequest,
  CheckpointRunOutput,
} from './checkpoint-run';

export {
  runConstraintChecks,
} from './constraint-run';
export type {
  ConstraintRunRequest,
  ConstraintRunOutput,
} from './constraint-run';

export {
  constraintResultToFact,
  checkpointResultsToFacts,
  buildRunFactReport,
} from './facts';
