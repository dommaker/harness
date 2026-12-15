# ADR-0046: trace v2 与治理统计基线——五轴落盘、读取侧 v1 兼容、退休反证与可查询基线

- 日期：2026-12-13
- 状态：已接受
- 影响版本：6.0.0（与 ADR-0044/0045 同 major；纯新增字段 + 统计口径修正，旧字段与 v1 行读取兼容）
- 关联：`docs/2026-12-12-rewrite-architecture-and-studio-impact.md`（§8.5 治理统计误判、§8.13 Go/No-Go 指标）；ADR-0044（五轴事实语义、trace 双轨收口）；ADR-0045（观察代际、命令执行策略）；ADR-0043（知识写锁——本 ADR 不重复造其指标）

## 背景

架构评估 §8.5 预警：trace 覆盖完整化后若沿用旧诊断逻辑，「没查成」会被当成「不可评估」推动退休，系统性退役最需要补接线的规则。同时 §8.13 要求一批可查询的行为与性能基线（trace bytes/day、写入延迟、generation 推进、缓存命中、反激励信号）。本 ADR 裁决 trace 文件格式的 v2 演进与治理统计的基线口径。

## 决策

### 1. trace v2 行：五轴落盘 + 旧字段兼容 + runId/source 盖章

- 新 trace 行（`schemaVersion: 2`）携带五轴 `execution`/`finding`/`reasonCode`（与 `facts.ts` 的 `constraintResultToFact` 分组口径逐条一致）+ `runId`/`source`（RunFactory 注入，一次 run 一份）。分类映射：故障组 reasonCode → `failed`（finding 缺省）；skipped + not_run 组 → `not_run`；skipped + ConventionAbsent/无 reasonCode → `completed + not_applicable`；skipped + 其余 → `completed + unknown`；正常 → `completed + pass/fail`。
- **旧字段保留**（`constraintId`/`result`/`skipReason`/`operation` 等照旧写）：旧读取方（跨仓消费端点、历史脚本）在混合文件上行为不变。故障结果旧字段记 `'skip'` 带故障详情（落实 ADR-0044「trace 记 skip 带故障详情」的文本裁决——此前 crash 结果旧字段误记 `'fail'`，会污染旧读取方的失败率）。
- block 抛错发生在 recordTrace 之后（ADR-0044 执行中回调的既有不变量），异常路径已完成的 trace 全部落盘——本 ADR 以反证用例钉死（`trace-v2-emission.test.ts` 的 block 用例）。
- v2 行增 `changedFilesCount`（反激励信号，见决策 5）。

### 2. 读取侧 v1 兼容：normalizeTraceOutcome 统一归一

读取侧（usage-report / TraceAnalyzer / status）不直接读 `result`/`skip` 字段，一律经 `types/trace.ts` 的 `normalizeTraceOutcome()` 归一：

- v2 行（带 `execution`）原样采用（信任写入侧不变量）；
- v1 行按 `result + reasonCode` 映射：pass/fail 原样；故障组 → `failed`；not_run 组 → `not_run`；unknown 组 → `completed + unknown`；裸 skip/ConventionAbsent → `completed + not_applicable`；**词表外 reasonCode → unknown 兜底**（「没查成」不得误归「约定未采用」）。
- `traceSchemaVersion()` 口径：带 `schemaVersion: 2` 或 `execution` 字段归 v2，其余归 v1。混合文件的统计与基线由此得到同一套数字。

### 3. 治理统计分桶与退休反证

- `ConstraintUsageStats`/`TraceSummary` 分开统计 `notApplicable`/`unknown`/`notRun`/`failed`；`evaluated` 分母 = **pass + fail + unknown**——`not_applicable`（约定未采用，无对象可评）、`not_run`、`failed` 与历史裸 skip 都不进分母。v1 纯数据上 `evaluated`/`skipCount`/`passRate`/`failRate` 与旧口径逐条等价（行为兼容）。
- **退休反证**：`unknown`/`failed`/`not_run` 的约束进 `integrationHealth`（修复接线归属面，带 reasonCode 分布），**永不产生 unevaluable 退役候选**——全 not_applicable/历史裸 skip 才维持 unevaluable（v1 全 skip 文件行为不变）。`unknown`/`failed` 只在此排除 unevaluable：有评估数据支撑的高噪/零拦截诊断不因此被屏蔽（接线修好后规则仍接受治理统计审判；review 回修——旧实现曾整体 `continue` 永久屏蔽后两类候选）。
- `zero_trigger` 口径不变（`total === 0`）：trigger 未命中不制造 N/A 记录，N/A 行不会污染零触发诊断。
- 新旧基线按 `schemaVersion`（v1/v2）与 `source` 分开统计（`traceBaselines` / `schemaVersionBaseline` / `sourceBaseline`），无 source 字段的历史行归 `unknown` 源。

### 4. 可查询基线与采集缺口（不伪造 0）

查询面（`constraints report --json-output` / `--export` / `status` / `report`）提供机器可读基线：

- **真实可测**：五轴分类计数、evaluated 分母、trace 字节（读侧 statSync）、generation 推进（`report` 的 `run.generationAdvances`，本 run `snapshot().generation()` 真值；无副作用 = 0 是真值）、trace 写入延迟（`TraceCollector.getWriteStats()`：writes/totalMs/avgMs/maxMs，进程内累计真值）。
- **明确缺口（absent，不得伪造 0）**：缓存命中率——快照代际当前没有 hit/miss 计数器，`report.run.cacheHitRate` 给字符串 `'unknown'`；写入延迟对 CLI 读侧进程 absent（`--export` 基线块 `uncollected.traceWriteLatencyMs = 'writer-process-only'`）；机器可读块以 `uncollected` 段明示。
- **知识写锁指标不重复造**：锁等待/stale 恢复/journal 恢复/rebuild 已由知识仓 `FileKnowledgeStore.getWriteStats()`（ADR-0043）提供，本 ADR 不在 monitoring 侧建第二套采集；消费方直接读 store 实例的该面。
- 性能基线以回归闸测试落盘（`trace-perf-baseline.test.ts`）：写入均值量级、汇总耗时上界、观察代际推进口径、单条 trace 体积锚点（bytes/day 估算的输入）。

### 5. 反激励信号采集形状与缺口

| 信号 | 状态 | 采集面 |
|---|---|---|
| `operation` 分布 | 已采集 | trace 行 `operation` 字段（既有） |
| `changedFiles=[]` 占比 | 已采集 | trace v2 `changedFilesCount`（接线时携带；显式空数组 = 0 是真值信号；未接线不携带） |
| 规则 disable/enable 率 | 已采集（CLI 面） | 治理事件 JSONL（`.harness/logs/governance-events.log`）：`constraints disable`/`reactivate` 成功落盘 `rule-disabled`/`rule-reactivated`；库层直调 core 函数不经 CLI 壳 = 已知缺口 |
| 政策 override | **只定形状，无生产者** | `OverrideGrantedEvent`（scope/expiresAt/reason）类型已定义；override 机制本身未上线，消费方不得把「文件里没 override 行」解读为「采集已上线受控」 |

治理事件是观测旁路：写失败不影响命令结果（主链不背观测的锅）。

## 非目标

- SARIF exporter、attestation（架构评估 Q6/Q7，等真实需求）；override 机制本体（另票）；缓存 hit/miss 计数器（有真实性能诉求时另票，先以 'unknown' 占位）；库层 disable/reactivate 的事件采集（CLI 壳口径已够当前观测）。

## 影响

- 新增：`types/governance-events.ts`（治理事件形状）；`monitoring/governance-events.ts`（record/read）；`types/trace.ts` 的 v2 字段、`normalizeTraceOutcome`/`traceSchemaVersion`/`TraceWriteStats`；usage-report 的 `IntegrationHealthEntry`/`TraceBaselines`；`constraints-report.ts` 的 `buildMachineBaseline`。
- 修改：`checker.ts`（recordTrace v2 + crashResult 旧字段改 'skip' + 未注册 reasonCode 判定放宽为 `/未注册/`）、`traces.ts`（getWriteStats）、`trace-analyzer.ts`（归一分桶）、`usage-report.ts`（分桶/集成健康/基线/退休反证）、`constraint-lifecycle.ts` 与 `pack-proposal.ts`（evaluated 口径改 pass+fail+unknown）、`status.ts`/`report.ts`/`constraints-report.ts`（基线输出面）。
- 包根公共面：无新增导出（ADR-0003 零扩张；治理事件经 monitoring barrel 仓内消费，`TraceCollector`/`TraceAnalyzer` 签名逐字不动）。
- 测试即契约：v1 兼容、v2 分源分版本、block 异常路径、退休反证、report 公式（evaluated 分母）、性能基线各 suite 落盘；既有 v1 用例全部保持绿色（行为兼容的反证）。
