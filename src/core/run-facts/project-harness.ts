/**
 * ProjectHarness（ADR-0044 Phase 1：一个 Module、两个窄执行入口）
 *
 * `createProjectHarness(options)` 创建对外唯一的约束执行 Module。公共 Interface 只有
 * `checkConstraints(request)` 与 `validateCheckpoints(request)` 两个入口，内部统一
 * 经 RunFactory 装配（merged config / GitEvidence / RunEnv / command policy /
 * trace / runId / policyHash——入口装配分叉的收口）。
 *
 * 两个入口都只返回五轴事实报告（RunFactReport / CheckFact）：核心产出
 * execution/finding/severity 前三轴，不返回 allowed / canProceed——政策决定
 * （allow/warn/review/deny）由 CLI/MCP/下游编排方各自的政策 Adapter 按事实计算
 * （XACML deny-biased 类比：required 项 unknown/not_run/failed 永不自动放行）。
 *
 * Gate 暂留 CLI 内部，不进本公共入口（ADR-0036/0038：不为假想需求建公共链式执行器）。
 */

import type { ConstraintContext } from '../../types/constraint';
import type { Checkpoint, CheckpointContext } from '../../types/checkpoint';
import type { RunFactReport } from '../../types/run-facts';
import { createRunFactory, type RunFactoryOptions } from './run-factory';
import { runConstraintChecks } from './constraint-run';
import { runCheckpointValidation } from './checkpoint-run';

export interface ProjectHarnessOptions extends RunFactoryOptions {}

export interface CheckConstraintsRequest {
  /** 约束上下文（operation 必填；projectPath 缺省 options.projectPath/cwd） */
  context: ConstraintContext;
  /**
   * block = 首个 error 级查实违规即抛 ConstraintViolationError（CLI check 语义，
   * #119 契约）；collect = 全量收集不抛。缺省 'collect'——库消费方拿全量事实面，
   * 阻断/放行结论由消费方政策层决定
   */
  mode?: 'block' | 'collect';
}

export interface ValidateCheckpointsRequest {
  /** 显式检查点列表（传入则跳过默认文件加载） */
  checkpoints?: Checkpoint[];
  /** 检查点文件路径（缺省 = <projectPath>/.harness/checkpoints.yml） */
  file?: string;
  /** 检查点上下文注入缝（env/output/customHandlers/sleep；commandPolicy 由 options 装配） */
  context?: Partial<CheckpointContext>;
}

/**
 * ProjectHarness 公共 Interface（仅两个执行入口；实现细节与 RunFactory 均不进此面）
 */
export interface ProjectHarness {
  /**
   * 执行 channel='gate' 的约束检查，返回五轴事实报告
   *
   * - required 项 finding='unknown' 或 execution='failed'/'not_run' 时
   *   evaluationComplete=false——调用方不得据此外推放行；
   * - trigger 未命中的约束不产生 item；
   * - 配置损坏（YAML 解析失败）照旧抛错（fail-fast，ADR-0040：损坏 ≠ 缺失）。
   */
  checkConstraints(request: CheckConstraintsRequest): Promise<RunFactReport>;

  /**
   * 执行 .harness/checkpoints.yml（或显式传入）的检查点验证，返回五轴事实报告
   *
   * 复用现有 CheckpointValidator（ADR-0036 分工不动）；检查点文件缺失 = 空报告
   * （items 为空、executionSuccessful/evaluationComplete 均为 true——无可评估项
   * 不等于评估不完整），损坏照旧抛错。
   */
  validateCheckpoints(request?: ValidateCheckpointsRequest): Promise<RunFactReport>;
}

/**
 * 创建 ProjectHarness（对外唯一约束执行 Module 的构造点）
 */
export function createProjectHarness(options: ProjectHarnessOptions = {}): ProjectHarness {
  const factory = createRunFactory(options);
  return {
    async checkConstraints(request: CheckConstraintsRequest): Promise<RunFactReport> {
      const run = factory.startRun({ projectPath: request.context.projectPath });
      const output = await runConstraintChecks(run, {
        context: request.context,
        mode: request.mode ?? 'collect',
      });
      return output.report;
    },

    async validateCheckpoints(request: ValidateCheckpointsRequest = {}): Promise<RunFactReport> {
      const run = factory.startRun({});
      const output = await runCheckpointValidation(run, request);
      return output.report;
    },
  };
}
