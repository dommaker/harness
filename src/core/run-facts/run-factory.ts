/**
 * RunFactory（ADR-0044 Phase 1：统一运行装配）
 *
 * 内部件，不进包根公共面、不依赖 CLI 层、不 value-import monitoring（trace 记录器
 * 经构造注入，缺省 no-op；真实收集器由 CLI 组合根接线）。
 *
 * 一次 run 一份的装配统一收在此处：merged config（生效集链路唯一入口）、
 * GitEvidence（一次 run 一份 git 事实快照）、RunEnv（运行级观察面）、
 * command policy（副作用授权）、trace 记录器、runId、policyHash。
 * CLI / 包根快捷函数 / ProjectHarness 全部经同一工厂取运行件——四入口同一生效集
 * 与同一证据来源自此由构造保证（架构评估文档 §3.1「入口装配分叉」的收口）。
 */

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

/**
 * 工厂级选项（createRunFactory / createProjectHarness 共用形状）
 */
export interface RunFactoryOptions {
  /** 项目根（缺省 = cwd） */
  projectPath?: string;
  /** 覆盖 config.yml 的 preset（仅项目无自定义配置时生效，与 CLI 同优先级规则） */
  preset?: string;
  /** 只读模式（D3）：项目声明命令零执行，对应检查项记 not_run */
  readOnly?: boolean;
  /** 命令执行注入缝（测试注入计数替身；缺省 = 真实 spawn 执行） */
  execute?: CommandExecutor;
  /**
   * trace 记录器（缺省 no-op）
   *
   * core 不上行依赖 monitoring：真实 TraceCollector 由 CLI 组合根经本参数注入。
   */
  traceRecorder?: TraceRecorder;
  /**
   * per-request 自定义约束配置（缺省/null = 走生效集链路，与 CLI 同一生效集）
   *
   * Phase 2 兼容 Adapter 入口：包根快捷函数的 customConfig 选项经本参数进装配，
   * 不再由调用方自行 new ConstraintChecker 绕开 RunFactory。
   */
  customConfig?: MergedConstraintsConfig | null;
  /**
   * 每条约束完成后的执行中回调（ADR-0044：trace 双轨收口；缺省 = 无回调）
   *
   * Phase 2 兼容 Adapter 入口：包根快捷函数的 onTrace 选项经本参数接线进
   * per-check 循环——block 模式抛 ConstraintViolationError 时已完成的回调
   * 已全部发出。
   */
  onCheckResult?: (result: ConstraintResult) => void;
  /** 调用来源（报告基线分源统计；缺省 'library'） */
  source?: RunFactReport['source'];
}

/**
 * 一次 run 的装配结果（所有执行入口共用同一形状）
 */
export interface RunContext {
  /** 本 run 的项目根 */
  projectPath: string;
  /** 生效集链路算出的 merged config（含 disabled/unknownIds 诊断） */
  merged: MergedConstraintsConfig;
  /** 本 run 的 git 证据快照（memo 在实例层，沿调用链显式下传） */
  evidence: GitEvidence;
  /** 本 run 的运行级观察面（ADR-0023：一次 run 一份、跑完即弃） */
  runEnv: RunEnv;
  /** 本 run 的命令执行策略（副作用授权） */
  commandPolicy: CommandExecutionPolicy;
  /** trace 记录器（未注入 = no-op） */
  traceRecorder: TraceRecorder;
  /** 本 run 唯一 ID（故障诊断携带） */
  runId: string;
  /** 本次生效配置 + 执行策略的内容哈希（事实报告绑定输入版本） */
  policyHash: string;
  /** 调用来源 */
  source: RunFactReport['source'];
  /** 经本 run 装配参数构造的 checker（trace 记录器与命令策略已接线） */
  makeChecker: () => ConstraintChecker;
}

const NOOP_RECORDER: TraceRecorder = { record: () => undefined };

function newRunId(): string {
  return `run-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
}

/**
 * 生效配置 + 执行策略的内容哈希（policyHash；run-factory 与 views 共用此口径）
 *
 * merged config 的 constraints/disabled/unknownIds + readOnly 标志 + 执行注入缝
 * 有无（执行授权面）的 SHA-256——消费方按它区分「同一政策」与「政策已变」，
 * 事实报告据此绑定输入版本（ADR-0045 Phase 3：readOnly 纳入哈希，
 * 只读与可执行两种执法政策不再同哈希）。逻辑视图（readConstraintCatalog /
 * getExecutablePolicy）不含执行选项，按缺省执行口径（readOnly=false、无注入）计算。
 */
export function computePolicyHash(
  merged: MergedConstraintsConfig,
  exec: { readOnly: boolean; executeInjected: boolean } = { readOnly: false, executeInjected: false }
): string {
  return hashConfigContent(
    JSON.stringify({
      constraints: merged.constraints,
      disabled: merged.disabled,
      unknownIds: merged.unknownIds ?? [],
      readOnly: exec.readOnly,
      executeInjected: exec.executeInjected,
    })
  );
}

/**
 * 创建运行工厂（一次创建，可多次 startRun——每次 startRun 都是独立的一枚 run：
 * 独立证据/观察面/runId，跨 run 隔离由构造保证）
 */
export function createRunFactory(options: RunFactoryOptions = {}): {
  startRun: (overrides?: { preset?: string; projectPath?: string }) => RunContext;
} {
  const baseProjectPath = options.projectPath || process.cwd();
  return {
    startRun(overrides) {
      const projectPath = overrides?.projectPath ?? baseProjectPath;
      const runEnv = createRunEnv(projectPath);
      // 生效集链路唯一入口（#87/ADR-0023 决策 2：经 RunEnv 取 = 与本 run 其余
      // 消费方共用同一份 config.yml 读取；preset 优先级规则与 CLI check 同口径）。
      // 显式 customConfig（Phase 2 兼容 Adapter）覆盖生效集——包根快捷函数旧
      // 语义：传了就用调用方的，不传/null 才加载项目 merged config
      const merged = options.customConfig != null
        ? options.customConfig
        : getMergedConstraintsConfig(runEnv, { preset: overrides?.preset ?? options.preset });
      const readOnly = options.readOnly ?? false;
      const traceRecorder = options.traceRecorder ?? NOOP_RECORDER;
      // 一枚 run 唯一一份命令策略（ADR-0045 Phase 3）：约束 exec 模板与检查点
      // command/output 族共用同一实例——副作用授权一致，且真实命令完成后统一经
      // onExecuted 推进本 run 快照的观察代际（文件清单/内容缓存失效，后续
      // file-exists / regex-scan 读到副作用后的新内容）。read-only/拒绝授权
      // 零执行，代际不推进。
      const commandPolicy = createCommandExecutionPolicy({
        readOnly,
        execute: options.execute,
        onExecuted: () => {
          runEnv.snapshot?.()?.invalidate();
        },
      });
      const runId = newRunId();
      const source = options.source ?? 'library';
      return {
        projectPath,
        merged,
        evidence: createGitEvidence(projectPath),
        runEnv,
        commandPolicy,
        traceRecorder,
        runId,
        policyHash: computePolicyHash(merged, {
          readOnly,
          executeInjected: Boolean(options.execute),
        }),
        source,
        makeChecker: () => new ConstraintChecker(traceRecorder, commandPolicy, options.onCheckResult, {
          runId,
          source,
        }),
      };
    },
  };
}
