/**
 * CLI check/report 与包根快捷函数共用的约束执行体。
 *
 * 同一 RunContext 上执行约束检查，同时产出两种消费面：
 * - result：旧形状 ConstraintCheckResult（CLI 输出/退出码映射的既有消费面，语义不变）；
 * - report：五轴 RunFactReport（新事实面——execution/finding/severity 前三轴，
 *   核心不返回 allowed/canProceed）。
 *
 * block 模式首个 error 级「查实违规」照旧抛 ConstraintViolationError（#119 契约
 * 不动）；checker 崩溃已在 ConstraintChecker.runAllConstraints 内隔离为故障事实，
 * 不经异常传播。
 */

import * as path from 'path';
import type { ConstraintCheckResult, ConstraintContext } from '../../types/constraint';
import type { RunFactReport } from '../../types/run-facts';
import type { RunContext } from './run';
import { buildRunFactReport } from './facts';

export interface ConstraintRunRequest {
  /**
   * 约束上下文（operation 必填；projectPath 缺省 = run 的项目根）。
   * 若显式传入 projectPath，路径归一后必须与 run.projectPath 相同，否则抛配置错误
   * （fail-closed：同一 run 的 GitEvidence/RunEnv 绑定单一项目根，禁止跨根错配取证）。
   */
  context: ConstraintContext;
  /**
   * block = 首个 error 级查实违规即抛 ConstraintViolationError（check 语义）；
   * collect = 全量收集不抛（report 语义）。缺省 'block'
   */
  mode?: 'block' | 'collect';
}

export interface ConstraintRunOutput {
  /** 旧形状结果（CLI 可读输出与退出码映射的消费面） */
  result: ConstraintCheckResult;
  /** 五轴事实报告（新消费面） */
  report: RunFactReport;
}

/**
 * 在已装配的 run 上执行约束检查（事实层 + 旧形状双出口）
 */
export async function runConstraintChecks(
  run: RunContext,
  request: ConstraintRunRequest
): Promise<ConstraintRunOutput> {
  const requestedProjectPath = request.context.projectPath ?? run.projectPath;
  if (path.relative(run.projectPath, requestedProjectPath) !== '') {
    throw new Error(
      `[harness] 约束运行项目根不匹配：run=${JSON.stringify(run.projectPath)}，` +
      `context=${JSON.stringify(requestedProjectPath)}。` +
      `同一 run 的 GitEvidence/RunEnv 绑定单一项目根，拒绝跨根取证；` +
      `请为目标项目根单独调用 createRun。`
    );
  }
  const context: ConstraintContext = {
    ...request.context,
    projectPath: run.projectPath,
  };
  const { result, items } = await run.checker.runChecks(
    context,
    run.merged,
    run.evidence,
    run.runEnv,
    request.mode === 'collect' ? 'collect' : 'block'
  );

  return {
    result,
    report: buildRunFactReport({
      runId: run.runId,
      source: run.source,
      policyHash: run.policyHash,
      items,
    }),
  };
}
