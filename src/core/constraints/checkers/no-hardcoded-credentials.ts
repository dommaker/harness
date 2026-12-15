/**
 * no_hardcoded_credentials：硬编码凭证扫描（ADR-0001：shell 扫描逻辑接入真 checker；
 * harness#184：收窄正则版 + fail 证据行）
 *
 * 取 staged diff 新增行与变更文件（含 untracked）内容的并集扫描，
 * 命中私钥指纹/口令赋值/URL 内嵌凭证即 fail，证据行带 文件:行号（harness#119）。
 * staged diff 与变更清单均不可得时返回 unknown + EvidenceMissing（不假 pass）。
 * 按正常输入处理的情形：显式空 diff、非空 changedFiles、或清单证据可用的空 changedFiles；
 * diff 与清单可用性均未接线时的空 changedFiles 仍返回 unknown。
 *
 * 分工：本 checker 是 commit 时增量快速反馈；全历史专业扫描走 gitleaks
 * （`security secrets`，ADR-0031）。文档类文件（.md 等）不参与增量扫描——
 * 文档里的密钥样例是误报大户，真实泄露由全历史扫描兜底。
 *
 * 模板文件（.example/.sample/.template/.dist）与占位符值（your_xxx、process.env
 * 引用、变量插值等）豁免；占位符判定作用于「值」而非整行，行内出现 test/example
 * 等词不再豁免真实值。
 *
 * 无引号右值若是代码表达式（含括号/花括号/分号或 `=>`）一并豁免——那是调用与取值，
 * 不是口令字面量；带引号的值不受此豁免影响（CODE_EXPRESSION 记明残余漏报与取舍）。
 */

import { formatEvidence, type CheckerOutcome, type ConstraintCheck } from './types';
import type { ParsedDiffLine } from '../../../utils/diff-parse';
import { projectSnapshotFor } from '../run-env';

/** 私钥/令牌指纹模式（命中即违规，无例外） */
const FINGERPRINT_PATTERNS: RegExp[] = [
  // PEM 私钥头
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/,
  // AWS Access Key ID
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  // GitHub token
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  // Slack token
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  // Google API key
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  // JWT（三段 base64url，header 恒以 eyJ 开头）
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/,
];

/**
 * 通用赋值模式：口令类变量 = 字面量，键名两侧允许引号（JSON），值允许无引号
 * （.env 裸值 / 无引号 YAML）。捕获组 1 = 引号值，2 = 裸值。
 * 不要求前词边界，覆盖 dbPassword 等 camelCase；
 * secret 一族另带 secret[_-]?key / secret[_-]access[_-]key（_ 是单词字符，
 * secret\b 抓不到 SECRET_KEY、secret-key、AWS_SECRET_ACCESS_KEY，P0.4）。
 */
const ASSIGNMENT_PATTERN =
  /["']?(?:password|passwd|secret\b|secret(?:[_-]access)?[_-]?key|api[_-]?key|access[_-]?token|auth[_-]?token|token|credential|private[_-]?key|signing[_-]?key)\b["']?\s*[:=]\s*(?:['"]([^'"\n]{8,})['"]|([^\s'"]{8,}))/i;

/** URL 内嵌凭证（userinfo 带口令的 URL） */
const URL_CREDENTIAL_PATTERN = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^/\s:@'"]+:[^/\s@'"]+@/i;

/**
 * 占位符值（判定作用于值本身，不再整行豁免）：
 * 环境变量引用 / your_xxx / <placeholder> / ${...} / xxx / 明显假值 /
 * TS 类型注解（token: string|undefined 的值是类型名而非字面量）
 */
const PLACEHOLDER_VALUE =
  /^(?:process\.env\b|your[_-]|<|\$\{|xxx+$|placeholder|changeme|dummy|fake|redacted|string\b|number\b|boolean\b|unknown\b|any\b)/i;

/**
 * 代码表达式特征（只作用于**无引号**右值）：带 `(`/`)`/`{`/`}`/`;` 或 `=>` 的裸值是代码，
 * 不是字面量口令。无引号分支会把 `useCallback` 调用的整段左括号到首个空格吃成「值」，
 * 于是 React/Vue 的 hook 赋值、成员链取值、函数调用一律误判「口令类赋值」
 * （2026-09-24 交付链采纳 1.14.0 时于业务仓现场命中，回归测试钉在旁测文件）。
 * 带引号的值不走此豁免——引号内就是字面量，括号属于口令本身。
 *
 * 残余已知漏报：右值是纯标识符引用（对象字面量里指向另一个变量）时不豁免，
 * 它与 .env/YAML 的无引号真值同形、单行内无法区分。增量面刻意宁可放过代码形状，
 * 也不给无引号真值开洞；这类泄露由全历史 gitleaks 兜底（见文件头分工）。
 */
const CODE_EXPRESSION = /[(){};]|=>/;

/** URL 匹配串内的占位符（变量插值、尖括号、your_xxx） */
const URL_PLACEHOLDER = /\$\{|<|your[_-]|xxx+/i;

/** 允许占位符的模板文件后缀 */
const TEMPLATE_SUFFIXES = ['.example', '.sample', '.template', '.dist'];

/** 文档文件后缀：增量扫描豁免（样例误报大户；真实泄露由 gitleaks 全历史扫描兜底） */
const DOC_SUFFIXES = ['.md', '.mdx', '.rst', '.adoc'];

function scannableFile(file: string): boolean {
  return ![...TEMPLATE_SUFFIXES, ...DOC_SUFFIXES].some(s => file.endsWith(s));
}

/** 命中规则名（进证据行；密钥原文一律不外显） */
type HitRule = '私钥/令牌指纹' | '口令类赋值' | 'URL 内嵌凭证';

interface Hit {
  file: string;
  line: number;
  rule: HitRule;
}

/** 判定单行是否命中，返回规则名 */
function classifyLine(line: string): HitRule | null {
  for (const pattern of FINGERPRINT_PATTERNS) {
    if (pattern.test(line)) return '私钥/令牌指纹';
  }
  const assign = line.match(ASSIGNMENT_PATTERN);
  if (assign) {
    const quoted = assign[1];
    const value = quoted ?? assign[2];
    const codeRhs = quoted === undefined && CODE_EXPRESSION.test(value);
    if (!codeRhs && !PLACEHOLDER_VALUE.test(value)) return '口令类赋值';
  }
  const url = line.match(URL_CREDENTIAL_PATTERN);
  if (url && !URL_PLACEHOLDER.test(url[0])) return 'URL 内嵌凭证';
  return null;
}

/** 扫描文本（file 仅用于证据行），返回全部命中 */
function scanText(text: string, file: string): Hit[] {
  const hits: Hit[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const rule = classifyLine(lines[i]);
    if (rule) hits.push({ file, line: i + 1, rule });
  }
  return hits;
}

interface AddedLine {
  file: string;
  lineNo: number;
  text: string;
}

/** 从 unified diff 中取新增行：文件归属与行号推算见 utils/diff-parse 正本 */
function collectAddedLines(lines: ParsedDiffLine[]): AddedLine[] {
  return lines
    .filter(l => l.kind === 'added' && l.file !== '' && l.newLineNo !== 0)
    .map(l => ({ file: l.file, lineNo: l.newLineNo, text: l.text }));
}

function failDetail(hits: Hit[]): CheckerOutcome {
  const items = [...new Set(hits.map(h => `${h.file}:${h.line} — ${h.rule}`))];
  return {
    kind: 'fail',
    evidence: formatEvidence(
      '发现疑似硬编码凭证（原文不外显；确认后吊销轮换，改走环境变量/加密配置）',
      items
    ),
  };
}

export const noHardcodedCredentials = {
  id: 'no_hardcoded_credentials',
  evaluate: async (env) => {
    const snapshot = projectSnapshotFor(env);
    const hits: Hit[] = [];
    let diffAvailable = false;

    // 1) staged diff 新增行（按文件过滤：模板/文档豁免在 diff 路径同样生效）
    try {
      if (env.evidenceAvailable('stagedDiff')) {
        const diff = await env.stagedDiff();
        diffAvailable = true;
        // diff 解析经 run 级快照：同 run 内多条解析类约束共享同一解析
        const added = collectAddedLines(snapshot.parseDiff(diff)).filter(a => scannableFile(a.file));
        for (const a of added) {
          const rule = classifyLine(a.text);
          if (rule) hits.push({ file: a.file, line: a.lineNo, rule });
        }
      }
    } catch {
      // diff 不可用 → 继续扫描变更文件内容，末尾按两路证据可用性统一判定
    }

    // 2) 变更文件内容（含 untracked）：与 diff 新增行取并集，不因 diff 有新增行而跳过
    const changedFiles = env.context.changedFiles;
    const files = (changedFiles ?? []).filter(scannableFile);
    for (const file of files) {
      // 经 run 级快照读内容：同 run 内多条约束共享同一文件读取；读不出 = 跳过（口径同旧 try/catch）
      const content = snapshot.content(file);
      if (content === undefined) continue; // 文件不可读（已删除/二进制）→ 跳过
      hits.push(...scanText(content, file));
    }
    if (hits.length > 0) return failDetail(hits);

    // 3) 两路证据均不可得（非 git / 未接线 / 取证抛错）→ 显式未评估，不假 pass
    const filesAvailable =
      changedFiles !== undefined &&
      (changedFiles.length > 0 || diffAvailable || env.evidenceAvailable('stagedDiffNames'));
    if (!diffAvailable && !filesAvailable) {
      return {
        kind: 'unknown',
        reasonCode: 'EvidenceMissing',
        message: 'staged diff 与变更文件清单均不可得（git 取证失败或未接线），本次未评估',
      };
    }

    return { kind: 'pass', evidence: [] };
  },
} satisfies ConstraintCheck;
