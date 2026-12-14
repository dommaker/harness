/**
 * 包根快捷函数：与 CLI 共用 createRun 装配和约束执行体。
 * block 抛出 ConstraintViolationError，collect 全量收集；customConfig 与 onTrace 契约不变。
 * collectConstraintFacts 返回同一执行体的版本化事实报告，不产出业务放行结论。
 */

import type {
  ConstraintCheckResult,
  ConstraintContext,
  ConstraintResult,
} from '../../types/constraint';
import type { MergedConstraintsConfig } from '../../types/project-config';
import type { RunFactReport } from '../../types/run-facts';
import type { TraceRecorder } from './checker';
import { createRun } from '../run-facts/run';
import { runConstraintChecks } from '../run-facts/constraint-run';

/**
 * checkConstraints / collectConstraints 选项（ADR-0003：包根/子路径统一 options 对象签名）
 */
export interface CheckConstraintsOptions {
  /**
   * 每条约束完成后的执行中回调（ADR-0044：trace 双轨收口）
   *
   * 经 createRun 装配注入 per-check 循环——block 模式抛 ConstraintViolationError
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

/**
 * collectConstraintFacts 选项：沿用 CheckConstraintsOptions 的 customConfig/onTrace 语义，
 * 额外允许 HTTP/MCP Adapter 标注真实调用来源
 */
export interface CollectConstraintFactsOptions extends CheckConstraintsOptions {
  /** 调用来源；缺省 library，HTTP/MCP Adapter 应传真实来源 */
  source?: RunFactReport['source'];
  /**
   * 可选 trace v2 记录器（ADR-0046）：传入后由 harness 在每条约束完成时直接写出
   * schemaVersion=2 记录，携带本 run 的 runId/source 与五轴 execution/finding/reasonCode
   * （兼容字段 result/skipReason 照旧写出），消费方无需再用 onTrace 手转 v1。
   * 与 onTrace 相互独立、可同时传入；不传 = 不写 trace（缺省 no-op）。
   * 注意：本选项仅属 collectConstraintFacts；checkConstraints/collectConstraints 签名不变。
   */
  traceRecorder?: TraceRecorder;
}

function createQuickRun(context: ConstraintContext, options?: CollectConstraintFactsOptions) {
  return createRun({
    projectPath: context.projectPath || process.cwd(),
    customConfig: options?.customConfig,
    onCheckResult: options?.onTrace,
    source: options?.source,
    traceRecorder: options?.traceRecorder,
  });
}

async function runQuickConstraints(
  context: ConstraintContext,
  options: CheckConstraintsOptions | undefined,
  mode: 'block' | 'collect'
): Promise<ConstraintCheckResult> {
  const run = createQuickRun(context, options);
  // block 模式的 ConstraintViolationError 原样向上传播。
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

/**
 * 收集模式执行约束检查并返回版本化事实报告。
 * 只报告执行与检查结果，不产生业务放行结论。
 *
 * @param context 约束上下文
 * @param options.source 调用来源（缺省 library）
 * @param options.customConfig 可选，per-request 自定义约束配置；不传/null = 项目 merged config
 * @param options.traceRecorder 可选 trace v2 记录器，由 harness 直接落盘带 runId/source 与五轴的记录
 * @param options.onTrace 可选旧形状逐条回调（ConstraintResult），与 traceRecorder 并存
 */
export async function collectConstraintFacts(
  context: ConstraintContext,
  options?: CollectConstraintFactsOptions
): Promise<RunFactReport> {
  const run = createQuickRun(context, options);
  const output = await runConstraintChecks(run, { context, mode: 'collect' });
  return output.report;
}
