/** checker/trace 构造点白名单 + bootstrap 真实写 trace 的行为验证。 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { bootstrapHarnessSync } from '../bootstrap/bootstrap';

const SRC_DIR = path.resolve(__dirname, '..');
const BOOTSTRAP_DIR = path.join(SRC_DIR, 'bootstrap');

function listProductionTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...listProductionTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('唯一生产装配入口（P1.1）', () => {
  it('装配点唯一：checker 直建与 trace 接线只在 bootstrap/ 与 run-facts/（白名单见下）', () => {
    // 白名单（豁免理由随站点）：
    // - core/constraints/checker.ts：checkConstraint() 自构造未接线默认实例——公共兼容出口，
    //   只评估不写 trace，不是生产接线点
    // - core/run-facts/run.ts：CLI/库执行面的 createRun 装配点。
    // - monitoring/：TraceCollector 的本体实现就在这一层
    // - pretool-use-hook.ts：provider PreToolUse 执法脚本的独立组合根（ADR-0031），
    //   与 check/report 的 checker 接线不是同一件事
    const SELF_CONSTRUCT = path.join(SRC_DIR, 'core', 'constraints', 'checker.ts');
    const RUN_ASSEMBLY = path.join(SRC_DIR, 'core', 'run-facts', 'run.ts');
    const MONITORING_DIR = path.join(SRC_DIR, 'monitoring') + path.sep;
    const PRETOOL_HOOK = path.join(SRC_DIR, 'pretool-use-hook.ts');
    const offenders: string[] = [];
    for (const file of listProductionTsFiles(SRC_DIR)) {
      const rel = path.relative(SRC_DIR, file);
      if (file.startsWith(BOOTSTRAP_DIR + path.sep)) continue;
      const source = fs.readFileSync(file, 'utf-8');
      // trace 接线对（checker + 收集器同点构造）只允许出现在 bootstrap/
      if (/new\s+ConstraintChecker\s*\(\s*new\s+TraceCollector\s*\(/.test(source)) {
        offenders.push(`${rel}: trace 接线对`);
      }
      if (/new\s+ConstraintChecker\s*\(/.test(source) && file !== SELF_CONSTRUCT && file !== RUN_ASSEMBLY) {
        offenders.push(`${rel}: new ConstraintChecker`);
      }
      if (
        /new\s+TraceCollector\s*\(/.test(source) &&
        !file.startsWith(MONITORING_DIR) &&
        file !== PRETOOL_HOOK
      ) {
        offenders.push(`${rel}: new TraceCollector`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('check.ts 与 report.ts 经 createRun + runConstraintChecks 执行，trace 记录器经 bootstrap 取', () => {
    for (const name of ['cli/commands/check.ts', 'cli/commands/report.ts']) {
      const source = fs.readFileSync(path.join(SRC_DIR, name), 'utf-8');
      expect(source).toMatch(/createRun\s*\(/);
      expect(source).toMatch(/runConstraintChecks/);
      expect(source).toMatch(/createTraceRecorder/);
      expect(source).toMatch(/from\s+'[^']*bootstrap'/);
      expect(source).not.toMatch(/new\s+TraceCollector\s*\(/);
    }
  });

  it('行为：经唯一装配点拿到的 checker 把 trace 写到锚定项目根', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-unique-assembly-'));
    try {
      fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
      const checker = bootstrapHarnessSync(dir).checker;
      await checker.checkConstraints({ operation: 'file_modification', projectPath: dir }, null);
      const traceFile = path.join(dir, '.harness', 'logs', 'traces.log');
      expect(fs.existsSync(traceFile)).toBe(true);
      const content = fs.readFileSync(traceFile, 'utf-8');
      expect(content).toContain('"projectPath"');
      expect(content).toContain(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
