/**
 * harness report 命令
 *
 * 生成检查报告（接入真实约束检查数据）
 */

import chalk from 'chalk';
import * as fs from 'fs/promises';
import { createRun } from '../../core/run-facts/run';
import { runConstraintChecks } from '../../core/run-facts/constraint-run';
import { isPolicySkippedFact, isUnevaluatedFact } from '../../core/run-facts/facts';
import { createTraceRecorder } from '../../bootstrap/bootstrap';
import {
  formatCommandPlan,
  planCommandsFromConstraints,
} from '../../core/command-execution-policy';
import type { ConstraintContext } from '../../types/constraint';
import type { CheckFact, ViolationFact } from '../../types/run-facts';
import { log, processIO, type CommandIO, type CommandResult } from '../command-contract';
import { isCIEnvironment } from '../ci-policy';

export interface ReportOptions {
  /** 输出文件路径 */
  output?: string;
  /** 输出格式 */
  format: 'json' | 'markdown';
  /** 项目路径 */
  projectPath?: string;
  /** 只读模式（CLI --read-only；D3 P0.5 Phase 1）：跳过项目 YAML 声明的命令执行 */
  readOnly?: boolean;
}

interface ReportData {
  timestamp: string;
  projectPath: string;
  constraints: {
    total: number;
    errors: number;
    warnings: number;
    passed: number;
    /** 失败 error 级条数 */
    failed: number;
    warningViolations: number;
    /**
     * 未评估条数（D3 read-only 新增；普通模式缺席，保持既有 JSON 形状）
     *
     * read-only 下 = 声明命令未执行的三态 skipped 数；假绿防线——此时 passed 已扣除未评估。
     */
    skipped?: number;
    /** 未评估明细（D3 read-only 新增；普通模式缺席） */
    skippedConstraints?: Array<{
      id: string;
      skipReason?: string;
    }>;
    violations: Array<{
      id: string;
      severity: string;
      message: string;
    }>;
  };
  /**
   * 本 run 的机器可读事实基线（ADR-0046：performance 基线面）
   *
   * generationAdvances 是本 run 观察代际真实推进次数（副作用后缓存保守失效，
   * snapshot().generation() 可读——真值）；cacheHitRate 当前没有采集计数器，
   * 明确给 'unknown' 字符串而非 0（采集缺口，见 ADR-0046）。
   */
  run: {
    runId: string;
    source: string;
    policyHash: string;
    executionSuccessful: boolean;
    evaluationComplete: boolean;
    generationAdvances: number;
    cacheHitRate: 'unknown';
  };
}

/**
 * 生成检查报告
 */
export async function report(options: ReportOptions, io: CommandIO = processIO): Promise<CommandResult> {
  log(io, chalk.blue('📊 生成检查报告...'));

  const projectPath = options.projectPath || process.cwd();
  // 统一装配（ADR-0044）：merged config / command policy / trace 与 check 命令同一
  // createRun 链路；checker 的 trace 记录器锚根接线（#139：落点跟 --project-path 走）
  const run = createRun({
    projectPath,
    readOnly: options.readOnly,
    source: 'cli',
    traceRecorder: createTraceRecorder(projectPath),
  });
  const merged = run.merged;

  // 生效集口径与 check 命令同一入口（ADR-0033：应用层约束进 report 面的前提；
  // ADR-0044：统一 createRun 装配，不再各命令自算）
  const context: ConstraintContext = {
    operation: 'file_modification',
    projectPath,
  };

  // 运行前清单（D3 P0.5 Phase 1）：列出本次将执行的项目声明命令；--read-only 下列出被跳过的。
  // 清单按 context 的 operation/extraTriggers 过滤（与 checker 分发同口径）。
  const commandPlan = planCommandsFromConstraints(merged.constraints, context);
  if (commandPlan.length > 0) {
    if (options.readOnly) {
      log(io, chalk.gray(`⏭️ --read-only：跳过 ${commandPlan.length} 条项目声明命令（未执行）:`));
    } else {
      log(io, chalk.yellow(`⚠️ 本次将执行 ${commandPlan.length} 条项目声明命令:`));
    }
    formatCommandPlan(commandPlan).forEach(line => log(io, chalk.gray(line)));
  }

  // 收集模式（架构评审候选1）：不抛、全量收集，error 级违规如实进报告。
  // 统一事实层执行（ADR-0044）：与 check 命令同一 createRun 装配链。
  const { result, report: factReport } = await runConstraintChecks(run, { context, mode: 'collect' });

  // Phase 2：统计唯一来源 = factReport.items；旧 result 仅供 severity/skipReason 等人读展示。
  // 工具故障（execution='failed'）只体现在 run.executionSuccessful=false，不混入对象违规。
  const items = factReport.items;
  const legacyById = new Map([...result.errors, ...result.warnings].map(r => [r.id, r]));
  // 分母自洽：total = 本次 trigger 命中的约束数（trigger 未命中无 item）。
  const totalConstraints = items.length;
  const isErrorViolation = (f: CheckFact): f is ViolationFact => f.required && f.finding === 'fail';
  const isWarningViolation = (f: CheckFact): f is ViolationFact => !f.required && f.finding === 'fail';
  const failedErrors = items.filter(isErrorViolation);
  const failedWarnings = items.filter(isWarningViolation);
  const skippedResults = items.filter(isUnevaluatedFact);

  const violations = [...failedErrors, ...failedWarnings].map(fact => ({
    id: fact.ruleId,
    severity: legacyById.get(fact.ruleId)?.severity ?? fact.severity,
    message: fact.message || legacyById.get(fact.ruleId)?.error || '',
  }));

  // passed 只数 finding='pass'（真正评估且满足）的条数（ADR-0044 假绿修复）：
  // not_applicable / unknown / not_run / failed 都不计入通过。
  const passedCount = items.filter(f => f.finding === 'pass').length;
  const reportData: ReportData = {
    timestamp: new Date().toISOString(),
    projectPath,
    constraints: {
      total: totalConstraints,
      errors: items.filter(f => f.required).length,
      warnings: items.filter(f => !f.required).length,
      passed: passedCount,
      failed: failedErrors.length,
      warningViolations: failedWarnings.length,
      ...(options.readOnly
        ? {
            skipped: skippedResults.length,
            skippedConstraints: skippedResults.map(fact => ({
              id: fact.ruleId,
              skipReason: legacyById.get(fact.ruleId)?.skipReason ?? fact.message,
            })),
          }
        : {}),
      violations,
    },
    run: {
      runId: factReport.runId,
      source: factReport.source,
      policyHash: factReport.policyHash,
      executionSuccessful: factReport.executionSuccessful,
      evaluationComplete: factReport.evaluationComplete,
      // 观察代际真实推进次数（本 run 内副作用次数；无副作用 = 0 是真值）
      generationAdvances: run.runEnv.snapshot?.()?.generation() ?? 0,
      // 缓存命中率当前无采集计数器——明示缺口，不伪造 0（ADR-0046）
      cacheHitRate: 'unknown',
    },
  };

  let content: string;

  switch (options.format) {
    case 'json':
      content = JSON.stringify(reportData, null, 2);
      break;
    case 'markdown':
      content = generateMarkdownReport(reportData);
      break;
    default:
      content = JSON.stringify(reportData, null, 2);
  }

  if (options.output) {
    await fs.writeFile(options.output, content, 'utf-8');
    log(io, chalk.green(`✅ 报告已保存到: ${options.output}`));
  } else {
    log(io, content);
  }

  // read-only 且本 run 有声明命令被策略跳过：返回 skip（退出 0）而非 ok——
  // 上层不能把「命令未执行」的报告当完整验证结果；CI 中升级为 incomplete
  // （退出 2，必需验证未完成，见 2026-12-12 评估 §5.6）
  if (options.readOnly) {
    const planSources = new Set(commandPlan.map(p => p.source));
    const policySkipped = skippedResults.filter(
      f => isPolicySkippedFact(f) && planSources.has(f.ruleId)
    );
    if (policySkipped.length > 0) {
      return {
        kind: isCIEnvironment() ? 'incomplete' : 'skip',
        reason: `--read-only: ${policySkipped.length} constraints not evaluated (commands not executed)`,
      };
    }
  }
  return { kind: 'ok' };
}

function generateMarkdownReport(data: ReportData): string {
  const lines: string[] = [
    `# Harness 检查报告`,
    ``,
    `> 生成时间: ${data.timestamp}`,
    `> 项目路径: ${data.projectPath}`,
    ``,
    `---`,
    ``,
    `## 约束检查`,
    ``,
    `| 指标 | 数值 |`,
    `|------|------|`,
    `| 总约束 | ${data.constraints.total} |`,
    `| error 级 | ${data.constraints.errors} |`,
    `| warning 级 | ${data.constraints.warnings} |`,
    `| 通过 | ${data.constraints.passed} |`,
    `| 失败 (error) | ${data.constraints.failed} |`,
    `| 警告 (warning) | ${data.constraints.warningViolations} |`,
    // 跳过行只随 --read-only 出现（普通模式行集合保持既有形状）
    ...(data.constraints.skipped !== undefined ? [`| 跳过（未评估） | ${data.constraints.skipped} |`] : []),
    ``,
    `## Run 基线（机器可读）`,
    ``,
    `| 指标 | 数值 |`,
    `|------|------|`,
    `| runId | ${data.run.runId} |`,
    `| source | ${data.run.source} |`,
    `| executionSuccessful | ${data.run.executionSuccessful} |`,
    `| evaluationComplete | ${data.run.evaluationComplete} |`,
    `| 观察代际推进 | ${data.run.generationAdvances} |`,
    `| 缓存命中率 | ${data.run.cacheHitRate}（未采集，缺口明示） |`,
    ``,
  ];

  if (data.constraints.violations.length > 0) {
    lines.push(`### 违规项`, ``);
    data.constraints.violations.forEach(v => {
      lines.push(`- **${v.id}** (${v.severity}): ${v.message}`);
    });
    lines.push(``);
  }

  const skippedConstraints = data.constraints.skippedConstraints;
  if (skippedConstraints && skippedConstraints.length > 0) {
    lines.push(`### 跳过项`, ``);
    skippedConstraints.forEach(s => {
      lines.push(`- **${s.id}**: ${s.skipReason ?? '未评估'}`);
    });
    lines.push(``);
  }

  lines.push(`---`, `*报告由 @dommaker/harness 生成*`, ``);
  return lines.join('\n');
}

