# ADR-0045: Phase 3 副作用授权与观察代际——命令执行经统一策略、快照按代际失效、工具故障与对象失败分离

- 日期：2026-12-13
- 状态：已接受
- 影响版本：6.0.0（与 ADR-0044 同 major：本 ADR 是 ADR-0044 实施清单中明示的 Phase 3「收紧副作用授权与快照代际」，架构评估文档 §10.1 第 4 步；行为语义修正见下）
- 关联：架构评估 `docs/2026-12-12-rewrite-architecture-and-studio-impact.md`（§5.5 快照代际反例、§8.7 观察代际与性能、§11 验收「副作用后读到新数据」「拒绝授权零执行」）；ADR-0044（RunFactory 统一装配，本 ADR 收紧其命令策略与快照语义）；ADR-0023（运行级观察面——**本 ADR 是对其快照语义的后续修正**，见决策 1）；ADR-0036（Gate/Checkpoint 分工不动）；ADR-0040（fail-fast 口径不变）

## 背景

ADR-0044 落地后仍留三个 Phase 3 口径问题：

1. **快照缓存跨副作用不失效**（架构评估 §5.5 的反例）：ProjectSnapshot 的文件清单与内容缓存「本 run 一份、跑完即弃」，但 run 中途的命令副作用（前序 exec 约束/检查点命令创建或修改文件）不会使缓存失效——后序 file-exists / regex-scan 读到旧快照，把「命令已生成产物」误判为缺失。ADR-0023 的原始口径「run 中途落盘的文件不进本枚快照」在纯只读 run 内成立，在带副作用的运行里就是正确性缺陷。
2. **检查点命令族绕过统一策略**：command_success / command_output / 带 command 的 output_contains/output_not_contains/output_matches 各自 `spawn`/`execAsync`，不经 CommandExecutionPolicy——执行注入缝（测试替身）拦不住它们，RunFactory 每次 run 实际造出两份策略（`run.commandPolicy` 与 `makeChecker` 里另造一份），「约束 exec 与检查点共用同一授权」不成立。
3. **工具故障与对象失败不分**：命令 spawn 启动失败、超时被杀与普通「命令跑了但结果不符合预期」同被译成 `passed:false`，事实层只能映射 completed + fail——工具故障（executionSuccessful=false 应拉低）被当成查实违规，消费方无法区分「检查没跑成」与「查了不合规」。

## 决策

### 1. ProjectSnapshot 增加观察代际与 invalidate（对 ADR-0023 快照语义的后续修正）

- `ProjectSnapshot` 新增 `generation()`（0 起）与 `invalidate()`：副作用后经 `invalidate()` 清空**文件清单与内容缓存**并推进代际；**diff 解析缓存保留**（绑定 run 初 staged diff，与文件副作用无关）。
- 失效策略取 LLVM PreservedAnalyses 式保守失效（架构评估 §9.4 最小采用集）：不区分命令实际碰了哪些文件，凡真实命令完成即整代际失效；先保守正确，再按真实读写依赖做精细失效（§8.7 的优化序，不进本 ADR）。
- **RunEnv 只读公共契约不扩**：`snapshot?()` 仍可选，新成员随 `ProjectSnapshot` 类型自动可得，不新增包根导出（ADR-0038 导出纪律不动）。

### 2. RunFactory 每次 run 构造唯一 command policy，约束 exec 与检查点全部共用

- `startRun` 只造一枚策略：`makeChecker` 第二参直接吃 `run.commandPolicy`，删除 makeChecker 内另造一份的旧实现。
- 策略新增内部钩子 `onExecuted`（`createCommandExecutionPolicy` 选项，实现细节不进公共接口文档面）：**任一执行口真实完成后**回调，RunFactory 据此 `runEnv.snapshot?.()?.invalidate()` 推进观察代际。read-only/拒绝授权零执行，回调不触发、代际不推进。
- `policyHash` 纳入执行授权面：`readOnly` 标志 + 执行注入缝有无（`executeInjected`）。只读与可执行两种执法政策不再同哈希；`computePolicyHash` 导出为 run-factory/views 共用的唯一口径（逻辑视图按缺省执行口径计算）。

### 3. 检查点命令族全部经 CommandExecutionPolicy，不得各自 spawn/execAsync 绕过

- `command_success` 走策略新增**内部执行口** `runForExitCode`：退出码判定 + 合并流末 4KiB 尾段输出契约逐字保留（回归钉：2MiB 输出的成功命令必须判通过，不被输出体量左右）；真实实现 `runShellCommandForExitCode` 住策略模块（tail 保留语义与旧 handler 内实现同源），缺省超时 5 分钟（此前 command_success 无超时、挂死即挂死，属失控保护补口，`config.timeout` 可覆盖），超时整组 SIGKILL。
- `command_output` 与带 command 的 `output_contains/output_not_contains/output_matches` 经策略 `execute` 口取 stdout。语义延续旧 execAsync 口径：**非零退出照旧普通失败**（message 保持「命令执行失败」，completed + fail），stdout 改走策略的 8KiB 流截断保护面（超出记 truncated 标记，此前 1MiB maxBuffer 撞线即杀进程的病灶顺带消除）。
- `json_path` 不执行 command 的现状边界不动（不纳入、不跳过）。

### 4. 工具故障与对象失败分离：CheckResult.toolFailed + ReasonCode 扩容

- `CheckResult` 新增可选 `toolFailed` + `reasonCode`（`CommandSpawnFailed` / `CommandTimedOut`，词表归 `types/run-facts.ts`，入 FAILURE 组）：spawn 启动失败、超时被杀等**执行通道故障**置位；非零退出等对象检查失败**不得置位**（不让普通失败误标工具故障）。
- 事实层映射：`toolFailed` → `execution='failed'`（finding 缺省，`executionSuccessful=false`、`evaluationComplete=false`）；普通 fail 仍 `completed + fail`（不影响 executionSuccessful）。read-only 三态 skipped → `not_run + ReadOnlyPolicy` 的 ADR-0044 口径不动；旧 CLI `kind:'skip'` 兼容不动。
- 旧形状 `CheckpointResult` 聚合口径不动：工具故障计入失败（fail-closed），validate CLI 按既有失败分支打印（红 `❌` + 明细 + kind:fail）。

## 理由

- **保守失效的正确性优先级**（§8.7）：先保证「副作用后必读到新数据」，再谈命中率与 p95；代际推进次数/命中率留待运行基线观察。
- **一个执行缝**：注入 `execute` 替身此前拦不住检查点命令族，「read-only 零执行」的测试证明对 command_success 实际无效。收口后一个替身覆盖全部命令执行口；`runForExitCode` 在注入时由替身回流流近似合成 tail（4KiB 字节级末段契约由真实路径保证，替身只服务测试）。
- **故障分层对齐 SARIF**：工具执行成败属于 invocation 层（executionSuccessful），不属于 result 层——这与 ADR-0044 的 CheckerException/ConfigInvalid 分组同一逻辑，只是把同一原则补到检查点命令族。

## 实施面

- 类型：`types/command-execution-policy.ts` 增 `CommandExitResult` + `CommandExecutionPolicy.runForExitCode`；`types/checkpoint.ts` 的 `CheckResult` 增 `toolFailed`/`reasonCode`（`CheckpointToolFailureCode`）；`types/run-facts.ts` 的 `ReasonCode` 增 `CommandSpawnFailed`/`CommandTimedOut`（FAILURE_REASON_CODES 同步）。
- 实现：`core/constraints/project-snapshot.ts`（generation/invalidate）；`core/command-execution-policy.ts`（`runShellCommandForExitCode`、`onExecuted`、内部口注入路径）；`core/run-facts/run-factory.ts`（唯一策略共用 + 代际接线 + policyHash 授权面）；`core/validators/check-handlers/{command,output}.ts`（经策略执行 + toolFailed 分流）；`core/run-facts/facts.ts`（checkpoint 映射 toolFailed 分支）；`core/run-facts/views.ts` 改共用 `computePolicyHash`。
- 测试：`command-execution-policy.test.ts`（内部口契约：退出码/4KiB 末段/超时/注入替身/onExecuted 计数）；`project-snapshot.test.ts`（代际推进/清单与内容失效/diff 保留/无失效时缓存依旧）；`run-factory.test.ts`（policyHash 授权面、代际推进与零执行不推进）；`checkpoint-run.test.ts`（经策略执行、非零退出普通 fail、spawnError/超时工具故障、checkpoint 内副作用端到端）；新增 `side-effect-invalidation.test.ts`（约束侧端到端：exec 创建/修改文件后 file-exists/regex-scan 读到新内容、read-only 零执行零推进）；存量 InlinePolicy 结构化字面量四处补 `runForExitCode` 成员（接口新增必然后果）。

## 影响

- **breaking（6.0.0，与 ADR-0044 同批）**：① `CommandExecutionPolicy` 接口新增必需成员 `runForExitCode`——外部结构化实现该接口的字面量需补成员；② checkpoint `command_output`/output_* 的 stdout 判定从 1MiB 缓冲改为 8KiB 流截断（截断标记随结果携带）；③ command_success 新增 5 分钟缺省超时（此前挂死命令永远挂死）；④ 工具故障从「普通失败」改为独立故障态（事实层 execution='failed'）。
- **明确的非目标**：studio/HTTP/MCP Adapter（消费方接线另票）；知识库锁/原子写（Phase 4，ADR-0043 票）；SARIF exporter（Q6）；Gate 相关面；快照精细失效（按真实读写依赖，留待性能基线后另行裁决）。
- 文档：`src/core/CONTEXT.md`（run-facts/command-execution-policy/validators/run-env 四条）、`src/cli/commands/CONTEXT.md`（共用策略条）同步；本 ADR 记录对 ADR-0023 快照语义的修正，ADR-0023 正文保持原样（ADR 不改历史）。

## 回滚原则（沿用架构评估 §10.2 与 ADR-0044）

可以回滚 enforcement（如工具故障在 CLI 的展示口径），不得回滚事实报告为假绿：不允许把 `toolFailed`（execution='failed'）改回 completed + fail 混淆工具故障与对象违规，不允许把 `unknown`/`not_run` 改回 `satisfied: true`。
