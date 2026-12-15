/**
 * check 命令 × block 模式检查器故障（ADR-0044）
 *
 * 反证：error 级 checker 崩溃在 block 模式下不再以 ConstraintViolationError
 * 中断——CLI 拿到全量结果，按 executionSuccessful=false 映射失败退出（kind=fail），
 * 故障单独列示（非「违规」措辞），后续约束照常评估，绝不产出「✅ 约束检查通过」。
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as path from 'path';
import { check } from '../check';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import { TEMPLATES } from '../../../core/constraints/checkers';
import { createProjectFixture } from '../../../test-setup/project-fixture';

const CRASH_YML = [
  'constraints:',
  '  - id: app_crash',
  '    rule: 必然崩溃',
  '    checker: crash-test',
  '    severity: error',
  '  - id: app_ok',
  '    rule: 崩溃后仍须轮到',
  '    checker: file-exists',
  '    params:',
  '      path: README.md',
  '    severity: warning',
  '',
].join('\n');

describe('check × block 模式检查器故障（ADR-0044）', () => {
  let io: CapturingIO;
  let root: string;

  beforeEach(() => {
    io = captureIO();
    // 夹具回收走 mkdtemp-cleanup 全局 afterAll（project-fixture 口径）
    root = createProjectFixture({
      name: 'check-block-crash',
      files: {
        [path.join('.harness', 'constraints.yml')]: CRASH_YML,
        'README.md': '# demo\n',
      },
    });
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
  });

  afterEach(() => {
    TEMPLATES.delete('crash-test');
  });

  it('error 级 checker 崩溃 → kind=fail（executionSuccessful=false 的失败退出，不假装通过）', async () => {
    const result = await check({ staged: false, projectPath: root }, io);
    const out = io.outText();

    expect(result.kind).toBe('fail');
    // 故障单独列示：点名 + 故障详情，不用「违规」措辞
    expect(out).toContain('检查器故障');
    expect(out).toContain('app_crash');
    expect(out).toContain('boom');
    expect(out).toContain('executionSuccessful=false');
    expect(out).not.toContain('✅ error 级约束: 全部通过');
    expect(out).not.toContain('✅ 约束检查通过');
    // 故障不中断后续检查：声明在崩溃项之后的约束照常评估（1/1 通过行 =
    // app_ok 已评估；warning 通过项不逐一点名，结果级断言见 constraint-run 套件）
    expect(out).toContain('✅ warning 级约束: 1/1 通过');
  });
});

describe('check × 故障与违规同存（block 抛错路径，review 回修）', () => {
  let io: CapturingIO;
  let root: string;

  beforeEach(() => {
    io = captureIO();
    root = createProjectFixture({
      name: 'check-fault-violation',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 必然崩溃',
          '    checker: crash-test',
          '    severity: error',
          '  - id: app_violate',
          '    rule: 必违规',
          '    checker: file-exists',
          '    params:',
          '      path: MISSING.md',
          '    severity: error',
          '',
        ].join('\n'),
      },
    });
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
  });

  afterEach(() => {
    TEMPLATES.delete('crash-test');
  });

  it('崩溃（故障）先于违规触发：违规照常阻断，故障明细不随异常路径丢失', async () => {
    const result = await check({ staged: false, projectPath: root }, io);
    const out = io.outText();

    expect(result.kind).toBe('fail');
    // 违规出口照旧（#119 契约）；违规 id 在证据行（file-exists 证据点名缺失文件）
    expect(out).toContain('❌ 约束检查异常');
    expect(out).toContain('MISSING.md');
    // 故障明细同屏可见——不因 block 抛错早退而丢失
    expect(out).toContain('检查器故障');
    expect(out).toContain('app_crash');
    expect(out).toContain('boom');
  });
});

describe('check × 故障与未评估同存（completed run，review 回修）', () => {
  let io: CapturingIO;
  let root: string;

  beforeEach(() => {
    io = captureIO();
    // 非 git 夹具 + test_creation 域：no_test_simplification 声明 needs stagedDiff，
    // 取证不可得 → EvidenceMissing 未评估（error 级），与 error 级故障同存于一个完成的 run
    root = createProjectFixture({
      name: 'check-fault-unevaluated',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash',
          '    rule: 必然崩溃',
          '    checker: crash-test',
          '    severity: error',
          '',
        ].join('\n'),
      },
    });
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
  });

  afterEach(() => {
    TEMPLATES.delete('crash-test');
  });

  it('未评估段与故障段同时打印，kind=fail，任一诊断不因早退丢失', async () => {
    const result = await check({ staged: false, projectPath: root, trigger: 'test_creation' }, io);
    const out = io.outText();

    expect(result.kind).toBe('fail');
    expect(out).toContain('error 级约束未评估');
    expect(out).toContain('no_test_simplification');
    expect(out).toContain('error 级检查器故障');
    expect(out).toContain('app_crash');
    expect(out).toContain('boom');
    expect(out).not.toContain('✅ 约束检查通过');
  });
});

describe('check × warning 级检查器故障展示（review 回修）', () => {
  let io: CapturingIO;
  let root: string;

  beforeEach(() => {
    io = captureIO();
    root = createProjectFixture({
      name: 'check-warn-crash',
      files: {
        [path.join('.harness', 'constraints.yml')]: [
          'constraints:',
          '  - id: app_crash_warn',
          '    rule: warning 级必然崩溃',
          '    checker: crash-test',
          '    severity: warning',
          '  - id: app_ok',
          '    rule: 正常通过',
          '    checker: file-exists',
          '    params:',
          '      path: README.md',
          '    severity: warning',
          '',
        ].join('\n'),
        'README.md': '# demo\n',
      },
    });
    TEMPLATES.set('crash-test', {
      validateParams: () => [],
      create: (id) => ({
        id,
        evaluate: () => {
          throw new Error('boom');
        },
      }),
    });
  });

  afterEach(() => {
    TEMPLATES.delete('crash-test');
  });

  it('warning 级崩溃列示为检查器故障（非「约束警告」违规措辞），退出码语义不变（kind=ok）', async () => {
    const result = await check({ staged: false, projectPath: root }, io);
    const out = io.outText();

    expect(result.kind).toBe('ok');
    expect(out).toContain('warning 级检查器故障');
    expect(out).toContain('app_crash_warn');
    expect(out).toContain('boom');
    // 不以警告违规措辞出现
    expect(out).not.toContain('约束警告');
    // 正常项评估不受影响；本夹具只有 warning 级约束，0 条已评估 error 项不产出业务完成结论
    expect(out).toContain('✅ warning 级约束: 1/1 通过');
    expect(out).toContain('error 级约束: 已评估 0 条');
    expect(out).toContain('不产出业务完成结论');
  });
});
