/**
 * 副作用后读到新数据（架构评估 §11 验收项「副作用后读到新数据」的端到端钉）
 *
 * 反例（§5.5）：前一条约束的命令生成了文件，后一条 file-exists 检查该产物——
 * 若整个 run 共用同一份未失效的文件清单/内容缓存，后一条会读到旧快照而误判。
 *
 * 本套件经统一装配链（RunFactory → runConstraintChecks）真跑：
 * - 前序 exec 命令**创建**文件 → 后续 file-exists（glob，走快照清单）必须命中；
 * - 前序 exec 命令**修改**文件 → 后续 regex-scan（scope=content，走快照内容缓存）
 *   必须读到新追加的标记；
 * - 真实命令完成后快照观察代际推进（副作用计数可验证）；
 * - read-only：exec 零执行，代际不推进、文件不产生（同 run 后续检查照旧按
 *   旧快照判定——没有副作用就没有失效需求）。
 *
 * 夹具内约束全部 app 级（.harness/constraints.yml），同 severity 按声明顺序执行。
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { createRunFactory } from '../run-factory';
import { runConstraintChecks } from '../constraint-run';
import { createProjectFixture } from '../../../test-setup/project-fixture';

const CREATED: string[] = [];
function track(root: string): string {
  CREATED.push(root);
  return root;
}
afterAll(() => {
  for (const dir of CREATED) fs.rmSync(dir, { recursive: true, force: true });
});

const CONSTRAINTS_YML = [
  'constraints:',
  // ① 预热文件清单缓存（此时 src/gen.ts 尚不存在）
  '  - id: app_prime_listing',
  '    rule: 预热清单',
  '    checker: file-exists',
  '    params:',
  '      glob: src/**',
  '    severity: warning',
  // ② 副作用：创建 src/gen.ts（真实命令经策略执行，完成后推进观察代际）
  '  - id: app_gen_file',
  '    rule: 生成文件',
  '    checker: exec',
  '    params:',
  '      command: "node -e \\"require(\'fs\').writeFileSync(\'src/gen.ts\',\'generated-mark\')\\""',
  '    severity: warning',
  // ③ 必须经失效后的清单重遍历命中新建文件（旧快照里它不存在）
  '  - id: app_gen_exists',
  '    rule: 生成文件必须存在',
  '    checker: file-exists',
  '    params:',
  '      glob: src/gen.ts',
  '    severity: warning',
  // ④ 预热内容缓存（docs/note.md 尚无新标记）
  '  - id: app_prime_content',
  '    rule: 预热内容缓存',
  '    checker: regex-scan',
  '    params:',
  "      pattern: 'STALE-MARKER'",
  "      glob: 'docs/note.md'",
  '      scope: content',
  '    severity: warning',
  // ⑤ 副作用：向 docs/note.md 追加新标记（真实命令，完成后再次推进代际）
  '  - id: app_modify',
  '    rule: 追加标记',
  '    checker: exec',
  '    params:',
  '      command: "node -e \\"require(\'fs\').appendFileSync(\'docs/note.md\',\' NEW-MARKER\')\\""',
  '    severity: warning',
  // ⑥ 必须经失效后的内容重读命中新追加的标记（旧缓存里没有它）
  '  - id: app_new_marker',
  '    rule: 新标记不得出现（反向钉：命中即读到新内容）',
  '    checker: regex-scan',
  '    params:',
  "      pattern: 'NEW-MARKER'",
  "      glob: 'docs/note.md'",
  '      scope: content',
  '    severity: warning',
  '',
].join('\n');

describe('副作用后读到新数据（观察代际端到端）', () => {
  it('前序命令创建/修改文件后，后续 file-exists / regex-scan 读到新内容', async () => {
    const root = track(createProjectFixture({
      name: 'se-invalidate',
      files: {
        [path.join('.harness', 'constraints.yml')]: CONSTRAINTS_YML,
        'src/seed.ts': 'export const seed = 1;\n',
        'docs/note.md': 'plain note\n',
      },
    }));
    const run = createRunFactory({ projectPath: root }).startRun();
    const { report } = await runConstraintChecks(run, {
      context: { operation: 'manual', projectPath: root, changedFiles: ['docs/note.md'] },
      mode: 'collect',
    });

    const fact = (id: string) => report.items.find(i => i.ruleId === id)!;
    // ①预热与④预热：旧数据上 pass（且确实走了评估）
    expect(fact('app_prime_listing')).toMatchObject({ execution: 'completed', finding: 'pass' });
    expect(fact('app_prime_content')).toMatchObject({ execution: 'completed', finding: 'pass' });
    // ②⑤命令真实执行完成：观察代际推进两次（清单与内容缓存各失效一轮）
    expect(run.runEnv.snapshot!().generation()).toBe(2);
    // ③创建后命中：没有代际失效时旧清单里没有 src/gen.ts，本项会 fail
    expect(fs.existsSync(path.join(root, 'src', 'gen.ts'))).toBe(true);
    expect(fact('app_gen_exists')).toMatchObject({ execution: 'completed', finding: 'pass' });
    // ⑥修改后命中：没有代际失效时内容缓存还是 'plain note'，本项不会命中
    expect(fact('app_new_marker')).toMatchObject({ execution: 'completed', finding: 'fail' });
    expect(fact('app_new_marker').evidence.join('\n')).toContain('NEW-MARKER');
    // 已知 fail 不影响执行成功轴与评估完整性轴
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(true);
  });

  it('read-only：exec 零执行，代际不推进、文件不产生', async () => {
    const root = track(createProjectFixture({
      name: 'se-readonly',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_ro_gen',
          '    rule: 生成文件（不应执行）',
          '    checker: exec',
          '    params:',
          '      command: "node -e \\"require(\'fs\').writeFileSync(\'src/ro.ts\',\'x\')\\""',
          '    severity: error',
          '  - id: app_ro_after',
          '    rule: 后续检查照旧按无副作用世界判定',
          '    checker: file-exists',
          '    params:',
          '      glob: src/ro.ts',
          '    severity: warning',
          '',
        ].join('\n'),
      },
    }));
    const execute = jest.fn();
    const run = createRunFactory({ projectPath: root, readOnly: true, execute }).startRun();
    const { report } = await runConstraintChecks(run, {
      context: { operation: 'manual', projectPath: root, changedFiles: [] },
      mode: 'collect',
    });

    expect(execute).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(root, 'src', 'ro.ts'))).toBe(false);
    // 零执行 → 无副作用 → 代际不推进，后续检查也不该「看见」任何新文件
    expect(run.runEnv.snapshot!().generation()).toBe(0);
    expect(report.items.find(i => i.ruleId === 'app_ro_gen')).toMatchObject({
      execution: 'not_run',
      reasonCode: 'ReadOnlyPolicy',
    });
    // 零副作用的世界里 file-exists 照旧评估：src/ro.ts 不存在 → 查实 fail（不是跳过/故障）
    expect(report.items.find(i => i.ruleId === 'app_ro_after')).toMatchObject({
      execution: 'completed',
      finding: 'fail',
    });
    // required 项 not_run → 评估不完整；零执行不是工具故障
    expect(report.executionSuccessful).toBe(true);
    expect(report.evaluationComplete).toBe(false);
  });
});
