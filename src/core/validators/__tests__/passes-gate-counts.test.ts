/**
 * runTests 的计数解析（2026-09-30）
 *
 * 判负时若输出里读不到失败计数，`failedTests` 给 null 而不是写死 1。旧写法把「命令没跑成」
 * （进程被杀 / 输出溢出 / 无汇总行）显示成「1 个用例失败」，实发一次把人引去查并不存在的红用例。
 * 这里跑真子进程（快、无 I/O 依赖），钉住三态：读到数值 / 判负读不到 / 判过无失败。
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassesGate } from '../passes-gate';

describe('PassesGate.runTests 的失败计数', () => {
  // runTest 会把证据落到 workDir/.harness/evidence —— 用临时目录，不污染本仓（既有 runTests
  // 用例正因这层 I/O 被跳过，本组要钉的恰是 exec 之后的计数，绕不开真子进程）
  let workDir: string;

  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'passes-gate-counts-'));
    fs.mkdirSync(path.join(workDir, '.harness'), { recursive: true });
  });

  afterAll(() => { fs.rmSync(workDir, { recursive: true, force: true }); });

  const gate = (testCommand: string) => new PassesGate({ testCommand });

  it('输出里有失败计数 → 如实取数', async () => {
    const result = await gate(`sh -c 'echo "Tests: 3 passed, 1 failed, 4 total"; exit 1'`).runTests(workDir);

    expect(result.passed).toBe(false);
    expect(result.failedTests).toBe(1);
    expect(result.passedTests).toBe(3);
    expect(result.totalTests).toBe(4);
  });

  it('判负但输出无失败计数行 → failedTests 为 null，不编造成 1', async () => {
    const result = await gate(`sh -c 'echo some noise; exit 3'`).runTests(workDir);

    expect(result.passed).toBe(false);
    expect(result.failedTests).toBeNull();
    expect(result.totalTests).toBeNull();
  });

  it('判过且无汇总行 → passedTests/totalTests 为 null（不编造成 1/1），failedTests 为 0', async () => {
    const result = await gate(`sh -c 'echo all good; exit 0'`).runTests(workDir);

    expect(result.passed).toBe(true);
    expect(result.passedTests).toBeNull();
    expect(result.failedTests).toBe(0);
    expect(result.totalTests).toBeNull();
  });

  it('判负且只读到部分计数（仅有 passed 行）→ totalTests 为 null，不把部分计数当总数', async () => {
    const result = await gate(`sh -c 'echo "Tests: 3 passed"; exit 1'`).runTests(workDir);

    expect(result.passed).toBe(false);
    expect(result.passedTests).toBe(3);
    expect(result.failedTests).toBeNull();
    expect(result.totalTests).toBeNull();
  });

  it('未检测到测试命令 → passedTests/failedTests/totalTests 均为 null，不显示编造的 0/0', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'passes-gate-no-command-'));
    try {
      const result = await new PassesGate().runTests(emptyDir);

      expect(result.passed).toBe(false);
      expect(result.message).toBe('未检测到测试命令');
      expect(result.passedTests).toBeNull();
      expect(result.failedTests).toBeNull();
      expect(result.totalTests).toBeNull();
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it('坏 package.json 导致探测抛错 → catch 分支 passedTests/failedTests/totalTests 均为 null', async () => {
    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'passes-gate-bad-pkg-'));
    try {
      fs.writeFileSync(path.join(badDir, 'package.json'), 'NOT VALID JSON{{{');
      const result = await new PassesGate().runTests(badDir);

      expect(result.passed).toBe(false);
      expect(result.message).toBeTruthy();
      expect(result.passedTests).toBeNull();
      expect(result.failedTests).toBeNull();
      expect(result.totalTests).toBeNull();
    } finally {
      fs.rmSync(badDir, { recursive: true, force: true });
    }
  });
});
