/** 门禁命令测试的报告替身。 */

import { gateResult } from '../../../gates/types';
import type { GateResult } from '../../../gates/types';

export function decide(
  gateId: string,
  passed: boolean,
  message: string,
  details?: Record<string, any>,
): GateResult {
  return gateResult(gateId, passed, message, Date.now(), details);
}

export function fakeGate(result: GateResult): { check: jest.Mock; scan: jest.Mock } {
  const run = jest.fn().mockResolvedValue(result);
  return { check: run, scan: run };
}

export function throwingGate(error: unknown): { check: jest.Mock; scan: jest.Mock } {
  const run = jest.fn().mockRejectedValue(error);
  return { check: run, scan: run };
}
