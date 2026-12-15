/**
 * harness passes-gate 命令
 * 
 * 运行测试门控，确保测试通过
 */

import chalk from 'chalk';
import { execAsync } from '../../utils/exec';
import { errorMessage } from '../../utils/error';
import { readCoverageSummaryPct } from '../../gates/coverage';
import { PassesGate, detectTestCommand } from '../../core/validators/passes-gate';
import type { PassesGateConfig } from '../../types/passes-gate';
import { log, processIO, type CommandIO, type CommandResult } from '../command-contract';
import { isCIEnvironment } from '../ci-policy';
import { parseNumericFlagOrReport } from '../../utils/numeric-flag';

export interface PassesGateOptions {
  /** 测试命令 */
  testCommand?: string;
  /** 项目路径 */
  projectPath?: string;
  /** 是否允许部分通过 */
  allowPartial?: boolean;
}

/**
 * 执行测试门控
 */
export async function runPassesGate(
  options: PassesGateOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  log(io, chalk.blue('🚦 运行测试门控...'));

  const projectPath = options.projectPath || process.cwd();

  // 检测测试命令
  let testCommand = options.testCommand;
  if (!testCommand) {
    testCommand = await detectTestCommand(projectPath);
  }

  if (!testCommand) {
    log(io, isCIEnvironment()
      ? chalk.red('❌ CI 中未检测到测试命令，必需验证未完成')
      : chalk.yellow('⚠️  未检测到测试命令，跳过测试门控'));
    log(io, chalk.gray('提示: 使用 --test-command 指定测试命令'));
    // kind 分界（2026-12-12 评估 §5.6）：本地 no-op 保持 skip（退出 0）；
    // CI 中测试门控是必需验证，没查成 → incomplete（退出 2）
    return {
      kind: isCIEnvironment() ? 'incomplete' : 'skip',
      reason: '未检测到测试命令',
    };
  }

  log(io, chalk.gray(`测试命令: ${testCommand}`));

  // 配置
  const config: PassesGateConfig = {
    enabled: true,
    testCommand,
    requireEvidence: false,
    allowPartialPass: options.allowPartial || false,
  };

  // 执行测试
  const passesGate = new PassesGate(config);

  try {
    const result = await passesGate.runTests(projectPath);
    const formatCount = (n: number | null): string => (n === null ? '未知' : String(n));

    log(io);
    log(io, chalk.gray('测试结果:'));
    log(io, chalk.gray(`  通过: ${formatCount(result.passedTests)}/${formatCount(result.totalTests)}`));
    log(io, chalk.gray(
      result.failedTests === null
        ? '  失败: 未取到计数（命令判负，但输出里没有失败计数行：进程被杀 / 无汇总 / 输出溢出这类，不代表「有几个用例红」）'
        : `  失败: ${formatCount(result.failedTests)}/${formatCount(result.totalTests)}`
    ));
    log(io, chalk.gray(`  耗时: ${result.duration}ms`));

    if (result.passed) {
      log(io);
      log(io, chalk.green('✅ 测试门控通过'));
      log(io, chalk.green('   task.passes = true (由测试结果设置)'));
    } else {
      log(io);
      log(io, chalk.red('❌ 测试门控未通过'));
      log(io, chalk.red('   task.passes = false'));
      if (result.message && result.message !== '测试失败') {
        log(io, chalk.gray(`   原因: ${result.message}`));
      }
      
      if (result.failures && result.failures.length > 0) {
        log(io, chalk.red('\n失败的测试:'));
        result.failures.forEach(f => {
          log(io, chalk.red(`  - ${f.name}: ${f.message}`));
        });
      }

      return {
        kind: 'fail',
        reason: result.failedTests === null
          ? `passes-gate denied: 未取到失败计数（命令判负且输出无汇总行）${result.message ? `｜${result.message}` : ''}`
          : `passes-gate denied: ${result.failedTests}/${formatCount(result.totalTests)} 个测试失败`,
      };
    }
    return { kind: 'ok' };
  } catch (error) {
    log(io, chalk.red(`\n❌ 测试执行失败: ${(error as Error).message}`));
    return { kind: 'fail', reason: `passes-gate 测试执行异常: ${(error as Error).message}` };
  }
}

/**
 * --coverage 路由入口（候选7）：projectPath 兜底 + 阈值装配窄化，
 * 自 definitions.ts 的 optionRoutes args 闭包移回命令模块。
 * `--coverage-threshold` 给到的恒是字符串（缺省 '80' 也是），脏输入 fail-loud
 * （harness#154，原先 parseInt 出 NaN → `totalCoverage >= NaN` 恒 false →
 * 打出自证异常的「覆盖率不足 (x% < NaN%)」），且先于任何覆盖率执行。
 */
export async function coverageCheck(
  options: Record<string, unknown>,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const threshold = parseNumericFlagOrReport(io, '--coverage-threshold', options.coverageThreshold as string | undefined, 'int');
  if (!threshold.ok) {
    return { kind: 'usage-error', reason: `passes-gate --coverage-threshold 非法阈值: "${threshold.raw}"` };
  }
  return checkCoverage(
    (options.projectPath as string) || process.cwd(),
    threshold.value,
    io,
  );
}

/**
 * 检查测试覆盖率
 */
export async function checkCoverage(
  projectPath: string,
  threshold: number = 80,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  log(io, chalk.blue(`📊 检查测试覆盖率 (阈值: ${threshold}%)...`));

  try {
    // 运行覆盖率检查
    await execAsync('npm test -- --coverage --coverageReporters=json-summary', {
      cwd: projectPath,
    });

    // 读取覆盖率报告（取数正本：缺失/损坏/字段缺失抛出，catch 统一 fail-loud）
    const totalCoverage = await readCoverageSummaryPct(projectPath);

    log(io, chalk.gray(`当前覆盖率: ${totalCoverage}%`));

    if (totalCoverage >= threshold) {
      log(io, chalk.green(`✅ 覆盖率达标 (${totalCoverage}% >= ${threshold}%)`));
      return { kind: 'ok' };
    }
    log(io, chalk.red(`❌ 覆盖率不足 (${totalCoverage}% < ${threshold}%)`));
    return { kind: 'fail', reason: `覆盖率不足: ${totalCoverage}% < ${threshold}%` };
  } catch (error) {
    // fail-loud：覆盖率命令失败 / 报告缺失 / JSON 损坏都是「没查到」，不是「查过了」——
    // 吞成 skip 退 0 会让门禁在故障时永远放行
    const message = errorMessage(error);
    log(io, chalk.red(`❌ 无法获取覆盖率信息: ${message}`));
    return { kind: 'fail', reason: `无法获取覆盖率信息: ${message}` };
  }
}
