/**
 * 包根快捷函数（Phase 2 兼容 Adapter：收口到 RunFactory 装配链）
 *
 * 2026-12-12 架构评估 Phase 2「收口真实实现分叉」：checkConstraints /
 * collectConstraints 不再直建 ConstraintChecker / getInstance() 绕开装配，
 * 改为经 createRunFactory 装配（与 ProjectHarness 同一工厂、同一生效集链路与
 * 证据来源，入口装配分叉由构造收口），再调 runConstraintChecks 双出口执行体
 * 取旧形状 result 返回。
 *
 * 兼容契约逐字不动（验收：旧选项和异常契约不被静默改变）：
 * - options 签名（onTrace / customConfig）与 ConstraintCheckResult 返回形状不变；
 * - block 模式首个 error 级查实违规抛 ConstraintViolationError（#119 契约），
 *   collect 模式全量收集不抛；
 * - customConfig 不传/null = 加载项目 merged config（与 CLI 同一生效集），
 *   显式传入 = 尊重调用方覆盖；
 * - onTrace 为执行中回调（block 抛错时已完成的回调不丢失）；
 * - source 缺省 'library'（RunFactory 缺省），trace 经装配带 runId/source 盖章。
 *
 * 依赖方向：本文件 value-import run-facts（下行）；checker.ts 不 import 本文件
 * ——快捷函数从 checker.ts 整体搬入本文件正是为了断掉
 * checker → project-harness → run-factory → checker 的模块环。
 */

import type {
  ConstraintCheckResult,
  ConstraintContext,
  ConstraintResult,
} from '../../types/constraint';
import type { MergedConstraintsConfig } from '../../types/project-config';
import { createRunFactory } from '../run-facts/run-factory';
import { runConstraintChecks } from '../run-facts/constraint-run';

/**
 * checkConstraints / collectConstraints 选项（ADR-0003：包根/子路径统一 options 对象签名）
 */
export interface CheckConstraintsOptions {
  /**
   * 每条约束完成后的执行中回调（ADR-0044：trace 双轨收口）
   *
   * 经 RunFactory 装配注入 per-check 循环——block 模式抛 ConstraintViolationError
   * 时，已完成的检查回调已全部发出（事后遍历的旧实现异常路径整批丢失）。
   */
  onTrace?: (result: ConstraintResult) => void;
  /**
   * 可选，per-request 自定义约束配置；不传/null = 加载项目 merged config（ADR-0044
   * 假绿修复：包根缺省不再退化为裸内置 CONSTRAINTS——preset/config.yml 禁用项与
   * 应用层约束自此在库入口缺省生效，与 CLI 同一生效集）
   */
  customConfig?: MergedConstraintsConfig | null;
}

async function runQuickConstraints(
  context: ConstraintContext,
  options: CheckConstraintsOptions | undefined,
  mode: 'block' | 'collect'
): Promise<ConstraintCheckResult> {
  const factory = createRunFactory({
    projectPath: context.projectPath || process.cwd(),
    customConfig: options?.customConfig,
    onCheckResult: options?.onTrace,
    // source 缺省 'library'（RunFactoryOptions.source 缺省值）
  });
  const run = factory.startRun({});
  // 双出口执行体：block 模式 ConstraintViolationError 原样向上传播（#119 契约），
  // 旧形状 result 是快捷函数的既有返回面；事实 report 面由 ProjectHarness 消费
  const output = await runConstraintChecks(run, { context, mode });
  return output.result;
}

/**
 * 快捷函数：执行约束检查
 *
 * @param context 约束上下文
 * @param options.onTrace 每条约束完成后的执行中回调（block 抛错时已完成的回调不丢失）
 * @param options.customConfig 可选，per-request 自定义约束配置；不传/null = 项目 merged config
 */
export async function checkConstraints(
  context: ConstraintContext,
  options?: CheckConstraintsOptions
): Promise<ConstraintCheckResult> {
  return runQuickConstraints(context, options, 'block');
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
  return runQuickConstraints(context, options, 'collect');
}
