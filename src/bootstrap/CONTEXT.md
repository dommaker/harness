# bootstrap/

## 职责
Harness 运行环境的组合根：装配约束检查器、会话管理器与 trace 记录器，并加载项目配置。目录原名 `hooks/`，ADR-0041 Phase 3 正名 `bootstrap/`。原通用 hook 管线已随 ADR-0027 删除。

## 核心导出
- `bootstrapHarness` — 异步公共入口，直接复用同步实现；同步配置错误表现为 Promise rejection
- `bootstrapHarnessSync` — 实际装配点：读取并合并项目配置，构造 checker、SessionManager 和锚定项目根的 TraceCollector
- `createTraceRecorder` — CLI check/report 注入运行链的 trace 收集器构造口；`new TraceCollector` 只出现在 bootstrap/ 与 monitoring/
- `HarnessBootstrap`（type）— 返回 `{ checker, sessions, projectPath, mergedConstraints }`，形状由 `__tests__/bootstrap.test.ts` 冻结

## 依赖关系
- 向下依赖：`core/constraints/checker`、`core/project-config-loader`、`context/session-manager`、`monitoring/traces`；类型来自 `src/types/project-config`
- 包根只导出两个 bootstrap 入口与 `HarnessBootstrap`；`createTraceRecorder` 是仓内 CLI 接线口

## 约定
- 唯一参数是可选 `projectPath`，缺省 `process.cwd()`；两个公开入口返回形状一致
- 组合根只做装配不做判定，合并配置原样透出
- provider 的 PreToolUse 执法入口是 `src/pretool-use-hook.ts`，与本目录无关

## 注意事项
- 无 unload/dispose：SessionManager 与 TraceCollector 随进程生命周期
- 原 hook 管线删除属公共面 breaking；负钉与公共面清单位于 `src/__tests__/public-exports.test.ts`、`public-type-surface.test.ts`
