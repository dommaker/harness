import { KnowledgeAudit } from '../../../knowledge/audit';
import { AUDIT_RULE_LABELS, type AuditRuleName } from '../../../knowledge/audit-rules';
import type { AuditReport, DimensionMetrics } from '../../../knowledge/audit-dimensions';
import { KnowledgeIndexGenerator } from '../../../knowledge/index-generator';
import { logError, processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { parseNumericFlag } from '../../../utils/numeric-flag';
import { announce, emitKnowledge, paint, toneForScore, toneForSeverity } from '../knowledge-view';
import { openKnowledgeStore, resolveKnowledgeBaseDir } from './store-access';
import type { KnowledgeDirOption, KnowledgeOptions } from './shared';

export type KnowledgeAuditOptions = KnowledgeOptions & KnowledgeDirOption & {
  fix?: boolean;
  dryRun?: boolean;
  threshold?: string;
};

const DIMENSION_LABELS: Record<keyof AuditReport['dimensions'], string> = {
  structure: 'D1 结构完整性',
  content: 'D2 内容质量',
  dedup: 'D3 去重有效性',
  maturity: 'D4 成熟度健康',
  freshness: 'D5 新鲜度',
  flywheel: 'D6 飞轮验证',
  incremental: 'D7 增量存活',
};

function auditLines(report: AuditReport, showFixHint: boolean): string[] {
  const lines = [
    paint(`  总条目: ${report.totalEntries}`, 'emph'),
    paint(`  健康分: ${report.healthScore.before}/100`, 'emph'),
  ];
  if (report.autoFixed > 0) lines.push(
    paint(`  自动修复: ${report.autoFixed}`, 'ok'),
    paint(`  修复后: ${report.healthScore.after}/100`, 'emph'),
  );
  lines.push('', paint('  维度评分:', 'emph'));
  for (const [key, dim] of Object.entries(report.dimensions) as Array<[keyof AuditReport['dimensions'], DimensionMetrics]>) {
    lines.push(`    ${DIMENSION_LABELS[key]}: ${paint(`${dim.score}/100`, toneForScore(dim.score))} (${dim.issues} 问题)`);
  }
  lines.push('');
  for (const [rule, count] of Object.entries(report.summary) as Array<[AuditRuleName, number]>) {
    if (count !== 0) lines.push(paint(`  ${AUDIT_RULE_LABELS[rule]}: ${count}`, 'error'));
  }
  if (report.issues.length > 0) {
    lines.push('', paint('  问题详情 (前 20 条):', 'emph'), '');
    for (const issue of report.issues.slice(0, 20)) lines.push(
      `${paint(`  [${issue.severity}]`, toneForSeverity(issue.severity))} ${issue.entryId}: ${issue.title}`,
      `${paint(`    ${issue.detail}`, 'muted')} → ${issue.action}`,
    );
    if (report.issues.length > 20) lines.push('', paint(`  ... 还有 ${report.issues.length - 20} 条`, 'muted'));
  }
  if (showFixHint) lines.push('', paint('  使用 --fix 自动修复', 'warn'));
  return lines;
}

export async function knowledgeAudit(
  options: KnowledgeAuditOptions,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const threshold = parseNumericFlag(options.threshold, 'int');
  if (!threshold.ok) {
    logError(io, `错误：--threshold 需要非负整数阈值（字符数），收到 "${threshold.raw}"；短内容判定未执行`);
    return { kind: 'usage-error', reason: `knowledge audit --threshold 非法阈值: "${threshold.raw}"` };
  }

  const audit = new KnowledgeAudit(openKnowledgeStore(options), { shortContentThreshold: threshold.value });
  const isDryRun = options.dryRun && !options.fix;
  if (!isDryRun) announce(io, options.json, '🔍 知识库质量审计...\n');
  const report = audit.run({ autoFix: options.fix && !isDryRun });
  const result = emitKnowledge(io, options, report, () => auditLines(report, !options.fix && report.issues.length > 0));
  if (!options.json) {
    new KnowledgeIndexGenerator(resolveKnowledgeBaseDir(options)).regenerate();
    announce(io, options.json, '  📇 索引已重建', 'muted');
  }
  return result;
}
