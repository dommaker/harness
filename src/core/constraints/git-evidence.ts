/**
 * git 证据适配器（架构评审 #87，适用范围按 ADR-0021 收窄）
 *
 * check 链路的唯一 git 取证点：context-builder（触发推断）与 checker 层（CheckEnv 证据）
 * 共用同一实例 = 共用同一证据来源。此前两处各自抓真 git，一次 CLI check 里
 * `git diff --cached --name-only` 实跑两遍。
 *
 * 链外站点（写操作 / 发布编排 / 审查流 / 降级容忍）不并入本 seam，记名豁免清单见
 * `core/CONTEXT.md` 约定段；同型站点（spec/validator 的 staged 列表）经此取证据。
 *
 * seam 上的两个真 adapter：
 * - 缺省 realGitCommandRunner：真 git 子进程
 * - 注入 runner：委托/计数/命令表（测试与定制场景）
 *
 * memo 落在实例层（命令 → 结果，含失败结果），实例生命周期 = 一次 check run，
 * 因此不存在隐式全局（工单 18 的 run 级收益保留，形状改为显式传递）。
 */

import { execSync } from 'child_process';

/**
 * git 命令执行器：返回 trim 后的 stdout，失败抛错（由 adapter 归类为「无该证据」）
 *
 * command 恒为本模块内的固定字面量，cwd 来自调用方（非 shell 拼接），无注入面。
 */
export type GitCommandRunner = (command: string, cwd: string) => string;

/**
 * git 证据：一次 run 内的 git 事实快照，同类命令至多执行一次
 *
 * 判定语义与原 context-builder / checker 私有实现逐条对齐：
 * - diff 类命令失败 → 空串（无变更证据）
 * - ls-tree 失败 → null（调用方按「所有目录都是新目录」处理）
 */
export interface GitEvidence {
  /** 取证基准目录（git 命令的 cwd） */
  readonly projectPath: string;
  /** staged 全量 diff（`git diff --cached --relative`，文件路径相对 projectPath） */
  stagedDiff(): string;
  /** 变更文件名列表，\n 分隔且相对 projectPath（staged → `git diff --cached --name-only --relative`） */
  changedFileNames(staged: boolean): string;
  /** HEAD 中存在的目录集合；命令失败 → null */
  headDirs(): Set<string> | null;
  /**
   * staged 全量 diff 是否取证成功（harness#182）
   *
   * 命令失败（非 git 仓库 / 超 maxBuffer）时 stagedDiff() 归空串——「无变更」与
   * 「取证失败」在返回值上不可区分，检查器输入契约据此分辨（memo 复用同一份结果，
   * 不重复执行命令）。
   */
  stagedDiffAvailable(): boolean;
  /** 变更文件名列表是否取证成功（语义同 stagedDiffAvailable） */
  changedFileNamesAvailable(staged: boolean): boolean;
  /**
   * 未跟踪文件名列表，\n 分隔（`git ls-files --others --exclude-standard`）
   *
   * 口径：untracked 且非 ignored 的源文件；显式排除 `.harness/` 内部产物
   * （证据、trace、运行态），免得取证命令枚举 harness 自己的落盘输出。
   * 全工作区哈希不在本 seam 内（2026-12-12 架构评估 §4.2/§5.4：摘要会自我失效）。
   */
  untrackedFileNames(): string;
  /** 全量未跟踪清单（含 `.harness/` 内部产物），仅调用方确有需要时消费 */
  untrackedFileNamesIncludingHarness(): string;
  /** 未跟踪清单是否取证成功（语义同 stagedDiffAvailable；含全量变体） */
  untrackedFileNamesAvailable(): boolean;
}

/** 大 diff 不 ENOBUFS 的缓冲上限（1MB） */
const GIT_MAX_BUFFER = 1024 * 1024;

/**
 * 真 git adapter：同步 spawn，失败抛错交由 memo 归类
 *
 * execSync 声明返回 string | Buffer（Buffer 无 trim），故显式归一为 string——
 * 与迁移前 context-builder 的 `String(output)` 取值语义一致。
 */
export const realGitCommandRunner: GitCommandRunner = (command, cwd) =>
  String(
    execSync(command, { cwd, stdio: 'pipe', encoding: 'utf-8', maxBuffer: GIT_MAX_BUFFER })
  ).trim();

// diff 系必须带 --relative：git diff 缺省输出仓根相对路径（且含子目录外改动），
// 而 ls-files / ls-tree 输出 projectPath（cwd）相对路径；projectPath 为仓内子目录时
// 混用会把路径拼错（path.join(projectPath, 'src/a.ts')）。统一锚定到取证基准目录。
const STAGED_DIFF = 'git diff --cached --relative';
const STAGED_DIFF_NAMES = 'git diff --cached --name-only --relative';
const UNSTAGED_DIFF_NAMES = 'git diff --name-only --relative';
const HEAD_TREE = 'git ls-tree -r --name-only HEAD';
// pathspec `:!` = 排除魔法；`.harness/` 内部产物不进默认清单（见接口注释）
const UNTRACKED_NAMES = "git ls-files --others --exclude-standard -- . ':!.harness'";
const UNTRACKED_NAMES_ALL = 'git ls-files --others --exclude-standard';

/**
 * 从 `git ls-tree -r --name-only HEAD` 输出提取 HEAD 中存在的所有目录
 *
 * 工单 18 批量语义：一次命令替代逐文件 ls-tree。
 */
export function parseHeadDirs(treeOutput: string): Set<string> {
  const dirs = new Set<string>();
  for (const file of treeOutput.split('\n')) {
    if (!file) continue;
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join('/'));
    }
  }
  return dirs;
}

/**
 * 构造 git 证据 adapter（GitEvidence 实例的唯一构造点：check 链路与 spec/validator 的 staged 取证都经此）
 *
 * @param projectPath 取证目录
 * @param run 命令执行器，缺省真 git；测试注入计数/替身执行器即可脱离子进程
 */
export function createGitEvidence(
  projectPath: string,
  run: GitCommandRunner = realGitCommandRunner
): GitEvidence {
  type CommandResult = { ok: boolean; stdout: string };
  const memo = new Map<string, CommandResult>();

  const once = (command: string): CommandResult => {
    let result = memo.get(command);
    if (!result) {
      try {
        result = { ok: true, stdout: run(command, projectPath) };
      } catch {
        // 协议语义（非吞错）：git 命令失败 → 结构化 {ok:false}，消费方经
        // stagedDiffAvailable / headDirs===null 各自判定降级方向，此处不抛不藏
        result = { ok: false, stdout: '' };
      }
      memo.set(command, result);
    }
    return result;
  };

  return {
    projectPath,
    stagedDiff: () => once(STAGED_DIFF).stdout,
    changedFileNames: (staged: boolean) =>
      once(staged ? STAGED_DIFF_NAMES : UNSTAGED_DIFF_NAMES).stdout,
    headDirs: () => {
      const result = once(HEAD_TREE);
      return result.ok ? parseHeadDirs(result.stdout) : null;
    },
    stagedDiffAvailable: () => once(STAGED_DIFF).ok,
    changedFileNamesAvailable: (staged: boolean) =>
      once(staged ? STAGED_DIFF_NAMES : UNSTAGED_DIFF_NAMES).ok,
    untrackedFileNames: () => once(UNTRACKED_NAMES).stdout,
    untrackedFileNamesIncludingHarness: () => once(UNTRACKED_NAMES_ALL).stdout,
    untrackedFileNamesAvailable: () => once(UNTRACKED_NAMES).ok,
  };
}

/** 变更文件名列表 → 路径数组（git 无输出时为空集合） */
export function splitFileNames(names: string): string[] {
  return names.split('\n').filter(Boolean);
}
