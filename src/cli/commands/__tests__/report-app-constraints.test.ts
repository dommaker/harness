/**
 * report 命令生效集口径（ADR-0033 块 3 子项 3）
 *
 * 缺口修复回归：report 此前跑内置全集（CONSTRAINTS），config.yml 禁用与
 * 应用层约束（.harness/constraints.yml）都进不了报告面。修复后 collectConstraints
 * 传 merged config（与 check.ts 同一 getMergedConstraintsConfig 入口），
 * 应用层条目进总数、违规如实上报。
 *
 * 分母口径（review 回修）：total = 本次 trigger 命中、真正进入评估的约束数
 * （trigger 未命中不进 total，不制造无归属桶的 N/A 分母）。
 */

import { describe, it, expect } from '@jest/globals';
import * as path from 'path';
import { report } from '../report';
import { captureIO } from '../../../test-setup/capture-io';
import { CONSTRAINTS } from '../../../core/constraints/definitions';
import { matchesTrigger } from '../../../core/constraints/triggers';
import { createProjectFixture } from '../../../test-setup/project-fixture';

/** report 的评估域 = file_modification：分母只数 trigger 命中的约束 */
const MATCHED_BUILTIN = Object.values(CONSTRAINTS).filter(c =>
  matchesTrigger(c, ['file_modification'])
).length;

/** 应用层约束：file-exists 指向一个不存在的文件（warning 级，必违规） */
const APP_YML = [
  'constraints:',
  '  - id: app_required_readme',
  '    rule: Project must keep README.app.md',
  '    checker: file-exists',
  '    params:',
  '      path: README.app.md',
  '    severity: warning',
  '    message: 缺少 README.app.md',
  '',
].join('\n');

function parseJsonReport(output: string) {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  return JSON.parse(output.slice(start, end + 1));
}

describe('report 生效集口径（含应用层）', () => {
  it('应用层约束进报告：命中数 +1，违规进 violations', async () => {
    const root = createProjectFixture({
      name: 'report-app-effective',
      files: { [path.join('.harness', 'constraints.yml')]: APP_YML },
    });
    const io = captureIO();

    await report({ format: 'json', projectPath: root }, io);

    const data = parseJsonReport(io.outText());
    // 应用层约束 trigger 缺省 = 无触发域限制，必命中；分母 = 命中内置 + 1
    expect(data.constraints.total).toBe(MATCHED_BUILTIN + 1);
    // severity 分桶与 total 自洽：errors + warnings = total
    expect(data.constraints.errors + data.constraints.warnings).toBe(data.constraints.total);
    const ids = data.constraints.violations.map((v: { id: string }) => v.id);
    expect(ids).toContain('app_required_readme');
    expect(data.constraints.warningViolations).toBeGreaterThanOrEqual(1);
  });

  it('config.yml 禁用 trigger 命中的内置约束后总数随生效集收窄（不再报内置全集）', async () => {
    const root = createProjectFixture({
      name: 'report-app-effective',
      // governance_presence 命中 file_modification 域，禁用即从分母扣除
      config: 'constraints:\n  governance_presence:\n    enabled: false\n',
    });
    const io = captureIO();

    await report({ format: 'json', projectPath: root }, io);

    const data = parseJsonReport(io.outText());
    expect(data.constraints.total).toBe(MATCHED_BUILTIN - 1);
  });
});
