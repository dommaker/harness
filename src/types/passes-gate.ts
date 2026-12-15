/**
 * 测试门控类型定义
 */

/**
 * 验证证据的约定落点（项目根相对路径）
 *
 * 写方 = PassesGate.runTests（真实跑测试命令后落盘）与消费方外部验证事件；
 * 读方 = no_completion_without_verification checker（harness#183）。路径真相只此一处。
 */
export const EVIDENCE_DIR_REL = '.harness/evidence';

/**
 * 测试门控配置
 */
export interface PassesGateConfig {
  /** 是否启用 */
  enabled?: boolean;
  
  /**
   * 测试命令。缺省时走 core/validators/passes-gate.ts 的 detectTestCommand 探测：
   * test:ci → test（排除 echo 占位脚本）→ test:e2e → test:coverage → Python 标记 → go.mod；
   * 探不到则 fail-closed（不再兜底 'npm test'）
   */
  testCommand?: string;
  
  /** 是否需要证据 */
  requireEvidence?: boolean;
  
  /**
   * 是否允许部分通过：退出码为 0 时，输出里的失败信号不再否决判定。
   * 不赦免非零退出码（判定依据收在 core/validators/test-output.ts 的 judgeTestRun，ADR-0014）
   */
  allowPartialPass?: boolean;
}

/**
 * 测试结果（PassesGate.runTests 的产出：harness 真跑测试命令后的运行结果）
 */
export interface TaskTestResult {
  /** 是否通过 */
  passed: boolean;
  
  /** 测试命令 */
  command: string;
  
  /** 输出 */
  output?: string;
  
  /** 错误 */
  error?: string;
  
  /** 执行时间（毫秒） */
  duration?: number;
  
  /** 时间戳 */
  timestamp?: Date;
  
  /** 失败的测试列表 */
  failures?: string[];
  
  /** 证据路径 */
  evidence?: string;
}
