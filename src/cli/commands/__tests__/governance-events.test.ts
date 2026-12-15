/**
 * 治理事件采集测试（ADR-0046：反激励信号）
 *
 * constraints disable/reactivate 成功落盘后写入对应事件；幂等跳过不重复写。
 */

import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

import * as fs from 'fs';
import * as path from 'path';

import { createProjectFixture } from '../../../test-setup/project-fixture';
import { constraintsDisable } from '../constraints-disable';
import { constraintsReactivate } from '../constraints-reactivate';
import { GOVERNANCE_EVENTS_FILE, type GovernanceEvent } from '../../../types/governance-events';
import { readJsonl } from '../../../utils/jsonl';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
}));

function readEvents(root: string): GovernanceEvent[] {
  return readJsonl<GovernanceEvent>(path.join(root, GOVERNANCE_EVENTS_FILE), 'skip').records;
}

describe('CLI 接线：disable/reactivate 落盘治理事件', () => {
  let io: CapturingIO;
  beforeEach(() => {
    io = captureIO();
  });

  it('constraints disable --yes 成功 → rule-disabled 事件', async () => {
    const root = createProjectFixture({ name: 'gov-event-disable' });
    const result = await constraintsDisable('capability_sync', { projectPath: root, yes: true }, io);
    expect(result.kind).toBe('ok');

    const events = readEvents(root);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'rule-disabled', ruleId: 'capability_sync', source: 'cli' }),
    ]);
    expect(events[0].at).toBeGreaterThan(0);
  });

  it('disable 幂等跳过（already_disabled）不落事件', async () => {
    const root = createProjectFixture({ name: 'gov-event-disable2' });
    await constraintsDisable('capability_sync', { projectPath: root, yes: true }, io);
    const second = await constraintsDisable('capability_sync', { projectPath: root, yes: true }, io);
    expect(second.kind).toBe('skip');
    expect(readEvents(root)).toHaveLength(1);
  });

  it('constraints reactivate --yes 成功 → rule-reactivated 事件', async () => {
    const root = createProjectFixture({ name: 'gov-event-reactivate' });
    fs.mkdirSync(path.join(root, '.harness'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.harness', 'config.yml'),
      [
        'constraints:',
        '  capability_sync:',
        '    enabled: false',
        '    retired:',
        '      at: "2026-01-01T00:00:00.000Z"',
        '      reason: test',
        '',
      ].join('\n'),
      'utf-8',
    );

    const result = await constraintsReactivate('capability_sync', { projectPath: root, yes: true }, io);
    expect(result.kind).toBe('ok');

    expect(readEvents(root)).toEqual([
      expect.objectContaining({ kind: 'rule-reactivated', ruleId: 'capability_sync', source: 'cli' }),
    ]);
  });
});
