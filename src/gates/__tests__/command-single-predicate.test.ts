/**
 * CommandGate 单一匹配谓词闸（#135，架构评审候选 6）
 *
 * 匹配语义（模式测试 / 类别忽略）只有一处落点；check、getRiskLevel 与 hook 的
 * match 命中明细对同一输入必须互相自洽。
 */

import * as fs from 'fs';
import * as path from 'path';
import { CommandGate } from '../command';

const source = fs.readFileSync(path.join(__dirname, '..', 'command.ts'), 'utf-8');

function count(needle: string): number {
  return source.split(needle).length - 1;
}

describe('CommandGate 匹配循环唯一化（#135）', () => {
  describe('源形状闸：匹配语义只有一处落点', () => {
    it('规则模式测试恰好一处', () => {
      expect(count('pattern.test(')).toBe(1);
    });

    it('类别忽略判定恰好一处', () => {
      expect(count('ignoreCategories.includes(')).toBe(1);
    });

    it('遍历规则表的循环体恰好一处，且不再有逐条 switch 分派', () => {
      expect(count('for (const rule of DEFAULT_COMMAND_BLACKLIST')).toBe(1);
      expect(count('switch (rule.level)')).toBe(0);
    });
  });

  describe('报告投影与命中明细互相自洽', () => {
    it('单条命中：check 的裁决、match 的阻断命中与 getRiskLevel 的等级一致', async () => {
      const gate = new CommandGate();
      const cases = [
        { command: 'git push --force', passed: false, level: 'high' },
        { command: 'git reset --hard', passed: true, level: 'medium' },
        { command: 'cat ~/.ssh/id_rsa', passed: true, level: 'low' },
        { command: 'ls -la', passed: true, level: 'low' },
      ];

      for (const { command, passed, level } of cases) {
        const result = await gate.check(command);
        const blocked = gate.match(command).some(rule => rule.level === 'block');
        expect(result.passed).toBe(passed);
        expect(blocked).toBe(!passed);
        expect(gate.getRiskLevel(command)).toBe(level);
      }
    });

    it('不变式：blocked 级命中 ⟺ check 不通过 ⟺ 等级 high', async () => {
      const gate = new CommandGate();
      const corpus = ['git push --force', 'git reset --hard', 'cat ~/.ssh/id_rsa', 'git reset --hard; cat ~/.ssh/id_rsa', 'ls'];

      for (const command of corpus) {
        const result = await gate.check(command);
        const level = gate.getRiskLevel(command);
        const blocked = gate.match(command).some(rule => rule.level === 'block');

        expect(result.passed).toBe(!blocked);
        expect(level === 'high').toBe(blocked);
      }
    });

    it('等级取命中集合里的最高档，与规则表次序无关', async () => {
      const gate = new CommandGate();
      const command = 'chown root /tmp/x && sudo rm /tmp/y';

      expect(gate.getRiskLevel(command)).toBe('high');
      expect(gate.match(command).some(rule => rule.level === 'block')).toBe(true);
      expect((await gate.check(command)).passed).toBe(false);
    });

    it('忽略类别对检查、风险等级与命中明细同样生效', async () => {
      const gate = new CommandGate({ ignoreCategories: ['git'] });

      expect(gate.match('git push --force')).toEqual([]);
      expect(gate.getRiskLevel('git push --force')).toBe('low');
      expect((await gate.check('git push --force')).passed).toBe(true);
    });
  });
});
