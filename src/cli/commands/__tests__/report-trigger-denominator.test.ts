/**
 * report passed/total 分母自洽（review 回修）
 *
 * 场景：生效集里有一条 trigger 命中的约束（全绿通过）+ 一条 trigger 未命中的
 * 约束。trigger 未命中不得制造 N/A、不进 evaluated——total 只数真正进入评估的
 * 约束，全绿过滤场景 passed === total（无归属桶的幽灵分母消失）。
 */

import { describe, it, expect } from '@jest/globals';
import * as path from 'path';
import { report } from '../report';
import { captureIO } from '../../../test-setup/capture-io';
import { CONSTRAINTS } from '../../../core/constraints/definitions';
import { createProjectFixture } from '../../../test-setup/project-fixture';

/** 禁用全部内置约束：分母只剩应用层条目，trigger 过滤效果可精确断言 */
const DISABLE_ALL_BUILTINS =
  'constraints:\n' +
  Object.keys(CONSTRAINTS)
    .map(id => `  ${id}:\n    enabled: false`)
    .join('\n') +
  '\n';

const APP_YML = [
  'constraints:',
  '  - id: app_match',
  '    rule: README 必须在场',
  '    checker: file-exists',
  '    params:',
  '      path: README.md',
  '    severity: error',
  '  - id: app_nomatch',
  '    rule: trigger 不命中，不得进分母',
  '    checker: file-exists',
  '    trigger: not_a_real_operation',
  '    params:',
  '      path: README.md',
  '    severity: warning',
  '',
].join('\n');

function parseJsonReport(output: string) {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  return JSON.parse(output.slice(start, end + 1));
}

describe('report passed/total 分母自洽（trigger 过滤）', () => {
  it('trigger 未命中不进 total：全绿场景 passed === total，无 N/A 幽灵分母', async () => {
    const root = createProjectFixture({
      name: 'report-trigger-denom',
      config: DISABLE_ALL_BUILTINS,
      files: {
        [path.join('.harness', 'constraints.yml')]: APP_YML,
        'README.md': '# demo\n',
      },
    });
    const io = captureIO();

    await report({ format: 'json', projectPath: root }, io);

    const data = parseJsonReport(io.outText());
    // 只有 app_match 进入评估（app_nomatch trigger 未命中，无 item 无分母）
    expect(data.constraints.total).toBe(1);
    expect(data.constraints.passed).toBe(1);
    // 全绿过滤场景：passed === total，分母自洽
    expect(data.constraints.passed).toBe(data.constraints.total);
    expect(data.constraints.errors + data.constraints.warnings).toBe(data.constraints.total);
    expect(data.constraints.violations).toEqual([]);
    expect(data.constraints.failed).toBe(0);
    expect(data.constraints.warningViolations).toBe(0);
  });
});
