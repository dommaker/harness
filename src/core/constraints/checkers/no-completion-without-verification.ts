/**
 * no_completion_without_verification（harness#183 证据源重构；2026-12-14 P0 修复）
 *
 * 旧证据源是语义循环：「验证证据」取自 traces.log 尾部 pass 记录，而 traces.log
 * 的唯一生产写入方是约束检查自身——「你验证过了吗」的回答是「你之前被检查过吗」。
 * harness#183 把证据源换到独立链路：`.harness/evidence/` 目录
 * （PassesGate.runTests 真实跑项目声明的验证命令后落盘；消费方外部验证事件
 * 也写这里），判定与约束检查自身的 trace 彻底脱钩。
 *
 * 2026-12-14 P0 修复（架构评估文档 2026-12-12 确认的确定性缺陷）：
 * #183 之后仍只核证据文件的存在性与 mtime，不读内容——
 * 而旧 PassesGate 无论测试成败都把输出写成同形 `test-*.log`，失败日志被当成
 * 「已验证通过」。本 checker 自此只接受符合 core/verification 契约且
 * status='passed' 的结构化记录（`.harness/evidence/` 顶层 `*.json`）：
 *
 * - 旧 `.log` 输出文件不再充当 required 成功证明（保留人审排查用途，checker
 *   仅凭它们不放行——reader 只读校验，过不了结构校验的 JSON 同理）。
 *   兼容策略版本化：schemaVersion=1 起只接受结构化 JSON；旧 `.log` 的退出
 *   条件是真实调用指标确认零消费后删除兼容读取路径，当前无旧格式写入方
 *   仍在生产（PassesGate 已切 runAndRecord），外部历史证据需重跑生成新记录。
 * - 失败/未运行/不可用状态由 reader 区分（verification/reader.ts），不得被
 *   描述为通过；全部记录都不是 passed → fail，且 fail 文案如实区分
 *   「从未验证」与「验证未通过」
 *
 * 新鲜度口径：最新 passed 记录文件的 mtime 严格晚于全部可读变更文件的 mtime
 * （验证跑在最新变更之后）。不用固定时间窗——与本次变更的因果关系才是口径。
 * 同刻等值（harness#195）：文件系统时间戳粒度有限，等值在物理上无法区分先后，
 * 属不可判定态——判 pass 是假绿灯（同毫秒「先证据后变更」会被放行），判 fail 又
 * 误杀正常时序（改完立刻验证落进同一毫秒），故等值走显式降级 skip，不放行也不违规。
 * 已知边界（保守方向，不修复）：git checkout 等刷新工作区 mtime 会误杀真证据
 * （误判过期 → fail，要求重跑验证）。
 *
 * 与 exec 口子（harness#181）的关系：本判定不依赖 exec 模板；业务仓若要自定义
 * 验证方式，用 exec checker 另行登记业务约束即可，与本铁律互不阻塞。
 *
 * 判定（CheckerOutcome 判别联合，harness#182 / Phase 2 语义）：
 * - 无 passed 结构化记录（目录缺失/为空/只有失败诊断或旧 .log）→ fail
 * - 最新 passed 记录旧于最新变更 → fail（证据过期，点名晚于证据的变更文件）
 * - 记录与变更文件同刻等值 → unknown + MtimeTie（harness#195：等值不可判定，
 *   不放行也不违规；严格晚于证据的变更并存时 fail 优先，证据确定过期不降级）
 * - 新鲜 → pass
 * - changedFiles 为 undefined（调用方未接线变更清单，如生产侧直调）→ unknown +
 *   ChangedFilesNotWired：新鲜度无所依不能放行（空数组 = 真无变更，不在此列，有证据即过）
 * - 证据位不可读（不是目录/全部 stat 失败）或全部变更文件 mtime 不可读
 *   → unknown + EvidenceMissing：证据源不可用 ≠ 对象合规，也不静默 skip
 *
 * flag 退役：此前经 ConstraintContext.hasVerificationEvidence 三态 flag 接线，
 * 只有 CLI 路径填充（生产调用点恒 skip）。判定收进 checker 体内后，凡走到
 * 编排层的调用方都按同一口径评估，flag 从 ConstraintContext 整体移除。
 */

import * as fs from 'fs';
import * as path from 'path';
import { EVIDENCE_DIR_REL } from '../../../types/passes-gate';
import { errorMessage } from '../../../utils/error';
import { SUCCESS_RECORD_EXT } from '../../verification/evidence';
import { readVerificationEvidence } from '../../verification/reader';
import type { ConstraintCheck } from './types';
import { formatEvidence } from './types';

/**
 * 证据目录探测结果（三态扩展为带失败画像）：
 * - passed：结构化 passed 记录的最新 mtime
 * - missing：无任何可接受的 passed 记录（区分「从未验证」与「验证未通过」）
 * - unreadable：目录不可读
 */
type EvidenceProbe =
  | { mtime: number }
  | { missing: true; nonPassing: string[] }
  | { unreadable: string };

/**
 * 探测证据目录：只计通过 reader 校验且 status='passed' 的结构化记录（顶层
 * *.json）；失败诊断（failed/ 子目录）与旧 .log 输出一律不算成功证据。
 * 返回非 passed 记录的状态画像，供 fail 文案区分「从未验证 / 验证未通过」。
 */
function probeEvidence(evidenceDir: string): EvidenceProbe {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(evidenceDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { missing: true, nonPassing: [] };
    return { unreadable: errorMessage(err) };
  }
  const files = entries.filter(e => e.isFile() && e.name.endsWith(SUCCESS_RECORD_EXT));
  if (files.length === 0) return { missing: true, nonPassing: [] };

  let newest = -Infinity;
  const nonPassing: string[] = [];
  for (const entry of files) {
    const read = readVerificationEvidence(path.join(evidenceDir, entry.name));
    if (read.ok) {
      if (read.mtimeMs > newest) newest = read.mtimeMs;
    } else {
      // 结构不合法或状态非 passed：如实记入画像（旧 .log / 手写 JSON 不算证据）
      nonPassing.push(`${entry.name}（${read.reason}）`);
    }
  }
  if (newest === -Infinity) return { missing: true, nonPassing };
  return { mtime: newest };
}

export const noCompletionWithoutVerification = {
  id: 'no_completion_without_verification',
  evaluate(env) {
    const evidence = probeEvidence(path.join(env.projectPath, EVIDENCE_DIR_REL));

    if ('unreadable' in evidence) {
      return {
        kind: 'unknown',
        message: `验证证据位 ${EVIDENCE_DIR_REL} 不可读（${evidence.unreadable}），本次未评估`,
        reasonCode: 'EvidenceMissing',
      };
    }
    if ('missing' in evidence) {
      const repair = evidence.nonPassing.length > 0
        ? `验证未通过：最近验证结果是失败/不可用，需修复后重新运行项目声明的验证命令`
        : '先真实运行项目声明的验证命令（harness passes-gate 或等价测试运行），证据落盘后重新提交';
      return {
        kind: 'fail',
        evidence: formatEvidence('未通过验证：.harness/evidence 无 status=passed 的结构化验证记录（旧 .log 输出与失败诊断不构成成功证据）', [
          repair,
          ...evidence.nonPassing,
        ]),
      };
    }

    // 变更清单未接线（undefined）≠ 真无变更（[]）：前者无法判定新鲜度，显式降级
    const changed = env.context.changedFiles;
    if (changed === undefined) {
      return {
        kind: 'unknown',
        message: '变更清单未接线（context.changedFiles 缺失），无法判定证据新鲜度，本次未评估',
        reasonCode: 'ChangedFilesNotWired',
      };
    }

    // 新鲜度：变更文件 mtime 逐只取，不可读的跳过（删除文件是常态）；
    // 全部不可读才无法判定 → 显式降级
    let readable = 0;
    const laterThanEvidence: string[] = [];
    const sameAsEvidence: string[] = [];
    for (const file of changed) {
      try {
        const mtime = fs.statSync(path.join(env.projectPath, file)).mtimeMs;
        readable++;
        if (mtime > evidence.mtime) laterThanEvidence.push(file);
        else if (mtime === evidence.mtime) sameAsEvidence.push(file);
      } catch {
        // 变更文件不可读（如已删除）：不参与新鲜度判定
      }
    }
    if (changed.length > 0 && readable === 0) {
      return {
        kind: 'unknown',
        message: '无法判定证据新鲜度（变更文件 mtime 均不可读），本次未评估',
        reasonCode: 'EvidenceMissing',
      };
    }

    if (laterThanEvidence.length > 0) {
      return {
        kind: 'fail',
        evidence: formatEvidence(
          '验证证据过期：最新证据早于本次变更，需重新运行项目声明的验证命令',
          laterThanEvidence.map(f => `晚于证据的变更: ${f}`)
        ),
      };
    }
    // 同刻等值 = 时钟精度内先后不可判（harness#195）：不放行也不违规，显式降级。
    // 置于 fail 之后：严格晚于证据的变更并存时证据确定过期，不因同刻降级
    if (sameAsEvidence.length > 0) {
      return {
        kind: 'unknown',
        message: `证据与变更文件同刻（mtime 等值，时钟精度内无法区分先后）：${sameAsEvidence.join(', ')}，无法判定证据新鲜度，本次未评估`,
        reasonCode: 'MtimeTie',
      };
    }
    return { kind: 'pass', evidence: [] };
  },
} satisfies ConstraintCheck;
