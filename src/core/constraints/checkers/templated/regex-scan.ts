/**
 * regex-scan 模板：正则扫描约束（ADR-0033，块 3 子项 2）
 *
 * 形态参照 no-hardcoded-credentials：scope='diff'（缺省）扫 staged diff 新增行，
 * diff 为空/不可用时退化为变更文件内容扫描；scope='content' 直接扫变更文件内容。
 * 命中即违规，证据行点名文件与命中行（harness#119：fail 必须可归因）。
 *
 * 参数：
 * - pattern（必填）：正则字符串
 * - glob（可选）：限定文件集（相对路径，支持 `**`/`*`/`?`）
 * - scope（可选）：'diff' | 'content'，缺省 'diff'
 */

import { formatEvidence, type CheckerOutcome, type CheckEnv, type ConstraintCheck, type TemplatedCheckerFactory } from '../types';
import { globToRegExp } from '../../../../utils/glob-match';
import type { ParsedDiffLine } from '../../../../utils/diff-parse';
import { clip } from '../../../../utils/clip';
import { errorMessage } from '../../../../utils/error';
import { projectSnapshotFor } from '../../run-env';

interface AddedLine {
  file: string;
  line: string;
}

/** 从 unified diff 中取新增行（文件归属见 utils/diff-parse 正本，glob 过滤文件集） */
function collectAddedLines(lines: ParsedDiffLine[], inScope: (file: string) => boolean): AddedLine[] {
  return lines
    .filter(l => l.kind === 'added' && l.file !== '' && inScope(l.file))
    .map(l => ({ file: l.file, line: l.text }));
}

function hitEvidence(pattern: RegExp, hits: string[]): CheckerOutcome {
  return {
    kind: 'fail',
    evidence: formatEvidence(`命中禁用模式 /${pattern.source}/`, hits),
  };
}

export const regexScan: TemplatedCheckerFactory = {
  validateParams(params) {
    const errors: string[] = [];
    const pattern = params.pattern;
    if (typeof pattern !== 'string' || pattern.length === 0) {
      errors.push('pattern 必填（正则字符串）');
    } else {
      try {
        new RegExp(pattern);
      } catch (err) {
        errors.push(`pattern 不是合法正则：${errorMessage(err)}`);
      }
    }
    if (params.glob !== undefined && typeof params.glob !== 'string') {
      errors.push('glob 必须是字符串');
    }
    if (params.scope !== undefined && params.scope !== 'diff' && params.scope !== 'content') {
      errors.push("scope 必须是 'diff' 或 'content'");
    }
    return errors;
  },

  create(id, params): ConstraintCheck {
    const pattern = new RegExp(params.pattern as string);
    // glob 在创建时编译一次，不在扫描期间逐文件重复编译
    const globRe = typeof params.glob === 'string' ? globToRegExp(params.glob) : undefined;
    const scope = (params.scope as 'diff' | 'content' | undefined) ?? 'diff';
    const inScope = (file: string) => !globRe || globRe.test(file);

    const scanChangedFiles = (env: CheckEnv): string[] => {
      const hits: string[] = [];
      for (const file of (env.context.changedFiles ?? []).filter(inScope)) {
        // 经 run 级快照读内容：同 run 内多条约束共享同一文件读取
        const content = projectSnapshotFor(env).content(file);
        if (content === undefined) continue; // 文件不可读（已删除/二进制）→ 跳过
        for (const line of content.split('\n')) {
          if (pattern.test(line)) hits.push(`${file}: ${clip(line)}`);
        }
      }
      return hits;
    };

    return {
      id,
      async evaluate(env) {
        if (scope === 'content') {
          const hits = scanChangedFiles(env);
          return hits.length > 0 ? hitEvidence(pattern, hits) : { kind: 'pass', evidence: [] };
        }

        // scope='diff'：staged diff 新增行；diff 为空/不可用 → 退化变更文件内容扫描
        let scanned = false;
        try {
          const diff = await env.stagedDiff();
          const added = collectAddedLines(projectSnapshotFor(env).parseDiff(diff), inScope);
          if (added.length > 0) {
            scanned = true;
            const hits = added.filter(a => pattern.test(a.line)).map(a => `${a.file}: ${clip(a.line)}`);
            if (hits.length > 0) return hitEvidence(pattern, hits);
          }
        } catch {
          // diff 不可用 → 退化为文件内容扫描
        }
        if (!scanned) {
          const hits = scanChangedFiles(env);
          if (hits.length > 0) return hitEvidence(pattern, hits);
        }
        return { kind: 'pass', evidence: [] };
      },
    };
  },
};
