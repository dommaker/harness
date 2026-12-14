/**
 * docs_freshness：CAPABILITIES.md 文件表 + 能力清单格式 + CLAUDE.md + CHANGELOG（工单 21）
 *
 * 0. 存在性探测（ADR-0001）：项目无任何 freshness 配置/目标时 skip，不计 pass/fail
 * 1. 文件表格式：CAPABILITIES.md 中列出的文件必须仍存在（防过期引用）
 * 2. 能力清单格式：FreshnessRunner 配置驱动检查
 * 3. 无配置时注入内置默认配置（等价旧硬编码行为）
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { getGovernanceConfig, resolveContextFiles } from '../governance-accessors';
import { errorMessage } from '../../../utils/error';
import { FreshnessRunner, type FreshnessCheckResult } from '../doc-freshness/runner';
import { collectPopulationFiles } from '../capabilities-reconcile';
import { CAPABILITIES_FILE_REL } from '../run-env';
import type { DocFreshnessCheck } from '../../../types/project-config';
import type { ConstraintCheck, CheckEnv } from './types';
import { ConstraintCheckFaultError, formatEvidence } from './types';

/**
 * 内置默认文档新鲜度检查配置
 *
 * 等价旧硬编码行为；仅当项目未提供 governance.doc_freshness 配置时使用。
 */
function getBuiltInDocFreshnessConfig(): DocFreshnessCheck[] {
  return [
    // CONTEXT.md 存在性 — key directories must have CONTEXT.md
    { type: 'context_docs' },
    // CHANGELOG 版本 vs package.json 版本 — prevents version drift
    { type: 'changelog_version' },
  ];
}

/**
 * CAPABILITIES.md 文件表新鲜度：登记的条目（文件与目录）必须仍存在（ADR-0009 口径从严）。
 * 判定逻辑与取数都在 run 级：文档原文、源码根、代码实况清单、对照判定一次算好，
 * 与 capability_sync 共用同一份（ADR-0023 决策 4；此前两边各读一遍、各解析一遍）。
 * 无表格（能力清单格式）时自然零幽灵。
 *
 * 不吞异常（harness#182）：取数/解析失败由调用方统一走 fail-open 发声路径，
 * 静默返回 [] 会把「检查器失效」读成「零幽灵 = 合规」。
 */
function findDeadCapabilityEntries(env: CheckEnv): string[] {
  // 先探存在性再取数：只有 CHANGELOG 而无 CAPABILITIES.md 的项目不该为此扫一遍源码树
  if (!existsSync(join(env.projectPath, CAPABILITIES_FILE_REL))) return [];
  const population = collectPopulationFiles(env.projectPath, env.sourceRoots(), (root) =>
    env.srcScan(root)
  );
  const caps = env.capabilities(population);
  return caps ? caps.verdict.deadEntries : [];
}

/**
 * ADR-0001 存在性探测：项目是否存在任何 freshness 配置/检查目标。
 *
 * 判定信号（任一命中即视为采用了文档新鲜度约定）：
 * - 配置了 governance.doc_freshness.checks
 * - 配置了 governance.context_files 且 enabled（含 enabled-empty：约定已立是
 *   采用信号，目标为空在评估段按配置故障 ConfigInvalid 上报，不在此吞成未采用）
 * - 项目根存在 CAPABILITIES.md
 * - 项目根存在 CHANGELOG.md / CHANGELOG
 *
 * 全部缺失 → 项目未采用该约定，调用方应 skip 而非评估内置默认配置。
 */
function hasFreshnessTargets(env: CheckEnv): boolean {
  const projectPath = env.projectPath;
  if (existsSync(join(projectPath, CAPABILITIES_FILE_REL))) return true;
  if (existsSync(join(projectPath, 'CHANGELOG.md')) || existsSync(join(projectPath, 'CHANGELOG'))) {
    return true;
  }

  const governance = getGovernanceConfig(env);
  if (governance?.doc_freshness?.checks && governance.doc_freshness.checks.length > 0) {
    return true;
  }

  const contextFiles = resolveContextFiles(env);
  return contextFiles.state === 'enabled' || contextFiles.state === 'enabled-empty';
}

export const docsFreshness = {
  id: 'docs_freshness',
  async evaluate(env) {
    const projectPath = env.projectPath;

    // ADR-0001 存在性探测：项目无任何 freshness 配置/目标 → skip（不计 pass/fail，原因进结果面）
    if (!hasFreshnessTargets(env)) {
      return {
        kind: 'not_applicable',
        message: '项目未采用文档新鲜度约定（无 CAPABILITIES.md / CHANGELOG / freshness 配置）',
        reasonCode: 'ConventionAbsent',
      };
    }

    // Step 1（文件表幽灵）与 Step 2（FreshnessRunner）各自 fail-open 发声（harness#182，
    // 对齐 capability_sync 姿势）：任一步异常 → console.warn + 降级提示累积进 evidence，
    // 不吞错、也不让一步的异常吞掉另一步的 fail 面
    const degraded: string[] = [];
    const reasonOf = errorMessage;

    // Step 1: 文件表格式 — 登记的条目（文件+目录）是否仍存在（ADR-0009）
    try {
      const deadEntries = findDeadCapabilityEntries(env);
      if (deadEntries.length > 0) {
        // 证据通道点名条目（harness#119）：此前是 console.error 侧信道（2026-08-08
        // CI 4 连红时的临时办法），CLI 结构化输出与 trace 两头都拿不到，
        // error 级拦截时用户只看到一句通用提示，basename 碰撞下无从定位
        return {
          kind: 'fail',
          evidence: formatEvidence('CAPABILITIES.md 登记的条目不存在', deadEntries),
        };
      }
    } catch (err) {
      console.warn('[docs_freshness] 文件表新鲜度检查异常：', err);
      degraded.push(`文件表幽灵检查异常，本次未核对: ${reasonOf(err)}（不代表登记条目均在场）`);
    }

    // context_files 三态统一口径（工单 84 / Phase 2）：约定已立但无目标（enabled 但
    // required_dirs 缺失/空）→ 抛带码配置故障（ConfigInvalid）——约定已启用
    // 是使用者意图的显式表达，目标为空是配置坏，不是「约定未采用」；runner 归一为
    // execution='failed'（executionSuccessful=false），进集成健康修复面，
    // 永不进 ConventionAbsent 的 not_applicable 桶。置于 Step 1 之后、Step 2 fail-open
    // try/catch 之外：既保留幽灵优先，又不被降级提示吞掉。
    const contextFiles = resolveContextFiles(env);
    if (contextFiles.state === 'enabled-empty') {
      throw new ConstraintCheckFaultError(
        'ConfigInvalid',
        'context_files 约定已启用但 required_dirs 为空（配置故障）'
      );
    }
    const requiredDirs = contextFiles.state === 'enabled' ? contextFiles.dirs : undefined;

    // Step 2: 能力清单格式 + CLAUDE.md + CHANGELOG — 通过 FreshnessRunner
    try {
      const freshnessConfig = getGovernanceConfig(env)?.doc_freshness;
      const runner = new FreshnessRunner();
      let results: FreshnessCheckResult[];

      if (freshnessConfig?.checks && freshnessConfig.checks.length > 0) {
        results = runner.runAll(freshnessConfig, projectPath, { requiredDirs, sourceRoots: () => env.sourceRoots() });
      } else {
        results = runner.runAll({ checks: getBuiltInDocFreshnessConfig() }, projectPath, {
          requiredDirs,
          sourceRoots: () => env.sourceRoots(),
        });
      }

      const failed = results.filter(r => !r.pass);
      if (failed.length > 0) {
        return {
          kind: 'fail',
          evidence: formatEvidence(
            '文档新鲜度检查未通过',
            failed.map(r => `${r.label}: ${r.message ?? '未通过'}`)
          ),
        };
      }
    } catch (err) {
      console.warn('[docs_freshness] FreshnessRunner 检查异常，默认放行：', err);
      degraded.push(`FreshnessRunner 检查异常，按 fail-open 放行: ${reasonOf(err)}（本次结果不代表文档新鲜度已验证）`);
    }

    return { kind: 'pass', evidence: degraded };
  },
} satisfies ConstraintCheck;
