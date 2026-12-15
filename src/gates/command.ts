/**
 * 命令门禁 - Command Gate
 * SEC-006: 命令黑名单
 *
 * 检查命令是否安全，防止执行危险操作
 */

import { gateResult } from './types';
import type { GateResult, CommandGateConfig, CommandBlacklistRule } from './types';
import { DEFAULT_COMMAND_BLACKLIST } from './blacklist-rules';

/**
 * 检查与风险等级共用的裁决（模块内类型，不入公共面）
 */
interface CommandVerdict {
  allowed: boolean;
  blocked: CommandBlacklistRule[];
  warnings: CommandBlacklistRule[];
  audits: CommandBlacklistRule[];
  riskLevel: 'high' | 'medium' | 'low';
}

/**
 * 命令门禁
 */
export class CommandGate {
  readonly id = 'command';
  private ignoreCategories: string[];

  constructor(config: Partial<CommandGateConfig> = {}) {
    this.ignoreCategories = config.ignoreCategories ?? [];
  }

  /**
   * 检查命令
   */
  async check(command: string): Promise<GateResult> {
    const startTime = Date.now();

    const verdict = this.judge(command);

    const message = verdict.allowed
      ? [
          '命令检查通过',
          ...(verdict.warnings.length > 0 ? [`，${verdict.warnings.length} 个警告`] : []),
          ...(verdict.audits.length > 0 ? [`，${verdict.audits.length} 个审计记录`] : []),
        ].join('')
      : [
          '命令被禁止执行：',
          ...verdict.blocked.map(rule => `  - [${rule.id}] ${rule.message} (${rule.category})`),
        ].join('\n');

    return gateResult(
      'command',
      verdict.allowed,
      message,
      startTime,
      {
        blocked: verdict.blocked,
        warnings: verdict.warnings,
        audits: verdict.audits,
        command,
      }
    );
  }

  /**
   * 唯一匹配谓词（#135）：类别忽略与规则模式测试只在此处发生。
   * 检查与风险等级一律经 judge() 取它的投影，不再各写一遍匹配循环。
   *
   * pretool-use-hook 需要命中明细（rule id/level）写审计 trace。
   * 谓词语义不变，调用方不得改返回数组。
   */
  match(command: string): CommandBlacklistRule[] {
    const hits: CommandBlacklistRule[] = [];

    for (const rule of DEFAULT_COMMAND_BLACKLIST) {
      if (this.ignoreCategories.includes(rule.category)) {
        continue;
      }

      if (rule.pattern.test(command)) {
        hits.push(rule);
      }
    }

    return hits;
  }

  /**
   * 命中集合 → 裁决：级别（block/warn/audit）语义只在此处解释一次，
   * 检查与风险等级因此对同一输入不可能互相矛盾。
   */
  private judge(command: string): CommandVerdict {
    const hits = this.match(command);
    const blocked = hits.filter(rule => rule.level === 'block');
    const warnings = hits.filter(rule => rule.level === 'warn');
    const audits = hits.filter(rule => rule.level === 'audit');

    let riskLevel: 'high' | 'medium' | 'low' = 'low';
    if (blocked.length > 0) {
      riskLevel = 'high';
    } else if (warnings.length > 0) {
      riskLevel = 'medium';
    }

    return {
      allowed: blocked.length === 0,
      blocked,
      warnings,
      audits,
      riskLevel,
    };
  }

  /**
   * 获取命令风险等级——谓词裁决的等级投影：命中集合里的最高档
   */
  getRiskLevel(command: string): 'high' | 'medium' | 'low' {
    return this.judge(command).riskLevel;
  }
}
