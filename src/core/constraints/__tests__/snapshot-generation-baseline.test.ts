/**
 * 观察代际性能基线（ADR-0045/0046）
 *
 * generation 推进是 `report` 的 `run.generationAdvances` 基线字段的计数口径——
 * 这里钉死「副作用推进代际、同代际缓存命中、失效后读新数据」的不变量，
 * 并对推进次数做量级断言（回归闸）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createProjectSnapshot } from '../project-snapshot';

describe('观察代际基线（ADR-0045/0046）', () => {
  it('invalidate 推进代际、副作用后 content 读到新数据', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-perf-generation-'));
    try {
      const rel = 'gen-probe.txt';
      fs.writeFileSync(path.join(dir, rel), 'v1', 'utf-8');
      const snapshot = createProjectSnapshot(dir);

      expect(snapshot.generation()).toBe(0);
      expect(snapshot.content(rel)).toBe('v1');

      // 同代际命中缓存：改盘不重读（保守失效口径的命中面）
      fs.writeFileSync(path.join(dir, rel), 'v2', 'utf-8');
      expect(snapshot.content(rel)).toBe('v1');

      // 副作用 → 代际推进 → 重读到新内容
      snapshot.invalidate();
      expect(snapshot.generation()).toBe(1);
      expect(snapshot.content(rel)).toBe('v2');

      // 多次副作用推进多次（report run 基线 generationAdvances 的计数口径）
      snapshot.invalidate();
      snapshot.invalidate();
      expect(snapshot.generation()).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('文件清单同代际共享、失效后重遍历（files 口径）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-perf-listing-'));
    try {
      const snapshot = createProjectSnapshot(dir);
      const before = snapshot.files();
      expect(before).not.toContain('new-file.txt');

      fs.writeFileSync(path.join(dir, 'new-file.txt'), 'x', 'utf-8');
      expect(snapshot.files()).toEqual(before); // 同代际：快照不漂移

      snapshot.invalidate();
      expect(snapshot.files()).toContain('new-file.txt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
