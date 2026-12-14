import * as fs from 'fs';
import * as path from 'path';
import { evaluateFlywheel } from '../../../knowledge/flywheel-metrics';
import { AUDIT_RULE_LABELS } from '../../../knowledge/audit-rules';
import { calculateHealthScore, scanEntries } from '../../../knowledge/audit-scoring';
import { processIO, type CommandIO, type CommandResult } from '../../command-contract';
import { emitKnowledge, paint, toneForScore, toneForSeverity } from '../knowledge-view';
import { openKnowledgeStore } from './store-access';
import type { KnowledgeDirOption, KnowledgeOptions } from './shared';

interface HealthIssue {
  severity: 'error' | 'warn' | 'info';
  entry: string;
  detail: string;
}

interface HealthData {
  healthScore: number;
  summary: {
    total: number;
    lowRefEntries: number;
    staleEntries: number;
    consumptionData: boolean;
    refCoverage: number;
    avgRefs: number;
  };
  issues: HealthIssue[];
}

function displaySeverity(severity: 'low' | 'medium' | 'high' | 'critical'): HealthIssue['severity'] {
  if (severity === 'critical' || severity === 'high') return 'error';
  if (severity === 'medium') return 'warn';
  return 'info';
}

function densityLine(prefix: string, count: number, suffix: string): string {
  return count === 0 ? `${prefix}✓` : paint(`${prefix}⚠ ${count}${suffix}`, 'warn');
}

function healthLines(data: HealthData): string[] {
  const { healthScore, summary } = data;
  return [
    paint('🏥 飞轮健康检查', 'heading'),
    '',
    paint('  健康分: ', 'emph') + paint(String(healthScore), toneForScore(healthScore)) + paint('/100', 'emph'),
    paint(`  活跃条目: ${summary.total}`, 'emph'),
    '',
    paint('  数据流状态:', 'emph'),
    densityLine('    引用密度: ', summary.lowRefEntries, ' 个零引用 verified'),
    densityLine('    新鲜度: ', summary.staleEntries, ' 个过期条目'),
    `    消费追踪: ${summary.consumptionData ? paint('✓', 'ok') : paint('○ 未启用', 'muted')}`,
    '',
    paint('  飞轮指标:', 'emph'),
    `    引用覆盖: ${summary.refCoverage}%`,
    `    平均引用: ${summary.avgRefs}`,
    '',
    paint('  问题 (前 20):', 'emph'),
    ...(data.issues.length === 0
      ? [paint('  ✓ 无问题', 'ok')]
      : [
          ...data.issues.slice(0, 20).map(issue =>
            `${paint(`    [${issue.severity}]`, toneForSeverity(issue.severity))} ${issue.entry}: ${issue.detail}`),
          ...(data.issues.length > 20 ? [paint(`    ... 还有 ${data.issues.length - 20} 条`, 'muted')] : []),
        ]),
  ];
}

export async function knowledgeHealth(
  options: KnowledgeOptions & KnowledgeDirOption,
  io: CommandIO = processIO,
): Promise<CommandResult> {
  const store = openKnowledgeStore(options);
  const entries = store.list({ excludeArchived: true });
  const auditIssues = scanEntries(entries, {}, entries);
  const issues: HealthIssue[] = auditIssues.map(issue => ({
    severity: displaySeverity(issue.severity),
    entry: issue.entryId,
    detail: `${AUDIT_RULE_LABELS[issue.rule]}: ${issue.detail}`,
  }));
  let lowRefEntries = 0;
  for (const entry of entries) {
    if (entry.referencedBy.length === 0 && entry.maturity === 'verified') {
      lowRefEntries++;
      issues.push({ severity: 'info', entry: entry.id, detail: 'verified 条目零引用（可能孤立）' });
    }
  }

  const statsPath = path.join(store.getBaseDir(), '.consumption-stats.json');
  const consumptionData = fs.existsSync(statsPath);
  if (!consumptionData) issues.push({ severity: 'info', entry: '-', detail: `消费追踪数据不存在（${statsPath}）` });
  const metrics = evaluateFlywheel({ entries });
  const data: HealthData = {
    healthScore: calculateHealthScore(entries, auditIssues),
    summary: {
      total: entries.length,
      lowRefEntries,
      staleEntries: auditIssues.filter(issue => issue.rule === 'stale-entry').length,
      consumptionData,
      refCoverage: Math.round(metrics.refCoverage * 100),
      avgRefs: Math.round(metrics.avgRefs * 10) / 10,
    },
    issues: issues.slice(0, 50),
  };
  return emitKnowledge(io, options, data, () => healthLines(data));
}
