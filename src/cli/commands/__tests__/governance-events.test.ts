/**
 * 治理事件采集测试（ADR-0046：反激励信号）
 *
 * 覆盖：
 * - recordGovernanceEvent / readGovernanceEvents JSONL 往返 + 坏行计数；
 * - constraints disable --yes 成功落盘 rule-disabled 事件；
 * - constraints reactivate --yes 成功落盘 rule-reactivated 事件；
 * - override-granted：形状已定义但无生产者——新项目的治理事件文件不存在
 *   （「没发生过」可读，但不得据此声称采集已上线受控）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { captureIO, type CapturingIO } from '../../command-contract';
import { createProjectFixture } from '../../../test-setup/project-fixture';
import {
  recordGovernanceEvent,
  readGovernanceEvents,
} from '../../../monitoring/governance-events';
import { constraintsDisable } from '../constraints-disable';
import { constraintsReactivate } from '../constraints-reactivate';
import { GOVERNANCE_EVENTS_FILE, type OverrideGrantedEvent } from '../../../types/governance-events';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
}));

describe('治理事件 JSONL 往返', () => {
  it('record/read 往返，坏行计数透传', () => {
    const root = createProjectFixture({ name: 'gov-event-roundtrip' });
    recordGovernanceEvent(root, { schemaVersion: 1, kind: 'rule-disabled', ruleId: 'capability_sync', at: 1, source: 'cli' });
    recordGovernanceEvent(root, { schemaVersion: 1, kind: 'rule-reactivated', ruleId: 'capability_sync', at: 2, source: 'cli' });

    // 追加一行坏数据
    const file = path.join(root, GOVERNANCE_EVENTS_FILE);
    fs.appendFileSync(file, '{broken\n', 'utf-8');

    const { events, skippedLines } = readGovernanceEvents(root);
    expect(events.map((e: { kind: string }) => e.kind)).toEqual(['rule-disabled', 'rule-reactivated']);
    expect(skippedLines).toBe(1);
  });

  it('文件不存在：空 + 0，不创建目录', () => {
    const root = createProjectFixture({ name: 'gov-event-empty' });
    const { events, skippedLines } = readGovernanceEvents(root);
    expect(events).toEqual([]);
    expect(skippedLines).toBe(0);
    expect(fs.existsSync(path.join(root, GOVERNANCE_EVENTS_FILE))).toBe(false);
  });

  it('override-granted 形状合法可写可读，但本仓无生产点（缺口明示）', () => {
    const root = createProjectFixture({ name: 'gov-event-override' });
    const event: OverrideGrantedEvent = {
      schemaVersion: 1,
      kind: 'override-granted',
      ruleId: 'some_rule',
      at: 1000,
      scope: 'changeSet:abc',
      expiresAt: 2000,
      reason: 'test shape only',
    };
    recordGovernanceEvent(root, event);
    expect(readGovernanceEvents(root).events[0]).toEqual(event);
    // 形状之外：生产代码（cli/core）无任何 recordGovernanceEvent override-granted 调用点
    // ——grep 可证（见 ADR-0046 采集缺口清单）
  });
});

describe('CLI 接线：disable/reactivate 落盘治理事件', () => {
  let io: CapturingIO;
  beforeEach(() => {
    io = captureIO();
  });

  it('constraints disable --yes 成功 → rule-disabled 事件', async () => {
    const root = createProjectFixture({ name: 'gov-event-disable' });
    const result = await constraintsDisable('capability_sync', { projectPath: root, yes: true }, io);
    expect(result.kind).toBe('ok');

    const { events } = readGovernanceEvents(root);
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
    expect(readGovernanceEvents(root).events.length).toBe(1);
  });

  it('constraints reactivate --yes 成功 → rule-reactivated 事件', async () => {
    // 直接构造退休态：reactivateConstraint 只认 config.yml 的 retired 墓碑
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

    const { events } = readGovernanceEvents(root);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'rule-reactivated', ruleId: 'capability_sync', source: 'cli' }),
    ]);
  });
});
