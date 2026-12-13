/**
 * 约束检查引擎
 *
 * severity 显式模型（ADR-0029）：
 * - severity='error'：查实违规立即抛出异常（block 模式）；
 *   工具/配置故障（FAILURE_REASON_CODES）不抛——那是查实违规的契约出口，
 *   故障以 passed=false + executionSuccessful=false 的事实面表达（ADR-0044）
 * - severity='warning'：检查失败记录警告
 * channel='gate' 的约束必须带真实 checker（注册表闭环，
 * ADR-0035），非 gate 条目（workflow/discipline）不进入检查分发。
 */

import {
  Constraint,
  ConstraintContext,
  ConstraintResult,
  ConstraintCheckResult,
  ConstraintViolationError,
} from '../../types/constraint';
import type { CommandExecutionPolicy } from '../../types/command-execution-policy';
import type { ExecutionTrace } from '../../types/trace';
import type { RunFactReport } from '../../types/run-facts';
import { FAILURE_REASON_CODES, NOT_RUN_REASON_CODES } from '../../types/run-facts';
import { CONSTRAINTS, isGateConstraint } from './definitions';
import type { MergedConstraintsConfig } from '../../types/project-config';
import { getMergedConstraintsConfig } from '../effective-constraints';
import { matchesTrigger } from './triggers';
import { getConstraintCheck, buildCheckEnv, normalizeCheckOutcome, degradeForMissingInputs, type CheckOutcome } from './checkers';
import { createGitEvidence, type GitEvidence } from './git-evidence';
import { createRunEnv, type RunEnv } from './run-env';

/**
 * trace 记录器最小接口（工单 15 decycle 收尾，harness#88）
 *
 * core 不上行依赖 monitoring：记录器经**构造参数**注入，未注入 = no-op
 * （默认无副作用）。真实收集器由组合根接线——bootstrap 面经
 * `assembleConstraintChecker(projectPath)`（bootstrapHarness 用），执行面经
 * RunFactory 的 traceRecorder 注入（ADR-0044，CLI check/report 用；
 * 收集器本体经 `bootstrap/createTraceRecorder` 取）。
 */
export interface TraceRecorder {
  record(trace: ExecutionTrace): void;
}

/** 未注入时的默认记录器：不记录 */
const NOOP_TRACE_RECORDER: TraceRecorder = { record: () => undefined };

/**
 * ConstraintResult → trace 五轴（ADR-0046：与 facts.ts constraintResultToFact 同口径）
 *
 * 故障组 reasonCode → failed（finding 缺省）；skipped + not_run 组 → not_run；
 * skipped + ConventionAbsent/无 reasonCode → completed + not_applicable；
 * skipped + 其余 → completed + unknown；正常 → completed + pass/fail。
 */
function traceOutcomeOf(result: ConstraintResult): {
  execution: 'not_run' | 'completed' | 'failed';
  finding?: 'pass' | 'fail' | 'not_applicable' | 'unknown';
} {
  const reasonCode = result.reasonCode;
  if (reasonCode && FAILURE_REASON_CODES.includes(reasonCode)) {
    return { execution: 'failed' };
  }
  if (result.skipped) {
    if (reasonCode && NOT_RUN_REASON_CODES.includes(reasonCode)) {
      return { execution: 'not_run' };
    }
    if (!reasonCode || reasonCode === 'ConventionAbsent') {
      return { execution: 'completed', finding: 'not_applicable' };
    }
    return { execution: 'completed', finding: 'unknown' };
  }
  return { execution: 'completed', finding: result.satisfied ? 'pass' : 'fail' };
}

/**
 * 约束检查器
 */
export class ConstraintChecker {
  private static instance: ConstraintChecker;

  /** trace 记录器（构造注入；缺省 no-op） */
  private readonly traceRecorder: TraceRecorder;

  /**
   * 命令执行策略（D3 P0.5 Phase 1；构造注入，缺省 = 默认执行）
   *
   * 一次运行一份，经 checkPrecondition 挂上本次 CheckEnv.commandPolicy：
   * read-only 下 exec 模板 checker 三态跳过项目声明命令。库直调不注入 =
   * 行为兼容（默认执行）。
   */
  private readonly commandPolicy?: CommandExecutionPolicy;

  /**
   * 每条约束完成后的执行中回调（ADR-0044：trace 双轨收口）
   *
   * 在 runAllConstraints 循环内、block 模式 throw 之前调用——block 抛错时
   * 已完成的检查回调已全部发出，不再像旧包根 options.onTrace 那样事后遍历
   * （异常路径整批丢失）。缺省 = 无回调。
   */
  private readonly onCheckResult?: (result: ConstraintResult) => void;

  /**
   * trace v2 运行元数据（ADR-0046：runId/source 盖章）
   *
   * RunFactory 装配注入——一次 run 一份，写进每条 v2 trace；未注入（裸构造/
   * 旧调用方）的 trace 无 runId/source 字段，读取侧归 'unknown' 源。
   */
  private readonly traceRunMeta?: { runId: string; source: RunFactReport['source'] };

  constructor(
    traceRecorder: TraceRecorder = NOOP_TRACE_RECORDER,
    commandPolicy?: CommandExecutionPolicy,
    onCheckResult?: (result: ConstraintResult) => void,
    traceRunMeta?: { runId: string; source: RunFactReport['source'] }
  ) {
    this.traceRecorder = traceRecorder;
    this.commandPolicy = commandPolicy;
    this.onCheckResult = onCheckResult;
    this.traceRunMeta = traceRunMeta;
  }

  /**
   * 获取单例实例（未接线记录器的默认实例：不写 trace）
   *
   * 本实例不再持有任何 run 级缓存（srcScan 缓存已归属 RunEnv，P1.1）——
   * 单例只剩「免构造的默认评估器」职责，跨调用隔离由调用链上的
   * RunEnv（一次 run 一份）保证。
   */
  static getInstance(): ConstraintChecker {
    if (!ConstraintChecker.instance) {
      ConstraintChecker.instance = new ConstraintChecker();
    }
    return ConstraintChecker.instance;
  }

  /**
   * 获取当前的约束集合（内置 + 自定义）
   *
   * 纯查询，无副作用（ADR-0006：原 `.check` 装配已随唯一消费者
   * interceptor 的删除一并移除，ADR-0004）。
   *
   * @param customConfig 可选，per-request 自定义配置；不传则返回内置约束集
   */
  getConstraints(customConfig?: MergedConstraintsConfig | null): Record<string, Constraint> {
    return customConfig ? customConfig.constraints : CONSTRAINTS;
  }

  /**
   * 检查单个约束
   *
   * @param evidence 可选，本 run 的 git 证据实例（#87）；不传 = 本次调用独占一份真 git 证据
   * @param runEnv 可选，本 run 的运行级观察面（ADR-0023）；不传 = 本次调用独占一份
   */
  async check(
    constraint: Constraint,
    context: ConstraintContext,
    evidence?: GitEvidence,
    runEnv?: RunEnv
  ): Promise<ConstraintResult> {
    // 检查前置条件（'skip' = 约定未采用/证据未接线：satisfied 置 true 但不计 pass/fail）
    const outcome = normalizeCheckOutcome(
      await this.checkPrecondition(constraint, context, evidence, runEnv)
    );

    if (outcome.skipped) {
      return {
        id: constraint.id,
        severity: constraint.severity,
        satisfied: true,
        skipped: true,
        skipReason: outcome.skipReason,
        reasonCode: outcome.reasonCode,
        constraint,
        message: `约束 ${constraint.id} 跳过评估（${outcome.skipReason ?? '约定未采用或证据未接线'}）`,
        checkedAt: new Date(),
      };
    }

    const satisfied = outcome.satisfied;

    return {
      id: constraint.id,
      severity: constraint.severity,
      satisfied,
      constraint,
      message: satisfied ? undefined : constraint.message,
      evidence: outcome.evidence.length > 0 ? outcome.evidence : undefined,
      requiredAction: satisfied ? undefined : constraint.enforcement,
      checkedAt: new Date(),
    };
  }

  /**
   * 记录约束检查的 trace
   *
   * v2 行（ADR-0046）：除 v1 旧字段外，携带 schemaVersion=2、runId/source 与
   * 五轴 execution/finding/reasonCode——旧字段（result/skipReason）照旧写，
   * 旧读取方在混合文件上行为不变。分类口径与 facts.ts 的 constraintResultToFact
   * 逐条一致（写入侧与读取侧归一同源）；block 抛错发生在 recordTrace 之后，
   * 已完成检查的 trace 全部落盘。
   */
  private recordTrace(
    constraint: Constraint,
    checkResult: ConstraintResult,
    context: ConstraintContext
  ): void {
    const { execution, finding } = traceOutcomeOf(checkResult);
    // 故障结果旧字段记 'skip'（ADR-0044：trace 记 skip 带故障详情，不进旧读取方
    // 的 pass/fail 分母）——v2 读取方看 execution='failed'，两口径不冲突
    const isFailure = execution === 'failed';

    this.traceRecorder.record({
      constraintId: constraint.id,
      severity: constraint.severity,
      timestamp: Date.now(),
      result: isFailure
        ? 'skip'
        : checkResult.skipped
          ? 'skip'
          : checkResult.satisfied
            ? 'pass'
            : 'fail',
      operation: context.operation,
      projectPath: context.projectPath,
      sessionId: context.sessionId,
      evidence: checkResult.evidence,
      skipReason: checkResult.skipped
        ? checkResult.skipReason
        : isFailure
          ? checkResult.error ?? checkResult.message
          : undefined,
      // v2 字段（旧字段保留供兼容）
      schemaVersion: 2,
      runId: this.traceRunMeta?.runId,
      source: this.traceRunMeta?.source,
      execution,
      finding,
      reasonCode: checkResult.reasonCode,
      changedFilesCount: context.changedFiles ? context.changedFiles.length : undefined,
    });
  }

  /**
   * 检查约束前置条件（工单 21：分发至 checkers/ 注册表）
   *
   * 注册表闭环（ADR-0001，口径经 ADR-0035 收窄）：channel='gate' 未注册 checker
   * 直接抛错，不再有"未注册默认通过"路径；非 gate 条目在编排层分发前已过滤，
   * 漏到这里说明编排层有洞，同样抛错而非静默通过。
   *
   * git 证据（stagedDiff/stagedDiffNames）单一来源 = GitEvidence adapter（#87）：
   * 一次 run 内调用方传同一实例即至多取证一次，run 外调用独占一份。
   * 上行数据（config.yml / trace 尾部 / 源根）同一形状 = RunEnv（ADR-0023）。
   */
  private async checkPrecondition(
    constraint: Constraint,
    context: ConstraintContext,
    evidence?: GitEvidence,
    runEnv?: RunEnv
  ): Promise<CheckOutcome> {
    if (!isGateConstraint(constraint)) {
      throw new Error(
        `[harness] 约束 "${constraint.id}" (channel='${constraint.channel}') 不进入检查分发，` +
        `编排层过滤缺失，拒绝静默通过。`
      );
    }
    const impl = getConstraintCheck(constraint);
    if (!impl) {
      throw new Error(
        `[harness] 约束 "${constraint.id}" (channel='gate') 未注册 checker，拒绝静默通过。` +
        `请在 checkers/ 注册实现；拦不住的纪律规则标 channel: discipline 登记（harness 不执行），` +
        `流程承载的规则标 channel: workflow（ADR-0035）。`
      );
    }

    const projectPath = context.projectPath || process.cwd();
    const git = evidence ?? createGitEvidence(projectPath);
    // 本 run 的观察面：srcScan 缓存挂在它上面（一次 run 一份、跑完即弃，P1.1），
    // 不再用本实例上的 TTL 缓存 + 手工 invalidate 掩盖 run 边界
    const run = runEnv ?? createRunEnv(projectPath);
    const env = buildCheckEnv(context, {
      stagedDiff: async () => git.stagedDiff(),
      stagedDiffNames: async () => git.changedFileNames(true),
      srcScan: (root: string) => run.srcScan(root),
      available: (input) => {
        switch (input) {
          case 'stagedDiff': return git.stagedDiffAvailable();
          case 'stagedDiffNames': return git.changedFileNamesAvailable(true);
        }
      },
    }, run, this.commandPolicy);

    // 输入契约（harness#182）：checker 声明的输入环境给不了 → 带原因的 skipped，
    // 不进入 evaluate（「检查器失效 ≠ 对象合规」，不再对空证据假 pass / 无声 skip）
    const degraded = degradeForMissingInputs(impl, env);
    if (degraded) return degraded;

    return await impl.evaluate(env);
  }

  /**
   * 查找适用于当前操作的约束
   *
   * @param context 约束上下文
   * @param customConfig 可选，per-request 自定义配置（避免多请求间的单例状态污染）
   */
  findApplicableConstraints(
    context: ConstraintContext,
    customConfig?: MergedConstraintsConfig | null
  ): {
    errors: Constraint[];
    warnings: Constraint[];
  } {
    const operations = [context.operation, ...(context.extraTriggers ?? [])];
    const constraints = this.getConstraints(customConfig);

    const applicable = Object.values(constraints).filter(constraint =>
      isGateConstraint(constraint) && matchesTrigger(constraint, operations)
    );

    return {
      errors: applicable.filter(c => c.severity === 'error'),
      warnings: applicable.filter(c => c.severity === 'warning'),
    };
  }

  /**
   * 执行约束检查
   *
   * - severity='error'：检查失败立即抛出异常
   * - severity='warning'：检查失败记录警告
   *
   * @param context 约束上下文
   * @param customConfig 可选，per-request 自定义配置（避免多请求间的单例状态污染）
   * @param evidence 可选，本 run 的 git 证据 adapter（#87）。调用方（CLI check）与
   *   buildConstraintContext 传同一实例 → 一次 run 内 git 取证单一来源；
   *   不传则本 run 自建一份，run 级 memo 照样生效（memo 在实例层，非隐式全局）。
   * @param runEnv 可选，本 run 的运行级观察面（ADR-0023）。调用方（CLI check）与
   *   buildConstraintContext 传同一实例 → 一次 run 内同一项目文件至多读一次。
   */
  async checkConstraints(
    context: ConstraintContext,
    customConfig?: MergedConstraintsConfig | null,
    evidence?: GitEvidence,
    runEnv?: RunEnv
  ): Promise<ConstraintCheckResult> {
    return this.runAllConstraints(context, customConfig, evidence, runEnv, 'block');
  }

  /**
   * 收集模式执行约束检查（harness report 的不抛出口，架构评审候选1）
   *
   * 与 checkConstraints 共享同一检查体，唯一差别是不 throw：
   * error 级违规照进 result.errors、passed=false，后续 error 与 warning 级照常执行，
   * trace 逐条照记。报告类消费者拿全量视图；阻断语义只属于 checkConstraints
   * （throw 契约是 #119 判定证据的外溢面，逐字不动）。
   */
  async collectConstraints(
    context: ConstraintContext,
    customConfig?: MergedConstraintsConfig | null,
    evidence?: GitEvidence,
    runEnv?: RunEnv
  ): Promise<ConstraintCheckResult> {
    return this.runAllConstraints(context, customConfig, evidence, runEnv, 'collect');
  }

  /**
   * checkConstraints / collectConstraints 的共享检查体；
   * mode='block' 首个 error 级违规即抛，mode='collect' 全量跑完不抛
   *
   * 每条检查隔离（ADR-0044）：checker 执行抛错 / 注册表闭环错不向上传播——
   * 收进带 reasonCode（CheckerException/ConfigInvalid/CheckerUnregistered）的
   * 故障结果（satisfied=false + error，与对象违规的 message+evidence 分离），
   * trace 记 skip（skipReason 带故障详情，不进 pass/fail 率分母）。block 模式对
   * 故障结果同样不 throw ConstraintViolationError（那是查实违规的契约出口，
   * #119 语义不动）：故障以 passed=false + executionSuccessful=false 的事实面表达。
   */
  private async runAllConstraints(
    context: ConstraintContext,
    customConfig: MergedConstraintsConfig | null | undefined,
    evidence: GitEvidence | undefined,
    runEnv: RunEnv | undefined,
    mode: 'block' | 'collect'
  ): Promise<ConstraintCheckResult> {
    // git 证据 = 本 run 独占的 adapter 实例（工单 18 → #87）
    const projectPath = context.projectPath || process.cwd();
    const run = evidence ?? createGitEvidence(projectPath);
    // 观察面同一形状（ADR-0023）：调用方传了就共用，没传也只造一枚——逐条 checker 不再各读一遍配置
    const env = runEnv ?? createRunEnv(projectPath);

    const result: ConstraintCheckResult = {
      errors: [],
      warnings: [],
      passed: true,
      warningCount: 0,
    };

    const constraints = this.getConstraints(customConfig);
    // context.operation 为主触发条件，extraTriggers 为次级推断（ADR-0001），任一命中即匹配
    const operations = [context.operation, ...(context.extraTriggers ?? [])];
    // block 抛错前已收进的故障结果：随 ConstraintViolationError 带出，异常路径不丢诊断
    const faultsSoFar: ConstraintResult[] = [];

    // error 级先行（block 模式首个违规即抛），warning 级随后记警告——单循环按 severity
    // 分桶（原两个同构循环合一，执行顺序不变）。
    // （ADR-0035：channel 非 gate 的条目不进入检查分发，两级同口径过滤）
    for (const severity of ['error', 'warning'] as const) {
      const bucket = severity === 'error' ? result.errors : result.warnings;
      for (const constraint of Object.values(constraints).filter(c => c.severity === severity && isGateConstraint(c))) {
        if (!matchesTrigger(constraint, operations)) continue;

        let checkResult: ConstraintResult;
        try {
          checkResult = await this.check(constraint, context, run, env);
        } catch (error) {
          // 每条检查隔离：工具/配置故障收成事实面，不中断本 run 的其余检查
          checkResult = this.crashResult(constraint, error);
        }
        bucket.push(checkResult);
        this.recordTrace(constraint, checkResult, context);
        this.onCheckResult?.(checkResult);

        if (!checkResult.satisfied) {
          if (severity === 'error') {
            result.passed = false;
            // 故障结果（工具/配置故障，FAILURE_REASON_CODES）不走
            // ConstraintViolationError——那是查实违规的契约出口（#119 语义不动）；
            // 故障以 passed=false + executionSuccessful=false 的事实面表达，
            // 不中断本 run 其余检查（ADR-0044）
            const isToolFailure =
              checkResult.reasonCode !== undefined &&
              FAILURE_REASON_CODES.includes(checkResult.reasonCode);
            if (mode === 'block' && !isToolFailure) {
              throw new ConstraintViolationError(checkResult, faultsSoFar);
            }
            if (isToolFailure) {
              faultsSoFar.push(checkResult);
            }
          } else {
            result.warningCount++;
          }
        } else if (
          severity === 'error' &&
          checkResult.skipped &&
          checkResult.reasonCode &&
          checkResult.reasonCode !== 'ConventionAbsent'
        ) {
          // 假绿修复（ADR-0044）：required（error 级）项「没查成」（unknown/not_run）
          // 不再保持 passed=true——ConventionAbsent（约定未采用）不受影响
          result.passed = false;
        }
      }
    }

    return result;
  }

  /**
   * checker 执行异常 → 故障结果（ADR-0044：工具/配置故障与对象违规分开）
   *
   * satisfied=false（不放行）+ reasonCode（故障组）+ error（详情）；
   * 不置 skipped——skipped 保留给「未评估」三态，故障是「评估动作本身失败」。
   */
  private crashResult(constraint: Constraint, error: unknown): ConstraintResult {
    const detail = error instanceof Error ? error.message : String(error);
    const reasonCode =
      /未注册/.test(detail)
        ? 'CheckerUnregistered'
        : /不进入检查分发/.test(detail)
          ? 'ConfigInvalid'
          : 'CheckerException';
    return {
      id: constraint.id,
      severity: constraint.severity,
      satisfied: false,
      reasonCode,
      error: detail,
      constraint,
      message: `约束 ${constraint.id} 检查器故障（${reasonCode}）：${detail}`,
      checkedAt: new Date(),
    };
  }

}

// ========================================
// 快捷函数
// ========================================

/**
 * 快捷函数：检查约束
 *
 * @param customConfig 可选，per-request 自定义配置；不传则返回内置约束集
 */
export async function checkConstraint(
  constraintId: string,
  context: ConstraintContext,
  customConfig?: MergedConstraintsConfig | null
): Promise<ConstraintResult> {
  const checker = ConstraintChecker.getInstance();
  const constraints = checker.getConstraints(customConfig);

  const constraint = constraints[constraintId];

  if (!constraint) {
    // 注册表闭环同款口径（ADR-0035）：未知 id 是调用方 bug，抛错而非回假结果
    throw new Error(
      `[harness] 未知的约束: ${constraintId}（未在内置约束集与 customConfig 中注册）。`
    );
  }

  return checker.check(constraint, context);
}

/**
 * checkConstraints 选项（ADR-0003：包根/子路径统一 options 对象签名）
 */
export interface CheckConstraintsOptions {
  /**
   * 每条约束完成后的执行中回调（ADR-0044：trace 双轨收口）
   *
   * 经构造注入挂在 per-check 循环内——block 模式抛 ConstraintViolationError
   * 时，已完成的检查回调已全部发出（旧实现为整体返回后事后遍历，异常路径
   * 整批丢失）。
   */
  onTrace?: (result: ConstraintResult) => void;
  /**
   * 可选，per-request 自定义约束配置；不传 = 加载项目 merged config（ADR-0044
   * 假绿修复：包根缺省不再退化为裸内置 CONSTRAINTS——preset/config.yml 禁用项与
   * 应用层约束自此在库入口缺省生效，与 CLI 同一生效集）
   */
  customConfig?: MergedConstraintsConfig | null;
}

/**
 * 包根快捷函数的生效集缺省（ADR-0044）
 *
 * 未显式传 customConfig = 走 getMergedConstraintsConfig 同一链路（内置 → preset
 * 裁剪 → config.yml 禁用 + 应用层约束），与 CLI check 同一执法集；显式传
 * customConfig（含 null 旧语义）尊重调用方覆盖。
 */
function resolveQuickConfig(context: ConstraintContext, customConfig?: MergedConstraintsConfig | null) {
  if (customConfig !== undefined && customConfig !== null) return customConfig;
  return getMergedConstraintsConfig(context.projectPath || process.cwd());
}

/**
 * 快捷函数：执行约束检查
 *
 * @param context 约束上下文
 * @param options.onTrace 每条约束完成后的执行中回调（block 抛错时已完成的回调不丢失）
 * @param options.customConfig 可选，per-request 自定义约束配置；不传 = 项目 merged config
 */
export async function checkConstraints(
  context: ConstraintContext,
  options?: CheckConstraintsOptions
): Promise<ConstraintCheckResult> {
  const checker = options?.onTrace
    ? new ConstraintChecker(NOOP_TRACE_RECORDER, undefined, options.onTrace)
    : ConstraintChecker.getInstance();
  return checker.checkConstraints(context, resolveQuickConfig(context, options?.customConfig));
}

/**
 * 快捷函数：收集模式执行约束检查（不抛出口，harness#194）
 *
 * 与 checkConstraints 共享同一检查体、同一 options 签名，唯一差别是不 throw：
 * error 级违规照进 result.errors、passed=false，后续 error 与 warning 级照常执行。
 * 报告类 / HTTP 端点类消费方拿全量视图；阻断语义只属于 checkConstraints。
 */
export async function collectConstraints(
  context: ConstraintContext,
  options?: CheckConstraintsOptions
): Promise<ConstraintCheckResult> {
  const checker = options?.onTrace
    ? new ConstraintChecker(NOOP_TRACE_RECORDER, undefined, options.onTrace)
    : ConstraintChecker.getInstance();
  return checker.collectConstraints(context, resolveQuickConfig(context, options?.customConfig));
}
