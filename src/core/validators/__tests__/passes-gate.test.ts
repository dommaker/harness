/**
 * Tests for PassesGate construction and its public method surface.
 * runTests behavior is covered by passes-gate-run-tests.test.ts and passes-gate-counts.test.ts.
 * 测试产物解析判定不在此面：见 test-output.test.ts（ADR-0012）
 */

import { PassesGate } from '../passes-gate';

describe('PassesGate', () => {
  describe('constructor', () => {
    it('creates a PassesGate instance with default config', () => {
      const gate = new PassesGate();
      expect(gate).toBeInstanceOf(PassesGate);
    });

    it('creates a PassesGate instance with custom config', () => {
      const gate = new PassesGate({ enabled: false, allowPartialPass: true });
      expect(gate).toBeInstanceOf(PassesGate);
    });
  });

  describe('public surface', () => {
    it('removes check() and earlier zero-consumer methods while retaining runTests()', () => {
      const gate = new PassesGate();

      // @ts-expect-error check 已无生产消费者，随本轮公共面收缩删除
      expect(gate.check).toBeUndefined();
      // @ts-expect-error setPasses 已随 ADR-0022 删除
      expect(gate.setPasses).toBeUndefined();
      // @ts-expect-error getTestResult 已随 ADR-0022 删除
      expect(gate.getTestResult).toBeUndefined();
      // @ts-expect-error checkTestFileChanges 已随 ADR-0022 删除
      expect(gate.checkTestFileChanges).toBeUndefined();
      expect(PassesGate.prototype).not.toHaveProperty('check');
      expect(PassesGate.prototype).not.toHaveProperty('setPasses');
      expect(PassesGate.prototype).not.toHaveProperty('getTestResult');
      expect(PassesGate.prototype).not.toHaveProperty('checkTestFileChanges');
      expect(typeof gate.runTests).toBe('function');
    });
  });
});
