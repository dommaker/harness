/**
 * harness check 命令
 *
 * 检查约束是否满足（severity='error' 阻断 / severity='warning' 告警）
 * 工单 23：触发条件与证据检测迁至 core/constraints/context-builder
 * 约束集统一走 getMergedConstraintsConfig 生效集链路（preset/config 禁用）
 * harness#88：本命令是 trace 记录器的组合根——core 不上行依赖 monitoring，
 * 真实收集器在此经构造参数接线；#139：收集器锚根构造，trace 落点跟 --project-path 走
 */

import chalk from 'chalk';
import * as path from 'path';
import { createRun } from '../../core/run-facts/run';
import { runConstraintChecks } from '../../core/run-facts/constraint-run';
import {
  isEvaluatedFact,
  isPolicySkippedFact,
  isUnevaluatedFact,
} from '../../core/run-facts/facts';
import { createTraceRecorder } from '../../bootstrap/bootstrap';
import { CONSTRAINTS } from '../../core/constraints/definitions';
import {
  formatCommandPlan,
  planCommandsFromConstraints,
} from '../../core/command-execution-policy';
import { buildConstraintContext } from '../../core/constraints/context-builder';
import type { GitEvidence } from '../../core/constraints/git-evidence';
import type { RunEnv } from '../../core/constraints/run-env';
import { readJsonl } from '../../utils/jsonl';
import { DEFAULT_TRACE_FILE, type ExecutionTrace } from '../../types/trace';
import type { CheckFact } from '../../types/run-facts';
import { ConstraintViolationError, type ConstraintResult, type ConstraintTrigger } from '../../types/constraint';
import { log, processIO, type CommandIO, type CommandResult } from '../command-contract';
import { isCIEnvironment } from '../ci-policy';
import { fileStateIO, type StateIO } from '../state-io';

/** 证据行着色（与调用处所属结论块一致） */
const EVIDENCE_PAINT = {
  red: chalk.red,
  yellow: chalk.yellow,
  gray: chalk.gray,
} as const;

/**
 * 打印 checker 的判定证据行（harness#119）
 *
 * 文案由 checker 自行措辞（每行自描述），CLI 只负责缩进与着色——
 * 不在这里解释内容，否则证据形状与措辞会两头漂移。
 * 传 id 时首行挂上约束 id（提示块里没有父级结论行可依附）。
 */
function logEvidence(
  io: CommandIO,
  evidence: string[] | undefined,
  color: keyof typeof EVIDENCE_PAINT,
  id?: string
): void {
  const paint = EVIDENCE_PAINT[color];
  (evidence ?? []).forEach((line, index) => {
    log(io, paint(index === 0 && id ? `   - ${id}: ${line}` : `     ${line}`));
  });
}

/** runner 双出口按 ruleId 配对：事实负责分类与统计，旧结果只供人读 constraint/rule 等展示 */
interface CheckEntry {
  fact: CheckFact;
  legacy?: ConstraintResult;
}

export interface CheckOptions {
  /** 预设名称；**不传 = 按项目 `.harness/config.yml` 的 preset**（CLI 不给缺省值，见 commands/definitions.ts） */
  preset?: string;
  /** 是否只检查暂存文件 */
  staged: boolean;
  /** 触发条件 */
  trigger?: ConstraintTrigger;
  /** 项目路径 */
  projectPath?: string;
  /**
   * git 证据 adapter（非 CLI flag；#87）
   *
   * 缺省 = 本 run 独占一份真 git 证据。注入则与调用方共用同一证据快照，
   * 测试据此断言"同一 run 内每条 git 命令至多执行一次"。
   */
  evidence?: GitEvidence;
  /**
   * 运行级观察面（非 CLI flag；ADR-0023）
   *
   * 缺省 = 本 run 独占一份。注入则与调用方共用同一份上行数据读取，
   * 测试据此断言「同一次运行内同一项目文件至多读一次」。
   */
  runEnv?: RunEnv;
  /**
   * 状态文件接缝（非 CLI flag；ADR-0026）
   *
   * 缺省 = 真实 fs 实现（fileStateIO）。注入则 `.harness/.state.json` 的读写
   * 走替身，测试据此不碰真文件系统。
   */
  stateIO?: StateIO;
  /** 只读模式（CLI --read-only；D3 P0.5 Phase 1）：跳过项目 YAML 声明的命令执行 */
  readOnly?: boolean;
}

/**
 * 执行约束检查
 */
export async function check(
  options: CheckOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  log(io, chalk.blue('🔍 检查约束...'));
  log(io, chalk.gray(`预设: ${options.preset ?? '（按 config.yml，缺省 standard）'}`));

  try {
    const projectPath = options.projectPath || process.cwd();
    // 一次 run 一份证据与观察面（#87 / ADR-0023）：统一经 createRun 装配——
    // merged config / GitEvidence / RunEnv / command policy / trace / runId / policyHash
    // 与包根快捷函数共用同一装配链。
    const run = createRun({
      projectPath,
      preset: options.preset,
      readOnly: options.readOnly,
      source: 'cli',
      traceRecorder: createTraceRecorder(projectPath),
    });
    // 注入缝（#87 / ADR-0023 测试替身）：调用方传了证据/观察面即替换本 run 的装配件，
    // 一次 run 内 context-builder 与 checker 层仍共用同一实例
    const evidence = options.evidence ?? run.evidence;
    const runEnv = options.runEnv ?? run.runEnv;
    const effectiveRun = options.evidence || options.runEnv ? { ...run, evidence, runEnv } : run;
    const merged = run.merged;
    const stateIO = options.stateIO ?? fileStateIO(projectPath);

    if (merged.disabled.length > 0) {
      log(io, chalk.gray(`已禁用约束: ${merged.disabled.join(', ')}`));
    }
    const unknownIds = merged.unknownIds ?? [];
    if (unknownIds.length > 0) {
      log(io, chalk.yellow(`⚠️  配置中存在未知约束 id（已忽略，可清理）: ${unknownIds.join(', ')}`));
    }

    // 构建上下文（工单 23：触发条件与证据检测收敛至 core/constraints/context-builder）
    // #87：一次 run 一份 git 证据——context-builder 与 checker 层共用同一实例
    // ADR-0023：一次 run 一份运行级观察面——配置、源根探测全部共用同一份读取
    // 必须先于运行前清单构造：清单按 context 的 operation/extraTriggers 过滤
    // （与 checker 分发同口径，trigger 不匹配的约束不进清单）
    const context = buildConstraintContext({
      projectPath: options.projectPath,
      staged: options.staged,
      trigger: options.trigger,
      evidence,
      runEnv,
    });

    // 运行前清单（D3 P0.5 Phase 1）：列出本次将执行的项目声明命令；--read-only 下列出被跳过的。
    // 授权只来自 CLI flag——仓内 YAML 只声明命令，不作为授权来源。
    const commandPlan = planCommandsFromConstraints(merged.constraints, context);
    if (commandPlan.length > 0) {
      if (options.readOnly) {
        log(io, chalk.gray(`⏭️ --read-only：跳过 ${commandPlan.length} 条项目声明命令（未执行）:`));
      } else {
        log(io, chalk.yellow(`⚠️ 本次将执行 ${commandPlan.length} 条项目声明命令:`));
      }
      formatCommandPlan(commandPlan).forEach(line => log(io, chalk.gray(line)));
    }

    const changedFiles = context.changedFiles ?? [];
    if (changedFiles.length > 0) {
      log(io, chalk.gray(`变更文件: ${changedFiles.length} 个`));
    }
    log(io, chalk.gray(`触发条件: ${[context.operation, ...(context.extraTriggers ?? [])].join(', ')}`));

    // 执行约束检查（统一事实层：block 模式首个 error 级查实违规即抛
    // ConstraintViolationError——#119 契约不动；checker 崩溃已在执行体内隔离为
    // 故障结果，不以此处的异常路径表达）
    const { result, report: factReport } = await runConstraintChecks(effectiveRun, { context, mode: 'block' });

    // 输出结果
    log(io);

    // Phase 2：分类与统计唯一来源 = factReport.items；旧 result 仅提供 constraint/rule 等人读展示
    const legacyById = new Map([...result.errors, ...result.warnings].map(r => [r.id, r]));
    const entries: CheckEntry[] = factReport.items.map(fact => ({ fact, legacy: legacyById.get(fact.ruleId) }));
    const idOf = (e: CheckEntry) => e.legacy?.id ?? e.fact.ruleId;
    const reasonOf = (e: CheckEntry) => e.legacy?.skipReason ?? e.fact.message;
    const errorOf = (e: CheckEntry) => e.legacy?.error ?? e.fact.message;

    // skipped（not_applicable / unknown / not_run）单独列示，不进 pass/fail 统计
    const skippedResults = entries.filter(e => isUnevaluatedFact(e.fact));

    // required（error 级）项「没查成」（unknown/not_run，非约定未采用）：
    // 不产出「已检查」结论（ADR-0044 假绿修复——与 read-only 策略跳过同防线）
    const unevaluatedRequired = entries.filter(
      e => e.fact.required && (e.fact.execution === 'not_run' || e.fact.finding === 'unknown')
    );

    // severity='error'（违规即阻断）
    const evaluatedErrors = entries.filter(e => e.fact.required && isEvaluatedFact(e.fact));
    // 工具/配置故障（execution='failed'）：执行通道坏，不是查实违规——block 模式下
    // runner 不抛错、全量跑完，这里按 executionSuccessful=false 映射失败退出（ADR-0044），
    // 绝不产出「已检查」结论
    const faultResults = entries.filter(e => e.fact.required && e.fact.execution === 'failed');
    const errorViolations = entries.filter(e => e.fact.required && e.fact.finding === 'fail');
    // warning 级同款拆分：checker 崩溃不是「约束警告」违规——单独列示为检查器故障；
    // 不告警计数、不改退出码（warning 不阻断语义不变）
    const warningFaults = entries.filter(e => !e.fact.required && e.fact.execution === 'failed');
    const warningViolations = entries.filter(e => !e.fact.required && e.fact.finding === 'fail');
    const hasWarnings = entries.some(e => !e.fact.required);

    // 各段只打印、不早退（review 回修）：故障/未评估/违规同存时诊断全量可见，
    // 末尾按优先级（违规 > 未评估 > 故障，沿旧早退序）统一映射 kind
    let failReason: string | undefined;

    if (errorViolations.length === 0 && unevaluatedRequired.length === 0 && faultResults.length === 0) {
      if (evaluatedErrors.length > 0) {
        log(io, chalk.green(`✅ error 级约束: 声明范围内所选检查满足 (${evaluatedErrors.length} 条)`));
      } else {
        log(io, chalk.gray('⏭️ error 级约束: 已评估 0 条（本次声明范围内无已评估 error 项）'));
      }
    } else if (errorViolations.length > 0) {
      log(io, chalk.red(`❌ error 级约束违规: ${errorViolations.length} 条`));
      errorViolations.forEach(e => {
        if (e.legacy?.constraint) {
          log(io, chalk.red(`   - ${e.legacy.constraint.id}: ${e.legacy.constraint.message}`));
          log(io, chalk.red(`     ${e.legacy.constraint.rule}`));
          logEvidence(io, e.fact.evidence, 'red');
        }
      });
      log(io);
      log(io, chalk.red('🛑 error 级约束检查失败，请修复后再提交'));
      failReason ??= `error-severity constraint violated: ${errorViolations.map(e => e.legacy?.constraint?.id ?? e.fact.ruleId).join(', ')}`;
    }

    // severity='warning'（告警不阻断；故障行不在此列——见下方检查器故障段）
    if (warningViolations.length > 0) {
      log(io, chalk.yellow(`⚠️  warning 级约束警告: ${warningViolations.length} 条`));
      warningViolations.forEach(e => {
        if (e.legacy?.constraint) {
          log(io, chalk.yellow(`   - ${e.legacy.constraint.id}: ${e.legacy.constraint.message}`));
          logEvidence(io, e.fact.evidence, 'yellow');
        }
      });
    } else if (hasWarnings) {
      const evaluatedWarnings = entries.filter(e => !e.fact.required && isEvaluatedFact(e.fact));
      const passedWarnings = evaluatedWarnings.filter(e => e.fact.finding === 'pass').length;
      log(io, chalk.green(`✅ warning 级约束: ${passedWarnings}/${evaluatedWarnings.length} 通过`));
    }

    // 提示：通过但带证据（harness#119）——与本次变更无因果的仓库级漂移在此露出，
    // 不判违规、不改 exit code，只保证「看得见且能自己修」
    const hints = entries.filter(e => e.fact.finding === 'pass' && e.fact.evidence.length > 0);
    if (hints.length > 0) {
      log(io, chalk.gray(`💡 提示: ${hints.length} 条（不判违规，供参考）`));
      hints.forEach(e => logEvidence(io, e.fact.evidence, 'gray', idOf(e)));
    }

    // Skipped：约定未采用 / 证据未接线 / 输入不可得，未评估（不计通过/失败；harness#182 起原因随行列出）
    if (skippedResults.length > 0) {
      log(io, chalk.gray(`⏭️  跳过评估: ${skippedResults.length} 条（未评估，不计通过/失败）`));
      skippedResults.forEach(e => {
        const reason = reasonOf(e);
        log(io, chalk.gray(`   - ${idOf(e)}${reason ? `：${reason}` : ''}`));
      });
    }

    // read-only 且本 run 有声明命令被策略跳过：不产出「已检查」结论（假绿防线）。
    // 只认策略跳过（清单来源 ∩ ReadOnlyPolicy）——其他原因的未评估维持原 ok 语义。
    // kind 分界（2026-12-12 评估 §5.6）：本地 no-op 保持 skip（退出 0，用户自己选了
    // --read-only）；CI 中是「必需验证未完成」→ incomplete（退出 2），不能把
    // 「命令未执行」的绿混进 CI 结果
    if (options.readOnly) {
      const planSources = new Set(commandPlan.map(p => p.source));
      const policySkipped = entries.filter(
        e => isPolicySkippedFact(e.fact) && planSources.has(e.fact.ruleId)
      );
      if (policySkipped.length > 0) {
        const ci = isCIEnvironment();
        log(io);
        log(io, ci
          ? chalk.red(`❌ CI 中 read-only：${policySkipped.length} 条约束未评估（命令未执行），必需验证未完成`)
          : chalk.gray(`⏭️ read-only：${policySkipped.length} 条约束未评估（命令未执行），不产出「已检查」结论`));
        return {
          kind: ci ? 'incomplete' : 'skip',
          reason: `--read-only: ${policySkipped.length} constraints not evaluated (commands not executed)`,
        };
      }
    }

    // error 级「没查成」（ADR-0044）：证据未接线/取证失败等 unknown 与 not_run
    // 不阻断在 throw 上（没有查实违规），但绝不产出「已检查」结论
    if (unevaluatedRequired.length > 0) {
      log(io);
      log(io, chalk.red(`⏭️ error 级约束未评估: ${unevaluatedRequired.length} 条（不产出「已检查」结论）`));
      unevaluatedRequired.forEach(e => {
        const reason = reasonOf(e);
        log(io, chalk.gray(`   - ${idOf(e)}${reason ? `：${reason}` : ''}`));
      });
      failReason ??= `required constraints unevaluated: ${unevaluatedRequired.map(idOf).join(', ')}`;
    }

    // 检查器故障收尾（ADR-0044）：executionSuccessful=false 的表达——没有查实
    // 违规，但检查环境坏了，结果不可信；故障单列（非「违规/警告」措辞），
    // 不打「✅ 约束检查通过」。error 级故障映射失败退出；warning 级故障只列示
    // （warning 不阻断语义不变）
    if (faultResults.length > 0) {
      log(io);
      log(io, chalk.red(`❌ error 级检查器故障: ${faultResults.length} 条（工具/配置故障，非违规）`));
      faultResults.forEach(e => {
        log(io, chalk.red(`   - ${idOf(e)}${errorOf(e) ? `：${errorOf(e)}` : ''}`));
      });
      log(io);
      log(io, chalk.red('🛑 检查未完整执行（executionSuccessful=false），请修复检查环境'));
      failReason ??= `error-severity checker tool failure: ${faultResults.map(idOf).join(', ')}`;
    }
    if (warningFaults.length > 0) {
      log(io);
      log(io, chalk.yellow(`⚠️  warning 级检查器故障: ${warningFaults.length} 条（工具/配置故障，非警告违规）`));
      warningFaults.forEach(e => {
        log(io, chalk.yellow(`   - ${idOf(e)}${errorOf(e) ? `：${errorOf(e)}` : ''}`));
      });
    }

    if (failReason !== undefined) {
      return { kind: 'fail', reason: failReason };
    }

    log(io);
    if (evaluatedErrors.length > 0) {
      log(io, chalk.green('✅ 本次声明范围内所选检查满足（仅指本次 trigger/preset/disabled 选中项，不构成业务完成结论）'));
    } else {
      log(io, chalk.gray('本次声明范围内无已评估 error 项（0 条），不产出业务完成结论'));
    }

    // 智能提示
    const hint = await getSmartHint(projectPath, stateIO);
    if (hint) {
      log(io);
      log(io, chalk.gray('────────────────────────────────────'));
      log(io, hint);
      log(io, chalk.gray('────────────────────────────────────'));
    }
    return { kind: 'ok' };
  } catch (error) {
    // ConstraintViolationError = checkConstraints(block 模式) 的正常违规出口（业务错误），
    // 译成 fail 结果；其余异常（bug / IO 故障）不是判定结果，直抛——
    // CommandResult 判别联合是「判定」的契约，不是「程序崩溃」的收容所
    if (error instanceof ConstraintViolationError) {
      log(io);
      log(io, chalk.red(`❌ 约束检查异常: ${error.message}`));
      // block 抛错前已完成的检查器故障不随异常路径丢失（review 回修）——
      // 违规阻断时故障明细仍全量可见
      if (error.faults.length > 0) {
        log(io, chalk.red(`❌ error 级检查器故障: ${error.faults.length} 条（工具/配置故障，非违规）`));
        error.faults.forEach(r => {
          log(io, chalk.red(`   - ${r.id}${r.error ? `：${r.error}` : ''}`));
        });
      }
      return { kind: 'fail', reason: `check error: ${error.message}` };
    }
    throw error;
  }
}

/** 智能提示阈值：trace 累计条数首次达到此数才提示跑 status（判定只要「够不够」，不要总数） */
const TRACE_HINT_THRESHOLD = 50;

/**
 * 智能提示：检查是否需要提示用户下一步操作
 *
 * 状态读写经 StateIO（ADR-0026）：读-改-写，`status` 不再把 `shownHints` 抹掉，
 * 「首次达到阈值」的去重自此真生效。
 */
async function getSmartHint(projectPath: string, stateIO: StateIO): Promise<string | null> {
  const tracesPath = path.join(projectPath, DEFAULT_TRACE_FILE);

  // 只读够 TRACE_HINT_THRESHOLD 行即停（坏行照旧占位，条数口径与改前的纯计数逐字一致）——
  // traces.log 是 append-only 无上限文件，为一个比较符整读不成立
  // 计数去向：豁免（harness#100）——本消费面只输出「够不够」的提示行，没有可挂坏行计数的输出位
  const { records, skippedLines } = readJsonl<ExecutionTrace>(tracesPath, 'skip', {
    head: TRACE_HINT_THRESHOLD,
  });
  const traceCount = records.length + skippedLines;
  if (traceCount === 0) {
    return null;
  }
  // 读取状态（经接缝；文件缺失 → {}）
  const state = stateIO.read();
  state.shownHints = state.shownHints || [];

  const hints: string[] = [];

  // 条件 1: 记录数首次达到阈值
  if (traceCount >= TRACE_HINT_THRESHOLD && !state.shownHints.includes('trace_50')) {
    hints.push('📊 记录已足够，运行 harness status 查看统计');
    state.shownHints.push('trace_50');
  }

  // 保存状态
  if (hints.length > 0) {
    stateIO.write(state);
    return hints.join('\n');
  }

  return null;
}

/**
 * 列出所有约束（按 severity 分组）
 */
/** optionRoutes 一律以 (options) 调用；--list 不消费检查选项，形参仅占位 */
export function listLaws(_options: Partial<CheckOptions> = {}, io: CommandIO = processIO): CommandResult {
  log(io, chalk.blue('\n📜 所有约束:\n'));

  const groups: Array<{ severity: 'error' | 'warning'; heading: string; paint: (s: string) => string }> = [
    { severity: 'error', heading: '🔴 error 级 - 违规即阻断，无例外:', paint: chalk.red },
    { severity: 'warning', heading: '🟡 warning 级 - 违规发警告但不阻止:', paint: chalk.yellow },
  ];
  for (const group of groups) {
    log(io, group.paint(group.heading + '\n'));
    Object.values(CONSTRAINTS)
      .filter(c => c.severity === group.severity)
      .forEach(constraint => {
        log(io, group.paint(`  ${constraint.id}`));
        log(io, chalk.gray(`    ${constraint.rule}`));
        log(io, chalk.gray(`    ${constraint.message}`));
        log(io);
      });
  }
  return { kind: 'ok' };
}
