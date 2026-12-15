/**
 * PassesGate - 测试门控
 * 
 * 确保 task.passes 字段只能通过测试结果修改
 * 禁止 Agent 自评通过
 *
 * 「过了没」的判定依据不在本文件：唯一入口是 test-output.ts 的 judgeTestRun（ADR-0014）。
 * 证据落盘不在本文件：成功 = verification/record.ts 的 runAndRecord 写结构化
 * JSON 记录（.harness/evidence/test-*.json），失败 = 失败诊断写
 * .harness/evidence/failed/（旧 log 形状，人审排查用，不构成成功证据）。
 */

import { readPackageJson } from '../../utils/package-json';
import { errorMessage } from '../../utils/error';
import { existsSync } from 'fs';
import * as path from 'path';
import { EVIDENCE_DIR_REL } from '../../types/passes-gate';
import { runAndRecord } from '../verification/record';
import type {
  PassesGateConfig,
  TaskTestResult,
} from '../../types/passes-gate';


/**
 * 默认配置
 */
const DEFAULT_CONFIG: Required<PassesGateConfig> = {
  enabled: true,
  testCommand: '',
  requireEvidence: true,
  allowPartialPass: false,
};

/**
 * 检测项目的测试命令（唯一正本，CLI 与库调用共消费，架构评审 A2）
 *
 * 探测顺序：test:ci → test（排除 npm 默认 echo 占位脚本）→ test:e2e → test:coverage
 * → Python（pyproject.toml 或 pytest.ini 任一）→ go.mod。
 * 探不到返回 undefined，兜底策略归调用方（CLI 映射为 skip；PassesGate 内部 fail-closed）。
 */
export async function detectTestCommand(projectPath: string): Promise<string | undefined> {
  // package.json 缺失 = 非 Node 项目（继续探测其余类型）；在场但 JSON 损坏 → 抛出（fail-fast）
  const pkg = readPackageJson(projectPath);
  if (pkg) {
    if (pkg.scripts?.['test:ci']) {
      return 'npm run test:ci';
    }
    if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified"') {
      return 'npm test';
    }
    if (pkg.scripts?.['test:e2e']) {
      return 'npm run test:e2e';
    }
    if (pkg.scripts?.['test:coverage']) {
      return 'npm run test:coverage';
    }
  }

  // Python 项目：pyproject.toml 或 pytest.ini 任一命中
  for (const marker of ['pyproject.toml', 'pytest.ini']) {
    if (existsSync(path.join(projectPath, marker))) {
      return 'pytest';
    }
  }

  // Go 项目
  if (existsSync(path.join(projectPath, 'go.mod'))) {
    return 'go test ./...';
  }

  return undefined;
}

/**
 * PassesGate 类
 */
export class PassesGate {
  private config: Required<PassesGateConfig>;

  constructor(config: Partial<PassesGateConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * 运行测试（CLI 使用）
   *
   * `workDir` 必传：执行位置与证据落盘根都从这里来，不在本层取 cwd
   * （projectPath 只在 CLI 入口兜底一次，见 src/cli/commands/CONTEXT.md）
   */
  async runTests(workDir: string): Promise<{
    passed: boolean;
    /** 通过用例数；`null` = 未执行或输出里读不到通过计数（无汇总行），不编造成 1 或 0 */
    passedTests: number | null;
    /** 失败用例数；`null` = 未执行或命令判负但输出里读不到失败计数（进程被杀 / 输出无汇总行 / buffer 溢出等），不编造成 1 或 0 */
    failedTests: number | null;
    /** 总用例数；`null` = 未执行或通过或失败计数任一未知，不拿 0 或部分计数冒充总数 */
    totalTests: number | null;
    duration: number;
    failures?: { name: string; message: string }[];
    message?: string;
  }> {
    const startTime = Date.now();

    try {
      const testCommand = this.config.testCommand || await detectTestCommand(workDir);
      
      if (!testCommand) {
        return {
          passed: false,
          passedTests: null,
          failedTests: null,
          totalTests: null,
          duration: Date.now() - startTime,
          message: '未检测到测试命令',
        };
      }

      const result = await this.runTest(workDir, testCommand);const duration = Date.now() - startTime;

      // 解析测试数量
      const output = result.output || '';
      const passedMatch = output.match(/(\d+) passed/i);
      const failedMatch = output.match(/(\d+) failed/i);
      
      // 无汇总行时计数如实给 null，不推断测试数量（退出 0 只代表命令退出观察，
      // 不代表跑过 N 个用例）；judgeTestRun 的退出码为主 + 文本交叉否决契约不动。
      const passedTests = passedMatch?.[1] ? parseInt(passedMatch[1], 10) : null;
      const failedTests = failedMatch?.[1] ? parseInt(failedMatch[1], 10) : (result.passed ? 0 : null);
      const totalTests = passedTests !== null && failedTests !== null ? passedTests + failedTests : null;

      return {
        passed: result.passed,
        passedTests,
        failedTests,
        totalTests,
        duration,
        failures: result.failures?.map(f => ({ name: f, message: f })),
        message: result.passed ? '测试通过' : '测试失败',
      };
    } catch (error) {
      return {
        passed: false,
        passedTests: null,
        failedTests: null,
        totalTests: null,
        duration: Date.now() - startTime,
        message: errorMessage(error),
      };
    }
  }

  /**
   * 运行测试
   *
   * 执行与记录收在 verification/record.ts 的 runAndRecord：退出码来自执行器
   * 自己的观察；判过才写结构化成功记录（test-*.json），判负只写失败诊断
   * （failed/failed-*.log）——失败输出不再与成功证据同形（P0 修复）。
   */
  private async runTest(workDir: string, testCommand: string): Promise<TaskTestResult> {
    const timestamp = new Date();

    const run = await runAndRecord({
      command: testCommand,
      cwd: workDir,
      evidenceDir: path.join(workDir, EVIDENCE_DIR_REL),
      allowPartialPass: this.config.allowPartialPass,
    });

    return {
      passed: run.passed,
      command: testCommand,
      output: run.output,
      failures: run.failures,
      timestamp,
      evidence: run.recordPath ?? run.diagnosticPath,
    };
  }

}

