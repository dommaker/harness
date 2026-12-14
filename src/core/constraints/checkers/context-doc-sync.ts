/**
 * context_doc_sync：关键目录必须有 CONTEXT.md（工单 21）
 *
 * ADR-0001 存在性探测 + context_files 三态统一口径（工单 84 / Phase 2）：
 * 未配置 / enabled:false → not_applicable + ConventionAbsent（不计 pass/fail）；
 * enabled 但无目标（required_dirs 缺失或空）→ 抛 ConfigInvalid 配置故障，
 * 与 docs_freshness 同构；判定只走 resolveContextFiles 访问器，不做 governance 手写钻取。
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { resolveContextFiles } from '../governance-accessors';
import { ConstraintCheckFaultError, formatEvidence, type ConstraintCheck } from './types';

export const contextDocSync = {
  id: 'context_doc_sync',
  async evaluate(env) {
    const projectPath = env.projectPath;
    const resolution = resolveContextFiles(env);
    if (resolution.state === 'enabled-empty') {
      throw new ConstraintCheckFaultError(
        'ConfigInvalid',
        'context_files 约定已启用但 required_dirs 为空（配置故障）'
      );
    }
    if (resolution.state === 'unconfigured') {
      return {
        kind: 'not_applicable',
        message: '项目未配置 governance.context_files 约定',
        reasonCode: 'ConventionAbsent',
      };
    }

    // 证据随判定一并返回（ADR-0016 补迁）：此前只回裸 false，
    // 多个 required_dirs 里到底哪个没落 CONTEXT.md，CLI 与 trace 两头都看不出来
    const missing = resolution.dirs
      .map(dir => join(dir, 'CONTEXT.md'))
      .filter(rel => !existsSync(join(projectPath, rel)));
    if (missing.length > 0) {
      return { kind: 'fail', evidence: formatEvidence('关键目录缺 CONTEXT.md', missing) };
    }

    return { kind: 'pass', evidence: [] };
  },
} satisfies ConstraintCheck;
