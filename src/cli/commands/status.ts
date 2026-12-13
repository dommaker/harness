/**
 * harness status 命令
 *
 * 显示 Harness 状态、统计、异常检测 + 智能建议
 */

import chalk from 'chalk';
import * as fs from 'fs';
import * as path from 'path';
import { summarizeTraces, detectTraceAnomalies } from '../../monitoring/trace-analyzer';
import { readJsonl } from '../../utils/jsonl';
import { DEFAULT_TRACE_FILE, traceSchemaVersion } from '../../types/trace';
import type { ExecutionTrace } from '../../types/trace';
import type { TraceSummary, TraceAnomaly } from '../../types/trace';
import { log, logError, processIO, type CommandIO, type CommandResult } from '../command-contract';
import { fileStateIO, type StateIO } from '../state-io';

export interface StatusOptions {
  /** 项目路径 */
  projectPath?: string;
  /** 详细模式 */
  detail?: boolean;
  /** 只显示异常 */
  anomalies?: boolean;
  /**
   * 状态文件接缝（非 CLI flag；ADR-0026）
   *
   * 缺省 = 真实 fs 实现（fileStateIO）。注入则 `.harness/.state.json` 的读写
   * 走替身，测试据此不碰真文件系统。
   */
  stateIO?: StateIO;
}

/**
 * 显示 Harness 状态
 */
export async function status(options: StatusOptions, io: CommandIO = processIO): Promise<CommandResult> {
  const projectPath = options.projectPath || process.cwd();
  const harnessDir = path.join(projectPath, '.harness');
  const tracesPath = path.join(projectPath, DEFAULT_TRACE_FILE);
  const stateIO = options.stateIO ?? fileStateIO(projectPath);

  log(io, chalk.blue('📊 Harness 状态'));
  log(io);

  // 检查是否初始化
  if (!fs.existsSync(harnessDir)) {
    log(io, chalk.yellow('⚠️  未初始化'));
    log(io, chalk.gray('💡 运行 harness init 初始化项目'));
    return { kind: 'ok' };
  }

  // 检查 trace 文件
  if (!fs.existsSync(tracesPath)) {
    log(io, chalk.yellow('⚠️  暂无 Trace 记录'));
    log(io, chalk.gray('💡 运行 harness check 开始记录'));
    return { kind: 'ok' };
  }

  // 读取 trace 文件：坏行策略 skip（原 null + filter(Boolean) 语义不变，harness#82）
  // traceCount 保持原始非空行数口径（合法 + 跳过），与改前显示逐字节一致；
  // filter(Boolean) 沿用原语义：parse 成功但值为 falsy 的行（如 "null"）不进分析
  // 计数去向：harness#100——skippedLines 另起一行走 stderr 告知（口径不改，只补告知）。
  // 不经 TraceCollector.readReport()：本命令按 -p 的 projectPath 直读读链正本，且要的是
  // records + skippedLines 的原始行数口径；下游只做纯判定（ADR-0020 直调模块级函数）
  const { records, skippedLines } = readJsonl<ExecutionTrace>(tracesPath, 'skip');
  const traces = records.filter(Boolean);
  const traceCount = records.length + skippedLines;
  // trace 字节与新旧基线（ADR-0046）：真实文件字节 + 按 schemaVersion/source 分布
  // （statSync 失败/不可用 → 0：旁路观测不阻断状态输出）
  let traceBytes = 0;
  try {
    traceBytes = fs.statSync(tracesPath).size;
  } catch {
    traceBytes = 0;
  }
  const baseline = { v1: 0, v2: 0 };
  const bySource: Record<string, number> = {};
  for (const t of traces) {
    baseline[traceSchemaVersion(t)]++;
    const src = t.source ?? 'unknown';
    bySource[src] = (bySource[src] ?? 0) + 1;
  }

  // 生成统计（数据进数据出，无需 collector/分析器实例）
  const summaries = summarizeTraces(traces);
  const anomalies = detectTraceAnomalies(summaries);

  // 基本统计
  log(io, chalk.gray(`记录数: ${traceCount} 条`));
  // trace 基线（ADR-0046）：真实字节 + 新旧行按版本/来源分开；
  // 写入延迟不在本面——那是写入进程 TraceCollector.getWriteStats() 的统计，
  // 读侧进程没有该实例是真实采集边界（absent，不显示 0）
  const sourceDist = Object.entries(bySource).map(([k, v]) => `${k}=${v}`).join(', ');
  log(io, chalk.gray(`trace: ${traceBytes} bytes | v1=${baseline.v1} v2=${baseline.v2} | 来源: ${sourceDist || '（无）'}`));
  log(io);

  // 数据不完整必须让看报告的人知道（harness#100）：诊断信息走 stderr，
  // stdout 报告体口径与字节不变；无损坏零噪声
  if (skippedLines > 0) {
    logError(io, `⚠️  trace 文件有 ${skippedLines} 行损坏已跳过，上述记录数含坏行，统计只基于其余合法记录`);
  }

  if (options.anomalies) {
    // 只显示异常
    if (anomalies.length === 0) {
      log(io, chalk.green('✅ 未发现异常'));
    } else {
      log(io, chalk.yellow(`⚠️  发现 ${anomalies.length} 个异常:`));
      log(io);
      anomalies.forEach((a: TraceAnomaly) => {
        log(io, chalk.yellow(`  ${a.constraintId}`));
        log(io, chalk.gray(`    类型: ${a.type}`));
        log(io, chalk.gray(`    当前值: ${a.data.currentRate}`));
        log(io, chalk.gray(`    阈值: ${a.data.threshold}`));
        log(io);
      });

      // 下一步建议
      log(io, chalk.blue('💡 下一步建议:'));
      log(io, chalk.gray('  运行 harness status --detail 查看详情'));
    }
    return { kind: 'ok' };
  }

  // 显示约束统计
  log(io, chalk.blue('📈 约束统计:'));
  log(io);

  // severity='error'
  const errorSummaries = summaries.filter((s: TraceSummary) => s.severity === 'error');
  if (errorSummaries.length > 0) {
    log(io, chalk.red('🔴 error 级约束:'));
    errorSummaries.forEach((s: TraceSummary) => {
      const status = s.passRate >= 1 ? '✅' : '❌';
      log(io, `  ${status} ${s.constraintId}`);
      if (options.detail) {
        log(io, chalk.gray(`     检查: ${s.totalChecks} | 通过: ${(s.passRate * 100).toFixed(0)}% | 失败: ${(s.failRate * 100).toFixed(0)}% | 评估: ${s.evaluatedChecks ?? '-'} | unknown: ${s.unknownCount ?? 0} | failed: ${s.failedCount ?? 0} | not_run: ${s.notRunCount ?? 0}`));
      }
    });
    log(io);
  }

  // severity='warning'
  const warningSummaries = summaries.filter((s: TraceSummary) => s.severity === 'warning');
  if (warningSummaries.length > 0) {
    log(io, chalk.yellow('🟡 warning 级约束:'));
    warningSummaries.forEach((s: TraceSummary) => {
      const status = s.passRate >= 0.8 ? '✅' : s.passRate >= 0.5 ? '⚠️' : '❌';
      log(io, `  ${status} ${s.constraintId}`);
      if (options.detail) {
        log(io, chalk.gray(`     检查: ${s.totalChecks} | 通过: ${(s.passRate * 100).toFixed(0)}% | 失败: ${(s.failRate * 100).toFixed(0)}% | 评估: ${s.evaluatedChecks ?? '-'} | unknown: ${s.unknownCount ?? 0} | failed: ${s.failedCount ?? 0} | not_run: ${s.notRunCount ?? 0}`));
      }
    });
    log(io);
  }

  // 异常检测
  if (anomalies.length > 0) {
    log(io, chalk.yellow(`⚠️  发现 ${anomalies.length} 个异常`));
    log(io);
    anomalies.slice(0, 3).forEach((a: TraceAnomaly) => {
      log(io, chalk.yellow(`  - ${a.constraintId}: ${a.type}`));
    });
    log(io);
  }

  // 更新状态文件：读-改-写（ADR-0026 决策 2）——不再整文件重写，
  // 否则 check 写入的 shownHints 会被抹掉、智能提示去重失效
  stateIO.write({ ...stateIO.read(), lastStatusRun: new Date().toISOString() });

  // 下一步建议
  log(io, chalk.blue('💡 下一步建议:'));
  if (anomalies.length > 0) {
    log(io, chalk.gray('  harness status --detail # 查看详细状态'));
  } else if (traceCount >= 100) {
    log(io, chalk.gray('  • 状态良好，继续保持！'));
  } else {
    log(io, chalk.gray('  • 继续积累数据，记录越多分析越准确'));
  }
  return { kind: 'ok' };
}
