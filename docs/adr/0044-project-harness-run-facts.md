# ADR-0044: ProjectHarness 统一事实层——五轴 CheckFact、ReasonCode 与入口装配收口

- 日期：2026-12-12
- 状态：已接受
- 影响版本：6.0.0（major bump：公共类型面新增 + 多处行为语义修正，breaking 清单见下）
- 关联：`docs/2026-12-12-rewrite-architecture-and-studio-impact.md`（架构评估提案，本 ADR 实现其 Phase 0/1/2 的约束核心部分）；ADR-0036（Gate/Checkpoint 分工不动）；ADR-0038（公共导出纪律：RunFactory 不进包根面）；ADR-0023（RunEnv 一次 run 一份）；ADR-0029（severity 显式模型）；ADR-0040（fail-fast 口径不变——本 ADR 未松动「损坏 ≠ 缺失」任何一条）；ADR-0041/0042/0043（编号已占，本 ADR 顺延——0043 为知识库原子写与锁恢复票）

## 背景

架构评估（2026-12-12）确认了最致命的技术债是**判定可信度分裂**：同一项目走 CLI、包根快捷函数、下游 HTTP、下游 MCP 可能拿到不同生效约束集；更危险的是「没查成」（证据未接线、变更清单缺失、只读未执行命令）被归一成 `satisfied: true`，汇总 `passed: true` 后在下游直接变成放行。跨领域一手规范核验（SARIF 2.1.0、GitHub Checks/Actions、Kubernetes Condition、XACML 3.0、LLVM、PostgreSQL）进一步澄清：成熟系统都把「工具是否跑成」「对象是否合规」「问题多严重」「政策如何处置」拆开，而不是压成一个布尔。

本 ADR 记录 Phase 0/1/2 约束核心的裁决与实施；知识库锁/原子写（Phase 4）与下游 Adapter/studio 接线由后续票处理。

## 决策

### 1. 一个 ProjectHarness Module、两个窄执行入口

`createProjectHarness(options)` 创建对外唯一约束执行 Module，公共 Interface 只有：

- `checkConstraints(request)`：执行 channel='gate' 的约束检查；
- `validateCheckpoints(request)`：执行 `.harness/checkpoints.yml`（或显式传入）的检查点，复用现有 `CheckpointValidator`（ADR-0036 分工不动，不合并执行循环）。

两个入口只返回五轴事实报告（`RunFactReport`/`CheckFact`），**核心不返回 `allowed`/`canProceed`**：政策决定（allow/warn/review/deny）由消费方 Adapter 按事实计算，业务放行留在下游编排方。Gate 暂留 CLI 内部，不进公共入口。

### 2. 五轴分离：核心只产前三轴 + 机器可读 ReasonCode

- **执行状态** `execution`：`not_run | completed | failed`（对齐 SARIF `invocation.executionSuccessful`、GitHub `status`）；
- **检查结果** `finding`：`pass | fail | not_applicable | unknown`，仅 `completed` 时存在（对齐 SARIF `result.kind`、K8s `Condition.status`）；
- **严重级别** `severity`：仅 `finding='fail'` 时携带（SARIF §3.27.10 对齐：非 fail 不带 level）；
- **原因码** `ReasonCode`（CamelCase，对齐 K8s `Condition.reason`）：
  - `ConventionAbsent`（约定未采用）→ not_applicable；
  - `EvidenceMissing` / `ChangedFilesNotWired` / `MtimeTie`（证据缺失/变更清单未接线/同刻未知）→ unknown；
  - `ReadOnlyPolicy` / `FailFastStopped` → not_run；
  - `CheckerException` / `ConfigInvalid` / `CheckerUnregistered` → failed（工具/配置故障）。

合法组合不变量：`execution !== 'completed'` 时 `finding` 必须缺省；`finding='unknown'` 或 required 项 `failed`/`not_run` 时永不产生放行结论。`evaluationComplete` 的口径：**required 项 `failed`/`unknown`/`not_run` 时为 false；已知 fail（查实违规）不影响**——查实的违规是完整评估的结论，不是评估不完整。trigger 未命中的规则不生成 item，也不进任何 evaluated 统计（`zero_trigger` 诊断不被 N/A 污染）。

### 3. Phase 0 最小语义修复（假绿链逐环拆除）

- **包根快捷函数缺省加载 merged config**：`checkConstraints`/`collectConstraints` 未传 `customConfig` 时走 `getMergedConstraintsConfig` 同一链路（preset/config.yml 禁用/应用层约束），不再退化为裸 `CONSTRAINTS`——README「外部消费者全部走生效集」的声称自此成立。
- **required unknown 不得 `passed=true`**：error 级 skip 且 `reasonCode` 非 `ConventionAbsent`（unknown/not_run 组）时 `result.passed=false`；`ConventionAbsent`（约定未采用）维持不阻断、不算未评估失败。CLI `harness check` 对「error 级没查成」返回 `kind:'fail'` 并明示「不产出『已检查』结论」（read-only 策略跳过的既有 `skip` 语义不动）。
- **`constraints report` 的 `passed` 只数真正评估且满足的条数**：skipped（无论 not_applicable 还是没查成）与故障结果都不计通过。
- **trace 双轨收口为执行中回调**：包根 `options.onTrace` 经构造注入挂在 per-check 循环内——block 模式抛 `ConstraintViolationError` 时已完成的检查回调全部保留（旧事后遍历实现异常路径整批丢失）。
- **checker 崩溃与对象违规分离**：`runAllConstraints` 对每条检查隔离 try/catch——checker 抛错/注册表闭环错收成 `reasonCode`（故障组）+ `error` 的故障结果（`satisfied=false` 但不 throw `ConstraintViolationError`），trace 记 `skip` 带故障详情（不进 pass/fail 率分母）；同 run 其余检查照常执行，异常不向上传播。`check()` 单条入口的注册表闭环抛错契约不变。

### 4. RunFactory 统一装配（内部件，收口入口装配分叉）

内部 `RunFactory`（`core/run-facts/run-factory.ts`）统一构造：merged config（经 RunEnv 取，ADR-0023 决策 2）、`GitEvidence`、`RunEnv`、command policy（副作用授权）、trace 记录器（注入，缺省 no-op）、`runId`、`policyHash`（生效配置 SHA-256）。CLI check/validate/report、包根快捷函数、`ProjectHarness` 全部经同一装配链——「走 CLI 和走库函数不是同一套执法集」由构造消除。

边界纪律（ADR-0038 沿用）：**RunFactory 不进包根公共面**（包根 barrel 与 `core/run-facts` barrel 均不导出）；core 不 value-import monitoring（`TraceCollector` 构造仍只在 bootstrap/——新增 `createTraceRecorder(projectPath)` 为 CLI 注入收集器的唯一取点）；RunFactory 不依赖 CLI。

### 5. catalog / executable 双逻辑视图

`readConstraintCatalog(target)`：登记名册全量视图——gate/workflow/discipline 分桶，保留名册差异（治理/进化盘面消费；只读 executable 会让 discipline 从进化视野消失）。`getExecutablePolicy(target)`：仅 gate 通道可执行策略 + merged 诊断（执行面消费；只读 catalog 会把登记条目误算为已自动阻断）。两视图都是 `ProjectConfigLoader` 上的薄逻辑层，下游不再各自解析 YAML 猜字段；`policyHash` 与 RunFactory 同口径。

## 实施面

新增：`src/types/run-facts.ts`（五轴类型 + 词表 + `summarizeRunFacts`）；`src/core/run-facts/`（`facts.ts` 映射、`run-factory.ts`、`constraint-run.ts`、`checkpoint-run.ts`、`project-harness.ts`、`views.ts` + 显式 barrel）。包根新增导出：`createProjectHarness`、`readConstraintCatalog`、`getExecutablePolicy` 及配套类型（`ProjectHarness`、`CheckConstraintsRequest`、`ValidateCheckpointsRequest`、`ProjectHarnessOptions`、`ConstraintCatalog`、`ConstraintCatalogEntry`、`ExecutablePolicy`、`CheckFact`、`RunFactReport`、`ExecutionState`、`FindingKind`、`ReasonCode`）。`ConstraintResult` 新增可选 `reasonCode`/`error`；`CheckSkip`/`NormalizedOutcome` 新增可选 `reasonCode`。检查点默认文件常量正本移至 `core/run-facts/checkpoint-run.ts`（`DEFAULT_CHECKPOINTS_FILE`），cli `scaffold-templates.ts` re-export 保持既有导入面。

## 影响

- **breaking（6.0.0）**：① 包根快捷函数缺省生效集从裸内置集变为项目 merged config——依赖「裸集」行为的调用方语义变化；② `passed` 语义收紧（required unknown/not_run 不再为 true；report `passed` 只数真 pass）；③ `runAllConstraints` 不再让 checker 异常穿透（故障进结果面）；④ 公共类型面新增（见上，纯新增不删旧）。
- **测试即契约的语义变更**（已逐条更新并保留反证）：`input-contract`（git 取证失败 → `passed=false` + `reasonCode`）、`check-outcome`/`no-test-simplification`（skip 形状带 `reasonCode`）；`unique-assembly` 装配点白名单演进为「bootstrap 组合根面 + run-facts 执行面」两个站点；`public-exports`/`public-type-surface` 清单同步。
- **明确的非目标**：知识库锁/原子写/rebuild（Phase 4，另一票）；checkpoint command handler 内部实现（本 ADR 只统一装配与加载，13 族 handler 语义逐字不动）；下游 HTTP/MCP/studio Adapter（Phase 2 shadow 对比的接线方）；SARIF exporter（等真实消费方，Q6）；观察代际缓存失效（Phase 3）。

## 回滚原则（沿用架构评估 §10.2）

可以回滚 enforcement（如某类 unknown 的阻断降级），不得回滚事实报告为假绿：任何情况下不允许把 `unknown` 改回 `satisfied: true`/`passed: true`。需要放行一律走显式政策 override，且 override 只改政策放行、不改写原始检查事实。
