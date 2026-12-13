/**
 * 检查点验证跑（ADR-0044）
 *
 * 复用现有 CheckpointValidator（ADR-0036 分工不动：检查点引擎不并入约束执行循环），
 * 统一三件事：默认 `.harness/checkpoints.yml` 加载（fail-fast 口径不变：缺失 = 合法空、
 * 损坏 = 抛错）、命令执行策略经 RunContext 注入（read-only 零副作用）、
 * 结果映射为五轴事实报告。
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import * as yaml from '../../utils/yaml';
import { CheckpointValidator, assertCheckpointShape } from '../validators/checkpoint';
import type { Checkpoint, CheckpointContext, CheckpointResult } from '../../types/checkpoint';
import type { RunFactReport } from '../../types/run-facts';
import type { RunContext } from './run-factory';
import { buildRunFactReport, checkpointResultsToFacts } from './facts';

/** 检查点默认文件（项目根相对路径；cli scaffold-templates 的 DEFAULT_CHECKPOINT_FILE 同源 re-export） */
export const DEFAULT_CHECKPOINTS_FILE = '.harness/checkpoints.yml';

/**
 * 加载检查点配置文件
 *
 * 缺失（ENOENT）= 合法空（返回 []）；YAML 损坏 / 读取失败（权限等）= 抛出
 * （fail-fast：损坏 ≠ 缺失，损坏被报成「未找到」会让门禁在脏配置上永远放行）。
 * 逐条按 type 校验 config 必填字段（assertCheckpointShape 指名字段，不 as 强转蒙混）。
 *
 * onMissing：ENOENT 时的回调（CLI 打印「未找到检查点文件」提示用；
 * ProjectHarness 路径不需要——空检查点 = 空报告是合法结果）。
 */
export async function loadCheckpointsFile(
  filePath: string,
  onMissing?: (filePath: string) => void
): Promise<Checkpoint[]> {
  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      onMissing?.(filePath);
      return [];
    }
    throw error;
  }
  const data = yaml.load(content) as { checkpoints?: unknown } | null;
  const checkpoints = data?.checkpoints ?? [];
  assertCheckpointShape(checkpoints, filePath);
  return checkpoints as Checkpoint[];
}

export interface CheckpointRunRequest {
  /** 显式检查点列表（传入则跳过文件加载） */
  checkpoints?: Checkpoint[];
  /** 检查点文件路径（缺省 = <projectPath>/.harness/checkpoints.yml） */
  file?: string;
  /**
   * 检查点上下文补充（env/output/customHandlers/sleep/workdir 等注入缝；
   * projectPath/workdir 缺省 run 的项目根，commandPolicy 恒由 RunContext 装配
   * ——副作用授权不进请求面，目标仓 YAML 无法自我授权）
   */
  context?: Partial<CheckpointContext>;
}

export interface CheckpointRunOutput {
  /** 实际生效的检查点定义（与 results 等长对位） */
  checkpoints: Checkpoint[];
  /** 旧形状验证结果（CLI validate 输出/退出码映射的消费面） */
  results: CheckpointResult[];
  /** 五轴事实报告（新消费面） */
  report: RunFactReport;
}

/**
 * 在已装配的 run 上执行检查点验证（事实层 + 旧形状双出口）
 */
export async function runCheckpointValidation(
  run: RunContext,
  request: CheckpointRunRequest = {}
): Promise<CheckpointRunOutput> {
  const checkpoints =
    request.checkpoints ??
    (await loadCheckpointsFile(request.file ?? path.join(run.projectPath, DEFAULT_CHECKPOINTS_FILE)));

  const context: CheckpointContext = {
    ...request.context,
    projectPath: request.context?.projectPath ?? run.projectPath,
    workdir: request.context?.workdir ?? run.projectPath,
    commandPolicy: run.commandPolicy,
  };

  const validator = new CheckpointValidator();
  const results: CheckpointResult[] = [];
  for (const checkpoint of checkpoints) {
    results.push(await validator.validate(checkpoint, context));
  }

  const items = checkpointResultsToFacts(checkpoints, results);
  return {
    checkpoints,
    results,
    report: buildRunFactReport({
      runId: run.runId,
      source: run.source,
      policyHash: run.policyHash,
      items,
    }),
  };
}
