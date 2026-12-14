/**
 * injection-writer 旁测（架构评审候选1，ADR-0011；ADR-0029 收窄）
 *
 * 测试面 = 纯函数（字符串进、字符串出）+ 治理正本探测。
 * 幂等、半标记守护与尾部换行在此测一次。
 * ADR-0029：注入段落点路由（resolveInjectionTarget/resolveGovernanceLanding）
 * 已随文本注入层关停删除，相关用例移除。
 */

import { describe, it, expect } from '@jest/globals';
import {
  replaceStandaloneRange,
  GOVERNANCE_HEADING,
  hasGovernanceContract,
  hasPreserveBlock,
} from '../injection-writer';

const B = '<!-- B -->';
const E = '<!-- E -->';

describe('replaceStandaloneRange — 独立成节形状', () => {
  it('替换含标记区间；尾文多换行折叠为恰好一个空行', () => {
    const content = `head\n${B}\nold\n${E}\n\n\n\nrest\n`;
    const r = replaceStandaloneRange(content, B, E, `${B}\nnew\n${E}\n`);
    expect(r).toEqual({ kind: 'updated', content: `head\n${B}\nnew\n${E}\n\nrest\n` });
  });

  it('尾文恰好一个空行分隔（含原本无多余换行时）', () => {
    const content = `${B}\nold\n${E}\nrest\n`;
    const r = replaceStandaloneRange(content, B, E, `${B}\nnew\n${E}\n`);
    expect(r).toEqual({ kind: 'updated', content: `${B}\nnew\n${E}\n\nrest\n` });
  });

  it('区间在文件末尾：不产生尾空行', () => {
    const content = `head\n${B}\nold\n${E}\n`;
    const r = replaceStandaloneRange(content, B, E, `${B}\nnew\n${E}\n`);
    expect(r).toEqual({ kind: 'updated', content: `head\n${B}\nnew\n${E}\n` });
  });

  it('幂等：重复替换结果不动点', () => {
    const once = replaceStandaloneRange(`a\n${B}\nx\n${E}\n\n\nb\n`, B, E, `${B}\nnew\n${E}\n`);
    expect(once.kind).toBe('updated');
    const twice = replaceStandaloneRange((once as { content: string }).content, B, E, `${B}\nnew\n${E}\n`);
    expect(twice).toEqual(once);
  });

  it('两俱无 → absent；单边/乱序 → half（拒写）', () => {
    expect(replaceStandaloneRange('nothing here', B, E, 'x')).toEqual({ kind: 'absent' });
    expect(replaceStandaloneRange(`${B}\norphan`, B, E, 'x')).toEqual({ kind: 'half' });
    expect(replaceStandaloneRange(`orphan ${E}`, B, E, 'x')).toEqual({ kind: 'half' });
    expect(replaceStandaloneRange(`${E}\n...\n${B}`, B, E, 'x')).toEqual({ kind: 'half' });
  });
});

describe('治理契约探测共享符号（#83，ADR-0011 补注：收口范围含探测器）', () => {
  it('GOVERNANCE_HEADING 是标题字面量单一来源', () => {
    expect(GOVERNANCE_HEADING).toBe('## Governance Rules');
  });

  describe('hasGovernanceContract — 宽松谓词（有无契约，fail-open）', () => {
    it('精确标题 → true', () => {
      expect(hasGovernanceContract('# doc\n\n## Governance Rules\n\n条款\n')).toBe(true);
    });

    it('双空格标题变体 → true（宁可信其有）', () => {
      expect(hasGovernanceContract('# doc\n\n##  Governance Rules\n\n条款\n')).toBe(true);
    });

    it('HARNESS 约束标记在场 → true（完整注释壳与裸文本皆认）', () => {
      expect(hasGovernanceContract('<!-- HARNESS_CONSTRAINTS_START -->\nx\n')).toBe(true);
      expect(hasGovernanceContract('HARNESS_CONSTRAINTS_START\nx\n')).toBe(true);
    });

    it('两样皆无 → false', () => {
      expect(hasGovernanceContract('# CLAUDE.md\n\n@AGENTS.md\n')).toBe(false);
    });
  });

  describe('hasPreserveBlock — PRESERVE 块存在性 + 块体非空', () => {
    const begin = '<!-- PRESERVE:governance -->';
    const end = '<!-- /PRESERVE:governance -->';

    it('块体非空 + 首尾标记独占一行 → true', () => {
      expect(hasPreserveBlock(`# t\n${begin}\n## H\n条款\n${end}\n`, 'governance')).toBe(true);
    });

    it('块体仅空白 → false（被掏空）', () => {
      expect(hasPreserveBlock(`${begin}\n   \n${end}\n`, 'governance')).toBe(false);
      expect(hasPreserveBlock(`${begin}\n\n${end}\n`, 'governance')).toBe(false);
    });

    it('结束标记嵌在行中 = 畸形块 → false（显式收紧，#83）', () => {
      expect(hasPreserveBlock(`${begin}\n条款 <!-- /PRESERVE:governance --> 尾注\n`, 'governance')).toBe(false);
    });

    it('结束标记缺失 / 乱序 → false', () => {
      expect(hasPreserveBlock(`${begin}\n条款\n`, 'governance')).toBe(false);
      expect(hasPreserveBlock(`${end}\n${begin}\n`, 'governance')).toBe(false);
    });

    it('开始标记不在 / 名称不符 → false', () => {
      expect(hasPreserveBlock('没有标记\n', 'governance')).toBe(false);
      expect(hasPreserveBlock(`${begin}\n条款\n${end}\n`, 'other')).toBe(false);
    });

    it('标记行行尾空白容忍（独占一行语义）', () => {
      expect(hasPreserveBlock(`${begin}  \n条款\n${end}  \n`, 'governance')).toBe(true);
    });
  });

});
