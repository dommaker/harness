# monitoring/

## 职责
运行时监控：Execution Trace（收集/分析）。

## 核心导出
- `TraceCollector` — 执行追踪收集（append-only JSONL，`.harness/logs/traces.log`）。读入口三个：`readReport(filter?)` 报告入口（返回 `{ traces, skippedLines }`，harness#100）、`read()` 兼容包装（#82 裁决 4 冻结的签名，丢计数）、`getStats()` 文件级统计（`{ fileExists, fileSize, totalLines, oldestTrace?, newestTrace? }`，harness#114 起经 `readJsonlEnds` 只 parse 两端；坏行并进 `totalLines` 的原始行数口径，要单列坏行数用 `readReport()`）。新行形状（ADR-0046）：写侧产 v2 行——`schemaVersion: 2` + `runId`/`source`（RunFactory 注入的运行元数据）+ 五轴 `execution`/`finding`/`reasonCode`，v1 旧字段（`constraintId`/`result`/`skipReason` 等）照旧携带兼容旧读取方；故障结果旧字段记 `'skip'` 带故障详情（ADR-0044 口径）。`getWriteStats()`（ADR-0046）逐条累计真实写入延迟 `{ writes, totalMs, avgMs, maxMs }`——**进程内面**：CLI 读侧（status/constraints report）是新进程拿不到它是真实采集边界（absent，不是 0），基线面只消费文件字节 `traceBytes`（读侧 statSync 真实可得）
- `recordGovernanceEvent` / `readGovernanceEvents`（ADR-0046）— 治理事件 JSONL（`.harness/logs/governance-events.log`）：反激励信号采集面。`rule-disabled`/`rule-reactivated` 由 constraints disable/reactivate 命令落盘；`override-granted` **只定形状无生产者**（政策 override 机制未上线，缺口明示）；`changedFiles=[]` 占比经 trace v2 字段 `changedFilesCount` 采集（接线时携带，0 是真值信号），`operation` 经 trace 行 `operation` 字段——四项反激励信号里三项已采集、override 是形状级缺口
- `pruneTraceLogs(target, { maxAgeDays })` — traces 轮转备份清理库入口，与 `TraceCollector.cleanupOldFiles` 共用实现；默认删除超龄 30 天的对应时间戳轮转备份，保留当前 trace 文件、failure 当前/轮转日志与其他无关文件，自定义 `traceFile` 与 `rotateTimestamped` 一致按第一个 `.log` 插入点匹配（含多重 `.log` 文件名），返回实际删除数。缺目录 no-op 返回 0 且不创建目录；经包根公开（#216 恢复），消费方不再手删 `.harness/logs/` 文件
- `TraceAnalyzer` — 追踪统计分析 + 异常检测。`analyzeRecentReport(hours)` 带坏行数。**ADR-0020**：`summarize`/`detectAnomalies` 的判定本体是 trace-analyzer.ts 的模块级纯函数 `summarizeTraces(traces)` / `detectTraceAnomalies(summaries, config?)`（阈值经参数传入，不再是实例状态），类壳只转发——类壳是跨仓消费方的运行时消费面（`new TraceAnalyzer(c)` + `analyzeRecentReport`/`detectAnomalies`，签名逐字不动），已持有数据的消费端直调纯函数。统计口径（ADR-0046）：行先经 `types/trace.ts` 的 `normalizeTraceOutcome()` 归一到五轴（v1 行按 result+reasonCode 映射，裸 skip→not_applicable，词表外 reasonCode→unknown 兜底），`summarizeTraces` 出 `notApplicableCount`/`unknownCount`/`notRunCount`/`failedCount`/`evaluatedChecks`（分母 = pass+fail+unknown，not_run/not_applicable/failed 不进）与 `schemaVersionBaseline`/`sourceBaseline`；v1 纯数据与旧口径逐条等价（skipCount、passRate/failRate 不变）。两函数**不进包根导出**（ADR-0003 零扩张），仓内经相对 import；`normalizeTraceOutcome`/`traceSchemaVersion`/`TraceWriteStats` 类型住 `types/trace.ts`（v2 字段与归一函数的类型正本，随 ExecutionTrace 同面板管理）

## 依赖关系
- 依赖 `src/types/trace` ExecutionTrace 类型、`src/utils/`（jsonl 等），并对 `src/core/constraints/run-env` 有 type-only 依赖；对 `src/context/` 零依赖
- 消费者：`src/cli/commands/{check,report}` 与 `src/bootstrap/bootstrap`——组合根**锚根构造**收集器 `new TraceCollector({ projectPath })` 并注入 `ConstraintChecker` 构造参数（harness#88 接线，#139 收根）；`status` 按 projectPath 直读读链正本后**直调模块级纯函数**，不构造 collector/类壳（ADR-0020：collector 构造函数的 mkdir 副作用就此退出该路径）
- core 不再依赖本模块（方向由 eslint no-restricted-imports 锁死，`src/__tests__/layering.test.ts` 守卫）

## 约定
- Trace 文件存储在 .harness/ 目录（不提交）
- **落点锚在 projectPath 上，不锚 cwd（harness#139，#95 约定的 trace 侧）**：`DEFAULT_TRACE_FILE` 是**项目相对片段**、不是可直接打开的路径，`TraceCollector` 构造收可选 `projectPath`——给了则缺省/相对的 `traceFile` 一律 `path.resolve(projectPath, …)`，没给则保持 cwd 解析。写侧锚根与读侧（`status`/`constraints report` 按 projectPath 直读 jsonl 正本）必须同锚，否则从别处带 `--project-path` 跑一次 check 就是「评估真跑了 B、trace 写进 A」的假绿。可检面：`__tests__/trace-file-anchoring.test.ts`（两态落点 + 读侧同锚）、`src/cli/commands/__tests__/project-path-anchoring.test.ts` 站点 3（命令面写-读闭环）、`src/cli/commands/__tests__/project-path-convention.test.ts` 闸 3（`xxxPath|File|Log` 相对默认值冻结，含常量引用臂）。原 cwd 锚定的 `getTraceCollector()`/`configureTraceCollector()` 单例出口已删除（ADR-0038）——要落指定项目一律 `new TraceCollector({ projectPath })`
- 追加写入，单行 JSON，自动滚动
- 零 Token 成本：不调用 LLM
- **凡以 `skip` 策略读 JSONL，坏行计数必须到达该消费面的用户可见输出，或在该调用点显式记名豁免并写明理由（harness#100）**——静默吞掉「数据不全」不是一种可选项。承载方式纯增量：新报告入口带计数，旧入口退化为丢计数的薄包装（兼容约束），不另立第二份计数概念、不把 `JsonlReadResult` 提升进包根（ADR-0003）
  - 机器可检：`src/utils/__tests__/jsonl-skip-disposition.test.ts` 三道闸——每个 `readJsonl` 调用点必须判得出策略（判不出即形状逃逸，失败）、skip 读点集合冻结（新增未声明即失败，站点消失却不删条目也失败）、每个读点上方 6 行内有 `计数去向：` 声明且邻居声明不得顶替
  - 三类去向（逐条对得上代码）：**报告体内部的降级位**随报告体走 stdout——`constraints report` 的坏行提示紧挨既有的 `traceFileExists` 说明；**不挤动既有输出的诊断告知**走 stderr——`status`（`logError`，stdout 的 `记录数` 口径与字节不变）、`failure list`（#96 定稿的 `console.error`）、`constraints retire`（交互与 `--yes` 直达两条路径各自告知）；**结构化面用字段**——`constraints report --json-output` 的 `skippedLines`、`--export` markdown 的警示行、跨仓消费端点的响应体）

## 注意事项
- 追踪数据供 `harness constraints report` 统计与退役候选诊断消费（观测用途，不做自动降级）
- **坏行计数是文件级口径**：`tail`/`head` 截断与时间窗过滤都发生在 parse 之前/之上，坏行既没有 timestamp 也没有 constraintId 可归窗，因此 `readReport()`/`analyzeRecentReport()` 返回的 `skippedLines` 不受过滤影响。消费方**无法**用「原始行数 − 统计条数」反推（两者分不开被窗过滤掉的合法行与损坏行），必须读 harness 透传的计数（#100 写死这条）
