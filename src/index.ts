/**
 * @dommaker/harness - 主入口
 *
 * 通用工程约束框架
 *
 * 约束体系（ADR-0029 severity 显式模型）：
 * - 约束按 channel 分发：gate 通道执行检查（error 阻断 / warning 告警）
 * - 纯文本提示层已整体关停（ADR-0029）
 *
 * 门禁系统：
 * - PassesGate：测试门控
 * - CheckpointValidator：检查点验证
 * （其余 Gate 类随 #199/ADR-0038 收回内部：CLI 可达 ≠ 导出理由，
 *  消费方经实现文件直引，见 src/gates/CONTEXT.md）
 *
 * 公共导出（ADR-0003）：显式清单，禁 export *。
 * 收录标准：属 harness 定位（约束数据 / 执行引擎 / 知识基建）、
 * 实现真实可用、无同名冲突。内部 seam
 * （ConstraintChecker / ProjectConfigLoader）不进公共清单。
 */

// ========================================
// 约束类型（severity 显式模型）
// ========================================
export {
  ConstraintViolationError,
} from './types/constraint';
export type {
  Constraint,
  ConstraintId,
  ConstraintChannel,
  ConstraintSeverity,
  ConstraintTrigger,
  ConstraintContext,
  ConstraintResult,
  ConstraintCheckResult,
} from './types/constraint';

// ========================================
// 约束数据（内置定义 + 生效集）
// ========================================
export {
  CONSTRAINTS,
  getAllConstraints,
  getConstraint,
} from './core/constraints/definitions';
export {
  getEffectiveConstraints,
} from './core/effective-constraints';
export {
  HARNESS_CONFIG_FILES,
  propagateConfig,
} from './core/config-files';
export {
  listRetiredConstraints,
} from './core/retired-constraints';
export type {
  RetiredConstraintEntry,
  RetiredConstraintMeta,
} from './core/retired-constraints';

// ========================================
// 约束变更面（harness#198）：retire/reactivate/disable + 提案打包 + 元数据
// 下游消费方经库面完成约束变更，不再偷看 `.harness/` 内部、免起子进程。
// 知识沉淀写口是注入 seam（harness#88 分层纪律：core 不 value-import 知识层）——
// retire/reactivate 缺省只落 config.yml，要沉淀经 options.openKnowledgeStore 注入；
// CLI 命令是已接线的组合根。
// ========================================
export {
  retireConstraint,
  reactivateConstraint,
  disableConstraint,
} from './core/constraint-lifecycle';
export type {
  LifecycleKnowledgeSink,
  RetireExecuteOptions,
  RetireStatus,
  RetireResult,
  RetireTargetInfo,
  ReactivateExecuteOptions,
  ReactivateStatus,
  ReactivateResult,
  DisableExecuteOptions,
  DisableStatus,
  DisableResult,
} from './core/constraint-lifecycle';

// ========================================
// 项目配置公共能力（下游配置公共化）
// 消费方脚本/进化链路不再直读直写 `.harness/` 布局：
// - ensureHarnessConfig：prepare 入口的初始化同步（版本一致零写盘；缺失或不一致
//   复用裸 init 的 standard preset 行为；init 失败显式抛出）
// - required_dirs 标记段读/改/只读漂移检查（段外字节保留，缺标记 fail-loud）
// - 配置指纹 / 观察期备份 / 条件恢复（before/after SHA-256 + backupPath 契约）
// ========================================
export { ensureHarnessConfig } from './cli/commands/init/ensure-config';
export type { EnsureHarnessConfigResult } from './cli/commands/init/ensure-config';
export {
  readRequiredDirs,
  updateRequiredDirs,
  checkRequiredDirs,
  RequiredDirsMarkerError,
} from './core/required-dirs';
export type {
  RequiredDirsReadResult,
  RequiredDirsUpdateResult,
  RequiredDirsCheckResult,
} from './core/required-dirs';
export { fingerprintConfig, restoreConfig } from './core/config-fingerprint';
export type {
  ConfigFingerprint,
  ConfigRestoreRequest,
  ConfigObservation,
  ConfigRestoreStatus,
  ConfigRestoreResult,
} from './core/config-fingerprint';
export {
  packProposal,
  collectProposalMaterial,
  renderProposalMarkdown,
} from './core/constraints/pack-proposal';
export type {
  ProposalMaterial,
  PackProposalResult,
} from './core/constraints/pack-proposal';
export {
  getConstraintsMeta,
} from './core/constraints/meta';
export type { ConstraintsMeta } from './core/constraints/meta';

// ========================================
// 约束使用报告（退役候选诊断数据层，下游消费方进化链路消费）
// ========================================
export {
  buildConstraintsUsageReport,
  collectUsageByConstraint,
  readProjectTracesReport,
  CANDIDATE_KIND_LABEL,
  DEFAULT_DIAGNOSE_THRESHOLDS,
} from './core/constraints/usage-report';
export type {
  ConstraintUsageStats,
  RetireCandidate,
  RetireCandidateKind,
  DiagnoseThresholds,
  ConstraintsUsageReport,
} from './core/constraints/usage-report';

// ========================================
// 约束检查引擎（便捷 API；options 统一签名，ADR-0003）
// ========================================
export { checkConstraint } from './core/constraints/checker';
export type { TraceRecorder } from './core/constraints/checker';
export {
  checkConstraints,
  collectConstraints,
  collectConstraintFacts,
} from './core/constraints/quick';
export type {
  CheckConstraintsOptions,
  CollectConstraintFactsOptions,
} from './core/constraints/quick';
export type {
  CheckFact,
  RunFactReport,
  ExecutionState,
  FindingKind,
  ReasonCode,
} from './types/run-facts';

// ========================================
// 检查器原语 SDK（harness#181，ADR-0035 决策 3 第二半）
// 业务检查器脚本 import 原语组装，瘦身成「事实 ↔ 期望」的绑定。
// 导出纪律 = 只导出存量（现有 checker 真实在用的件），不为想象中的需求新增抽象。
// ========================================
export {
  buildCheckEnv,
  normalizeCheckOutcome,
  formatEvidence,
} from './core/constraints/checkers';
export type {
  ConstraintCheck,
  CheckEnv,
  CheckOutcome,
  CheckDetail,
  CheckSkip,
  NormalizedOutcome,
  EvidenceProviders,
  CheckInputNeeds,
  CheckEvidenceInput,
} from './core/constraints/checkers';

// ========================================
// 检查点与验证器
// ========================================
export type {
  Checkpoint,
  CheckpointCheck,
  CheckpointContext,
  CheckpointResult,
  CheckConfig,
  CheckResult,
  CheckType,
} from './types/checkpoint';
export {
  CheckpointValidator,
} from './core/validators/checkpoint';

// ========================================
// 结构化验证证据（真实执行 + 成功记录 / 失败诊断分离）
// ========================================
/**
 * 真实执行命令并记录本次退出观察（成功 JSON / 失败诊断分离）。
 * 成功记录仅作一致性/审计证据，不证明测试充分性、需求正确性或环境可复现，不能单独授权业务完成。
 */
export { runAndRecord } from './core/verification/record';
export type {
  RunAndRecordOptions,
  RunAndRecordResult,
  VerificationExecutionResult,
  VerificationExecutor,
} from './core/verification/record';
export type {
  VerificationEvidence,
  VerificationExecutionPath,
  VerificationInvocation,
  VerificationOutcome,
  VerificationStatus,
  VerificationSubject,
} from './core/verification/evidence';

// ========================================
// 监控（Execution Trace 收集/分析/轮转备份清理）
// ========================================
export {
  DEFAULT_TRACE_FILE,
} from './types/trace';
export type {
  ExecutionTrace,
  TraceFilter,
  TraceSummary,
  TraceAnomaly,
  TraceCollectorConfig,
  TraceAnalyzerConfig,
} from './types/trace';
export { TraceCollector, pruneTraceLogs } from './monitoring/traces';
export { TraceAnalyzer } from './monitoring/trace-analyzer';

// ========================================
// 失败处理（错误分类 + 记录 + 违规处理策略）
// ========================================
export { DEFAULT_FAILURE_LOG_FILE } from './types/failure';
export {
  ErrorType,
  FailureLevel,
  DEFAULT_CLASSIFICATION_RULES,
  DEFAULT_LEVEL_MAPPING,
} from './failure/error-types';
export type {
  FailureRecord,
  ErrorClassificationRule,
  ClassificationResult,
} from './failure/error-types';
export { ErrorClassifier, type ErrorClassifierConfig } from './failure/classifier';
export { FailureRecorder, type FailureRecorderConfig } from './failure/recorder';

// ========================================
// 上下文管理（会话管理）
// ========================================
export { SessionManager } from './context/session-manager';
export type {
  SessionCheckpoint,
  SessionEvent,
  SessionEventType,
  SessionHandle,
} from './context/types';

// ========================================
// 知识引擎（Knowledge 基建）
// ========================================
export { FileKnowledgeStore } from './knowledge/store';
export { KnowledgeQuery } from './knowledge/query';
export { KnowledgeLifecycle } from './knowledge/lifecycle';
export { KnowledgeIngest } from './knowledge/ingest';
export { ColdStartImporter } from './knowledge/cold-start';
export { KnowledgeAudit } from './knowledge/audit';
export { DEFAULT_DECAY_CONFIG } from './knowledge/types';
export { estimateTokens } from './knowledge/token-estimate';
/**
 * 外部来源条目的 prompt 标记标准（harness#161 retrieval marking 的唯一正本，
 * 定义在 `knowledge/query.ts`）。知识注入编排已归下游编排消费方（定位文档裁决），
 * 本标记作为标准/家具保留公开导出：消费方自行格式化注入内容时以此常量对齐标记，
 * 不得另存字面量。
 */
export { EXTERNAL_SOURCE_MARKER } from './knowledge/query';
export type {
  KnowledgeEntry,
  KnowledgeSubsystem,
  KnowledgeOrigin,
  MaturityLevel,
  MaturityChange,
  DecayConfig,
  SourceRef,
  QueryFilter,
  QueryBudget,
  QueryResult,
  ExecutionResult,
  IndexEntry,
  StorageLayer,
  ConsumptionMode,
  IngestOptions,
} from './knowledge/types';
export type { KnowledgeStore } from './knowledge/store';
export type { ConsumptionEvent } from './knowledge/lifecycle';
export type { IngestValidationIssue } from './knowledge/ingest';
export type { AuditRuleName, AuditAction, AuditIssue } from './knowledge/audit-rules';
export type { AuditOptions } from './knowledge/audit-scoring';
export type { AuditReport } from './knowledge/audit-dimensions';

// ========================================
// Completion Checkers
// 提交集收尾软观测两纯判定函数：tdd-chain / phase-format。
// 纯函数直接 export，不进 ConstraintCheck 闭环注册表。
// ========================================
export { verifyTddChain, TESTED_BY_RE, TESTS_NONE_RE } from './completion-checkers/tdd-chain';
export { verifyPhaseFormat, PHASE_SUBJECT_RE } from './completion-checkers/phase-format';
export type {
  CheckerVerdict,
  CommitVerdict,
  CommitInput,
  CompletionCheckersConfig,
  PhaseFormatResult,
  TddChainResult,
} from './completion-checkers/types';

// ========================================
// 发布物完整性自检（#75 N4 收编：harness 自己最知道自己发了什么）
// 清单 = 包声明面（package.json main/exports/bin）推导 + 运行时 extras 随源码维护；
// 下游消费方发布流的 dist 校验改调本能力，不再硬编码 harness dist 内部清单。
// ========================================
export { getCriticalArtifacts, verifyReleaseArtifacts } from './release/integrity';
export type { ArtifactIntegrityResult } from './release/integrity';

// ========================================
// Harness 运行环境引导（bootstrap 单面；hooks 管线面已随 ADR-0027 删除）
// ========================================
export {
  bootstrapHarness,
  bootstrapHarnessSync,
} from './bootstrap/bootstrap';
export type {
  HarnessBootstrap,
} from './bootstrap/bootstrap';

// ========================================
// Agent 生命周期
// ========================================
export { AgentLifecycle } from './agents/lifecycle';
export type { AgentConfig, AgentState, AgentStatus } from './agents/types';

// ========================================
// 项目配置类型（config.yml 形状；Loader 属内部 seam 不公开）
// ========================================
export type {
  ProjectConfig,
  MergedConstraintsConfig,
  GovernanceConfig,
  CapabilitiesConfig,
  ChangelogConfig,
  ChangelogVersionCheck,
  TestingGovernanceConfig,
  ContextFilesConfig,
  ContextDocsCheck,
  DocsSyncConfig,
  DocFreshnessConfig,
  DocFreshnessCheck,
  DocDirCheck,
  DocRegexCountCheck,
  ConstCountActual,
  DirCountActual,
  GrepCountActual,
} from './types/project-config';
