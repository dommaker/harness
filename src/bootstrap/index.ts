/**
 * Bootstrap 模块
 *
 * ADR-0027（#170）起本层只剩 `bootstrap.ts` 一个面：通用 hook 管线
 * （registry / pipeline / config / types 四文件）双仓零生产消费者，整体删除。
 * 目录原名 hooks/ 沿用历史，ADR-0041 Phase 3 正名 bootstrap/——职责是
 * harness 运行环境的组合根。
 */

export { bootstrapHarness, bootstrapHarnessSync, assembleConstraintChecker, createTraceRecorder } from './bootstrap';
export type { HarnessBootstrap } from './bootstrap';
