/**
 * file-exists 模板：文件存在性约束（ADR-0033，块 3 子项 2）
 *
 * 形态参照 context-doc-sync：存在性判定 + 证据行（fail 必须可归因，harness#119）。
 * 与 context-doc-sync 的差别：目标由参数显式给出（加载期已校验），
 * 无「约定未采用」三态，故永不 skip。
 *
 * 参数：
 * - path（可选）：相对项目根的单文件路径
 * - glob（可选）：文件集 glob（仓内口径：`**`/`*`/`?`，目录与文件都算命中，
 *   点目录照常匹配以覆盖 .harness 等；braces/取反不支持，加载期报错；
 *   extglob 等其余高级语法不支持，勿用）
 * - mustExist（可选，缺省 true）：true = 必须存在；false = 必须不存在
 * path 与 glob 至少填一个；都填 = 两者都要满足。
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { formatEvidence, type ConstraintCheck, type TemplatedCheckerFactory } from '../types';
import { globToRegExp } from '../../../../utils/glob-match';
import { projectSnapshotFor } from '../../run-env';

export const fileExists: TemplatedCheckerFactory = {
  validateParams(params) {
    const errors: string[] = [];
    if (params.path !== undefined && typeof params.path !== 'string') {
      errors.push('path 必须是字符串');
    }
    if (params.glob !== undefined && typeof params.glob !== 'string') {
      errors.push('glob 必须是字符串');
    }
    if (typeof params.glob === 'string') {
      if (params.glob.startsWith('!') || params.glob.includes('{') || params.glob.includes('}')) {
        errors.push('glob 不支持 braces {} 与取反 !（仓内口径仅 `**`/`*`/`?`）');
      }
    }
    const hasPath = typeof params.path === 'string' && params.path.length > 0;
    const hasGlob = typeof params.glob === 'string' && params.glob.length > 0;
    if (!hasPath && !hasGlob) {
      errors.push('path 或 glob 至少填一个');
    }
    if (params.mustExist !== undefined && typeof params.mustExist !== 'boolean') {
      errors.push('mustExist 必须是布尔值');
    }
    return errors;
  },

  create(id, params): ConstraintCheck {
    const rel = params.path as string | undefined;
    const globPattern = params.glob as string | undefined;
    const mustExist = params.mustExist !== false;
    // glob 在创建时编译一次；匹配在 run 级项目快照的清单上做（同 run 多约束共享一次遍历）
    const globRe = globPattern !== undefined ? globToRegExp(globPattern) : undefined;

    return {
      id,
      evaluate(env) {
        const pathHit = rel !== undefined && existsSync(join(env.projectPath, rel));
        // 目录与文件都算命中（快照清单含目录）；.git/node_modules 由快照排除
        const hits = globRe !== undefined
          ? projectSnapshotFor(env).files().filter(f => globRe.test(f))
          : [];

        if (mustExist) {
          const missing: string[] = [];
          if (rel !== undefined && !pathHit) missing.push(rel);
          if (globPattern !== undefined && hits.length === 0) missing.push(`${globPattern}（无匹配文件）`);
          if (missing.length > 0) {
            return { kind: 'fail', evidence: formatEvidence('必需文件不存在', missing) };
          }
          return { kind: 'pass', evidence: [] };
        }

        // mustExist=false：任何目标存在即违规
        const present: string[] = [
          ...(pathHit && rel !== undefined ? [rel] : []),
          ...hits,
        ];
        if (present.length > 0) {
          return { kind: 'fail', evidence: formatEvidence('禁存文件存在', present) };
        }
        return { kind: 'pass', evidence: [] };
      },
    };
  },
};
