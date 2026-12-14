/**
 * 约束检查器接缝类型（工单 21）
 *
 * checker.ts 的 per-constraint 实现拆分到 checkers/ 目录，
 * 通过 ConstraintCheck 接口 + CheckEnv 环境与编排层解耦。
 */

import type { ConstraintContext } from '../../../types/constraint';
import type { CommandExecutionPolicy } from '../../../types/command-execution-policy';
import type {
  FailureReasonCode,
  NotApplicableReasonCode,
  ReasonCode,
  UnknownReasonCode,
} from '../../../types/run-facts';
import { createRunEnv, type RunEnv } from '../run-env';

/**
 * 带机器可读原因码的检查故障（Phase 2：替代中文正则猜分类与 ConfigInvalid 借 skip 表达）
 *
 * 工具/配置/执行通道故障与对象违规（CheckerOutcome.kind='fail'）分开：
 * runner 捕获后归一为 CheckFact execution='failed'（不置 finding/severity），
 * 并投影旧 ConstraintResult（satisfied=false + reasonCode + error）。
 */
export class ConstraintCheckFaultError extends Error {
  /** 故障原因码（execution='failed' 组） */
  readonly reasonCode: FailureReasonCode;
  /** 故障附带的诊断证据行（如命令截断输出；缺省空数组） */
  readonly evidence: string[];

  constructor(reasonCode: FailureReasonCode, message: string, evidence: string[] = []) {
    super(message);
    this.name = 'ConstraintCheckFaultError';
    this.reasonCode = reasonCode;
    this.evidence = evidence;
  }
}

/**
 * 检查环境：一次 run 内共享的观察面与证据提供者（ADR-0023 决策 1）
 *
 * = `RunEnv`（项目上行数据的读取：config.yml / 源根，run 内至多一次）
 *   + `context` + git/扫描证据。前者不含 context，故只能派生不能合并成一个对象。
 *
 * - stagedDiff/stagedDiffNames：run 内 git 命令至多一次（工单 18 / #87）
 * - srcScan：run 内同根源码扫描至多一次（缓存挂在 RunEnv 上，P1.1）
 */
export interface CheckEnv extends RunEnv {
  /** 约束上下文（operation/changedFiles/各类证据标志） */
  context: ConstraintContext;
  /** staged 全量 diff（run 内 memoized） */
  stagedDiff(): Promise<string>;
  /** staged 变更文件名列表（run 内 memoized） */
  stagedDiffNames(): Promise<string>;
  /** 源码根相对路径文件列表（run 内 cached） */
  srcScan(root: string): string[];
  /**
   * 证据输入是否可得（harness#182 输入契约）
   *
   * 编排层按 ConstraintCheck.needs 比对，不可得即显式降级 skip，不再让 checker
   * 对空证据做出「假合规」判定。必传：buildCheckEnv 恒填充，手写 env 一律显式给。
   */
  evidenceAvailable(input: CheckEvidenceInput): boolean;

  /**
   * 命令执行策略（D3 P0.5 Phase 1；可选成员，缺省 = 默认执行）
   *
   * 由编排层（ConstraintChecker 构造注入）挂上：readOnly = true 时 runner 在
   * evaluate 前对声明了 `projectCommand` 的 checker 统一产出 not_run + ReadOnlyPolicy
   * （零执行）。手写 env 不携带 = 默认执行（库调用兼容）。
   */
  commandPolicy?: CommandExecutionPolicy;
}

/**
 * 证据提供者组：git diff / 源码扫描的 memoized I/O
 *
 * 由调用方绑定后传入 buildCheckEnv（#87：git 两项绑 GitEvidence adapter 实例，
 * 一次 run 一份，命令级 memo 在 adapter 层）；工厂本身不做 memoization。
 */
export interface EvidenceProviders {
  /** staged 全量 diff */
  stagedDiff(): Promise<string>;
  /** staged 变更文件名列表 */
  stagedDiffNames(): Promise<string>;
  /** 源码根相对路径文件列表 */
  srcScan(root: string): string[];
  /** 证据输入是否可得（harness#182） */
  available(input: CheckEvidenceInput): boolean;
}

/** git 证据输入种类（harness#182 输入契约的比对单元） */
export type CheckEvidenceInput = 'stagedDiff' | 'stagedDiffNames';

/**
 * 构造 CheckEnv：生产侧唯一构造点
 *
 * - providers 传入 = 证据接线，checker 正常评估
 * - 'none' = 显式不接证据：证据函数返回空，声明了 git 证据需求的
 *   checker 由编排层按 needs 契约降级 skip
 * - runEnv = 本 run 的运行级观察面（ADR-0023）：传入即与 context-builder 及
 *   其余 checker 共用同一份上行数据读取；不传则自造一枚，只服务本次调用
 * - commandPolicy = 本 run 的命令执行策略（D3）：传入即挂上 env，exec 模板
 *   checker 在 read-only 下三态跳过；不传 = 默认执行
 *
 * 下游消费方若需 git 证据，传真实 providers 即可。
 */
export function buildCheckEnv(
  context: ConstraintContext,
  evidence: EvidenceProviders | 'none',
  runEnv?: RunEnv,
  commandPolicy?: CommandExecutionPolicy
): CheckEnv {
  const projectPath = context.projectPath || process.cwd();
  const run = runEnv ?? createRunEnv(projectPath);
  if (evidence === 'none') {
    return {
      ...run,
      context,
      stagedDiff: async () => '',
      stagedDiffNames: async () => '',
      srcScan: () => [],
      evidenceAvailable: () => false,
      commandPolicy,
    };
  }
  const { available, ...providers } = evidence;
  return { ...run, context, ...providers, evidenceAvailable: available, commandPolicy };
}

/**
 * 内置 checker 判别联合输出（Phase 2 收窄）
 *
 * - pass / fail：已完成评估，`evidence` 为自描述证据行（string[]）；
 *   `pass` 带非空 evidence = 不判违规的提示（hints），`fail` = 查实对象违规。
 * - not_applicable：约定未采用（`ConventionAbsent`），不阻断且不计入未评估失败。
 * - unknown：评估动作完成但无法判定（`EvidenceMissing` / `ChangedFilesNotWired` / `MtimeTie`），
 *   required 项不保持通过。
 *
 * 配置/工具故障（如 `ConfigInvalid`）不混入本联合：抛 `ConstraintCheckFaultError`；
 * read-only 政策未执行由 runner 在 evaluate 前统一产出 `not_run`。
 */
export type CheckerOutcome =
  | { kind: 'pass'; evidence: string[] }
  | { kind: 'fail'; evidence: string[] }
  | { kind: 'not_applicable'; reasonCode: NotApplicableReasonCode; message: string }
  | { kind: 'unknown'; reasonCode: UnknownReasonCode; message: string };

/**
 * 带原因的跳过（harness#182）
 *
 * @deprecated 新内置 checker 请返回 `CheckerOutcome` 的 `not_applicable` / `unknown`
 * 分支；本形状仅为外部旧式 SDK checker 兼容保留，`normalizeCheckOutcome` 仍归一它。
 */
export interface CheckSkip {
  skip: true;
  /** 未评估原因（如「staged diff 不可得（git 取证失败）」） */
  reason: string;
  /**
   * 机器可读原因码（ADR-0044；skip 分类的唯一口径）
   *
   * 缺省 = ConventionAbsent（约定未采用，兼容旧形状）。降级类 skip
   * （证据缺失 / 变更清单未接线 / 同刻未知 / read-only 策略）必须显式标注，
   * 编排层据此区分 not_applicable（不阻断）与 unknown/not_run（required 项不保持 passed）。
   */
  reasonCode?: ReasonCode;
}

/**
 * 检查结果联合：内置 `CheckerOutcome` + 旧公共 SDK 兼容输入。
 *
 * @deprecated 新 checker 实现请标注返回 `CheckerOutcome`；`boolean | 'skip' | CheckSkip |
 * CheckDetail` 旧分支仅为兼容外部已发布 SDK 消费方保留，由 `normalizeCheckOutcome` 统一归一。
 */
export type CheckOutcome = CheckerOutcome | boolean | 'skip' | CheckSkip | CheckDetail;

/**
 * 带证据的检查结果（harness#119）
 *
 * @deprecated 新内置 checker 请返回 `CheckerOutcome`（`{ kind: 'pass' | 'fail', evidence }`）；
 * 本形状仅为兼容外部旧式 SDK checker 保留，`normalizeCheckOutcome` 仍归一它。
 */
export interface CheckDetail {
  /** false = 违反；true = 满足 */
  pass: boolean;
  /** 证据行（每条自描述，如「变更文件未登记: src/foo.ts」） */
  evidence?: string[];
}

/** 归一后的检查结果：编排层 / gate 唯一消费形状 */
export interface NormalizedOutcome {
  satisfied: boolean;
  skipped: boolean;
  evidence: string[];
  /** 未评估原因（harness#182；仅 skipped=true 时可能携带，进 CLI 跳过清单与 trace） */
  skipReason?: string;
  /** 机器可读原因码（ADR-0044；仅 skipped=true 时携带；缺省 = ConventionAbsent） */
  reasonCode?: ReasonCode;
}

/** 证据条数上限：trace 是 JSONL，缺口上百项时不能整仓落盘 */
export const MAX_EVIDENCE_ITEMS = 10;

/**
 * 组装证据行：一行说明 + 逐条依据（超限截断）
 *
 * 每行自描述且不带缩进——缩进由消费端（CLI / gate 理由 / error 级异常文案）决定，trace 原样存。
 * 修复入口不写在这里：那是各约束自己的事，写进各自的 summary 行（docs_freshness 的
 * 幽灵条目与 sync-docs 无关，共用一个指针会误导）。
 */
export function formatEvidence(summary: string, items: string[]): string[] {
  const shown = items.slice(0, MAX_EVIDENCE_ITEMS);
  const hidden = items.length - shown.length;
  return [...(summary ? [summary] : []), ...shown, ...(hidden > 0 ? [`…另 ${hidden} 项`] : [])];
}

/**
 * 归一 CheckerOutcome 与旧公共 SDK 输入（boolean | 'skip' | CheckSkip | CheckDetail）
 * 为统一形状 NormalizedOutcome。
 *
 * skip 恒不携带证据：未评估的约束不得留下证据行（否则统计侧会把「没查」读成「查出问题」）。
 * 注意：本函数只做形状归一；故障（ConstraintCheckFaultError）由 runner 捕获映射为
 * execution='failed'，read-only 由 runner 在 evaluate 前映射为 not_run。
 */
export function normalizeCheckOutcome(outcome: CheckOutcome): NormalizedOutcome {
  if (typeof outcome === 'boolean') return { satisfied: outcome, skipped: false, evidence: [] };
  if (outcome === 'skip') {
    // 裸 'skip' 旧形状 = 存在性探测（约定未采用）的兼容路径
    return { satisfied: true, skipped: true, evidence: [], reasonCode: 'ConventionAbsent' };
  }
  if ('kind' in outcome) {
    if (outcome.kind === 'pass' || outcome.kind === 'fail') {
      return { satisfied: outcome.kind === 'pass', skipped: false, evidence: outcome.evidence };
    }
    return {
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: outcome.message,
      reasonCode: outcome.reasonCode,
    };
  }
  if ('skip' in outcome) {
    return {
      satisfied: true,
      skipped: true,
      evidence: [],
      skipReason: outcome.reason,
      // 缺省归 ConventionAbsent：旧 CheckSkip 形状全部来自约定未采用类探测
      reasonCode: outcome.reasonCode ?? 'ConventionAbsent',
    };
  }
  return {
    satisfied: outcome.pass,
    skipped: false,
    evidence: outcome.evidence ?? [],
  };
}

/**
 * 检查器声明式输入契约（harness#182）
 *
 * checker 声明自己吃什么输入；编排层在 evaluate 前比对环境实际供给，
 * 缺输入即统一显式降级（带原因的 skipped），代替各 checker 自行静默退化
 * （如对空 diff 假 pass）。
 */
export interface CheckInputNeeds {
  /** git 证据输入：env.evidenceAvailable 报不可得 → 降级 skip */
  evidence?: CheckEvidenceInput[];
}

/**
 * 输入契约比对：返回缺项描述（空数组 = 输入齐备，可进入评估）
 *
 * 每条缺项自描述（直接进 skip reason）。
 */
export function findMissingInputs(check: ConstraintCheck, env: CheckEnv): string[] {
  const missing: string[] = [];
  for (const input of check.needs?.evidence ?? []) {
    if (!env.evidenceAvailable(input)) {
      missing.push(
        input === 'stagedDiff'
          ? 'staged diff 不可得（git 取证失败或未接线）'
          : 'staged 变更文件清单不可得（git 取证失败或未接线）'
      );
    }
  }
  return missing;
}

/**
 * 输入契约降级（harness#182 / Phase 2）：缺输入 → `unknown` + `EvidenceMissing`；齐备 → null
 *
 * 编排层（checker.ts）的唯一降级口。
 */
export function degradeForMissingInputs(check: ConstraintCheck, env: CheckEnv): CheckerOutcome | null {
  const missing = findMissingInputs(check, env);
  return missing.length > 0
    ? { kind: 'unknown', reasonCode: 'EvidenceMissing', message: missing.join('；') }
    : null;
}

/**
 * 单条约束检查实现
 */
export interface ConstraintCheck {
  /** 约束 ID（与 definitions 一致） */
  id: string;
  /** 输入契约（harness#182）：声明即由编排层保证，缺输入不进入 evaluate */
  needs?: CheckInputNeeds;
  /**
   * 本 checker 将执行的项目 YAML 声明命令（如 exec 模板的 params.command）。
   * 声明后由 runner 在 read-only 策略下于 evaluate 前统一拦截为 not_run + ReadOnlyPolicy，
   * 保证零执行；未声明 = 不执行项目声明命令。
   */
  projectCommand?: string;
  /**
   * 检查主体：返回 `CheckerOutcome`（内置标准）；旧式 SDK 实现返回
   * boolean / 'skip' / CheckSkip / CheckDetail 仍由 `normalizeCheckOutcome` 兼容归一。
   * 工具/配置故障抛 `ConstraintCheckFaultError`。
   */
  evaluate(env: CheckEnv): Promise<CheckOutcome> | CheckOutcome;
}

/**
 * 填空式 checker 模板工厂（ADR-0033 两层约束模型）
 *
 * 每个模板 = validateParams + create：参数坏在加载期早报（validateParams），
 * create 只在参数已校验后调用。注册点 = checkers/index.ts 的 TEMPLATES。
 * 类型住在 types.ts（而非 index.ts）是为了模板实现文件只依赖本模块，
 * 不与注册表形成值级循环导入。
 */
export interface TemplatedCheckerFactory {
  /** 参数校验：返回错误清单，空数组 = 通过（加载期跑，参数坏早报） */
  validateParams(params: Record<string, unknown>): string[];
  /** 按约束 id + 已校验参数实例化 checker */
  create(id: string, params: Record<string, unknown>): ConstraintCheck;
}
