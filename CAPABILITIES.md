# Harness Capabilities

## CLI Commands (20)
check, validate, passes-gate, init, report, status, spec, acceptance, performance, security, contract, review, command, sync-docs, knowledge, sdd, failure, release, constraints, spec-baseline-check

约束治理子命令挂在 `constraints` 下：`constraints report`（使用统计 + 退役候选诊断 + 配置健康，`--export` 脱敏 markdown）、`constraints retire`（交互选择 + 人确认退役；带 id 直达需显式 `--yes`（#24 人确认闸门），无 `--yes` 报错 + 非零退出码且不落盘；写 config.yml retired 元数据 + KnowledgeStore 沉淀，可回滚。ADR-0029：custom 纯文本约束与注入段同步已随文本注入层关停一并退役）、`constraints disable`（裸禁用：config.yml `enabled:false` 无墓碑无沉淀（harness#190），直达需 `--yes`，幂等，写后验证生效集缩小、失败回滚）。

命令注册表（H5）：`COMMAND_DEFINITIONS`（非门禁命令）+ `GATE_DEFINITIONS.cli`（6 门禁命令）是命令形状单一来源，两者形状同为 `CommandDefinition`（ADR-0007），bin/harness.js 单引擎单循环注册表驱动生成（无手写命令块，R6）；实现引用 module+export per-command 懒加载（O2，任一命令执行只加载该命令模块，--help/--version 零命令实现加载）。

## Quality Gates (6)
AcceptanceGate, CommandGate, ContractGate, PerformanceGate, ReviewGate, SecurityGate

统一 Gate 接口（G1，H4）：`Gate{id, evaluate(ctx)}` → `GateDecision` 三态 deny | abstain | ask；`GateResult` 保留为报告结构。定义↔实现闭环由 `src/gates/__tests__/definitions.test.ts` 断言（定义 id 双向对齐、CLI 实现引用可解析、Gate 接口形状）。6 个门禁 CLI 命令的判定一律穿过 `evaluate()`，`GateDecision → CommandResult` 的映射与失败措辞收在 `src/cli/gate-command.ts` 一处（架构评审候选1）。链执行器 `runGates` 已随 #199（ADR-0038「CLI 可达 ≠ 导出理由」）删除——链级无生产调用方，#115 复开点随之失效；聚合语义（deny 单调不可被下游改回 allow、ask 枚举预留 fail-closed = deny、决策浅冻结）正本在 `src/gates/CONTEXT.md`「决策契约」。Gate 类与 `create*` 工厂同轮收回内部（CLI 经实现文件直引，公共面不再导出）。checker-as-guard 接线点 `createCheckerGate(check)` 已随 ADR-0041 Phase 1 删除（双仓零消费者）。6 个门禁 CLI 命令由 `GATE_DEFINITIONS` 注册表驱动生成，命令名/别名/选项兼容。

## Constraint Model (severity 显式, ADR-0029)
- check (7)：severity 写死在定义上——errors (3) 违规阻断；warnings (4) 违规告警。channel='gate'（缺省）的约束必须带真实 checker，注册表闭环（ADR-0041 Phase 4：`Constraint.kind` 单值字段出清，通道判定走 `isGateConstraint`）。（ADR-0029：三层命名与 kind 二元模型废止，纯文本提示层（prompt 类 9 条 + promptInjection/injectPrompt/appliesTo 字段 + 注入段渲染/漂移校验）整体关停，文本规则由消费方手写治理段承接）
- skip 语义（ADR-0044 修订）：约定未采用（capability_sync/docs_freshness/context_doc_sync/governance_presence 存在性探测、context_files enabled-empty）→ `ConventionAbsent`（not_applicable：satisfied=true 不阻断、不计 pass/fail、不拉低 passed）；「没查成」（证据未接线/取证失败/同刻未知 → `ChangedFilesNotWired`/`EvidenceMissing`/`MtimeTie`，read-only 策略跳过 → `ReadOnlyPolicy`）→ **required（error 级）项不再保持 passed=true**（假绿修复），report 的 passed 只数真正评估且满足的条数。trace 记 result:'skip'，skipReason 随行；skip 恒带机器可读 reasonCode（旧裸 'skip' 形状归 ConventionAbsent）。checker 执行抛错/注册表闭环错不穿透：隔离为 `CheckerException`/`ConfigInvalid`/`CheckerUnregistered` 故障结果（satisfied=false + error，与对象违规的 message+evidence 分离），trace 记 skip 带故障详情不进 pass/fail 分母，同 run 其余检查照常
- 输入契约（harness#182）：checker 经 `needs{evidence}` 声明输入，编排层在 evaluate 前经 `findMissingInputs` 比对 `CheckEnv.evidenceAvailable`（git-evidence adapter 透出 memo 内的 ok 位：stagedDiffAvailable/changedFileNamesAvailable），缺输入统一降级为带原因的 skipped——「检查器失效 ≠ 对象合规」，不再对空 diff 假 pass；fail-open 保留但一律发声（catch 路径 = console.warn + pass+evidence 或带原因 skip，对齐 capability_sync 既有姿势）。ADR-0041 Phase 1：`needs.contextFlags` 比对与六个死证据标志字段（ConstraintContext 上从不被置位的 hasRootCauseInvestigation 等）整串删除——旧「flag 未接线无声 skip」面随之消失
- 判定证据语义（harness#119/ADR-0016）：checker 可回 `CheckDetail{pass, evidence}`（旧 `boolean | 'skip'` 形状仍接受），归一点唯一为 `normalizeCheckOutcome`；出口四个——`ConstraintResult.evidence`、`harness check` 的结论块与「💡 提示」块、trace `evidence`、error 级 `ConstraintViolationError.message`（error 级直接 throw，异常文案是其证据唯一外溢面）。分界看因果：**违规**=本次变更造成（进 pass/fail 分母）；**提示**=`pass:true`+evidence（与变更无因果的仓库级漂移，只露出、不拦）。`capability_sync` 的 Step 2 全量完备性属后者（降级后仓库级漏登无自动拦截点——CI/ship 的 `sync-docs --check` 跑在自补行的写入之后，缺口与候选修法见 ADR-0016「影响」）。
- checker 行为口径（harness#184/#185）：`no_hardcoded_credentials` fail 恒带「文件:行号 — 规则名」证据行，diff 路径与内容扫描同口径豁免模板/文档类文件（`.env.example`、`.md` 样例等），与 `security secrets`（gitleaks 全历史，ADR-0031）分工 = commit 时增量正则扫描 vs 全历史兜底；`no_test_simplification` 限定测试文件（`.test.`/`.spec.`/`__tests__`）判定、删增配对豁免（净删除才判，重命名/改断言不拦）、新增 `.skip(`/`.only(`/`xit(`/`xdescribe(` 判违规。

## Effective Constraints
getEffectiveConstraints(projectRoot)：全仓唯一生效集来源——内置 → preset 裁剪 → config.yml 禁用。check 与外部消费者全部消费它。lintEffectiveConfig 提供 unknownIds 诊断。

## Run Facts / ProjectHarness (ADR-0044)
`createProjectHarness(options)`：对外唯一约束执行 Module，公共 Interface 只有 `checkConstraints(request)` 与 `validateCheckpoints(request)` 两个执行入口，只返回五轴事实报告（`RunFactReport`/`CheckFact` = execution/finding/severity + ReasonCode；核心不报 allowed/canProceed——政策决定属消费方 Adapter）。内部 RunFactory 统一装配 merged config/GitEvidence/RunEnv/command policy/trace/runId/policyHash（不进包根公共面、不依赖 CLI、不 value-import monitoring）；CLI check/validate/report 与包根快捷函数同链。`validateCheckpoints` 复用 CheckpointValidator，支持显式 checkpoints 与默认 `.harness/checkpoints.yml`。`readConstraintCatalog`（gate/workflow/discipline 登记名册全量）与 `getExecutablePolicy`（仅 gate 通道可执行策略）双逻辑视图。skip 机器可读分类：ConventionAbsent→not_applicable（不阻断），证据缺失/未接线/同刻→unknown（required 不保持 passed=true），read-only→not_run；checker 崩溃隔离为 failed 事实（与对象违规分离）

## Constraint Usage Report
buildConstraintsUsageReport：check 约束统计表（ADR-0046 五轴分列 total/pass/fail/not_applicable/unknown/not_run/failed + evaluated 分母 = pass+fail+unknown、fail 率、首末触发）、四类退役候选诊断（零触发/零拦截/不可评估/高噪——**退休反证：unknown/failed/not_run 永不产生 unevaluable 候选**，进集成健康面）、trace 基线（按 schemaVersion v1/v2 与 source 分开 + 真实字节）；report 与 retire 共用此数据层，只读。

## Trace & Governance Baseline (ADR-0046)
trace v2 行（schemaVersion=2）：五轴 execution/finding/reasonCode + runId/source + changedFilesCount（反激励信号），旧字段保留兼容；读取侧 normalizeTraceOutcome 统一归一（v1 行按 result+reasonCode 映射，裸 skip→not_applicable，词表外 reasonCode→unknown 兜底），混合文件一套数字。机器可读基线面：`constraints report --json-output`/`--export`（内嵌 harness-constraints-baseline/v1 JSON 块）/`status`/`report`（run 段：generationAdvances 真值、cacheHitRate='unknown' 缺口明示）；trace 写入延迟 = 写进程内 TraceCollector.getWriteStats()，读侧 absent 不伪造 0；知识写锁指标由 KnowledgeStore.getWriteStats() 提供（ADR-0043），不重复采集。治理事件 JSONL（`.harness/logs/governance-events.log`）：disable/reactivate 落盘 rule-disabled/rule-reactivated；override-granted 只定形状无生产者（缺口明示，不得声称已上线受控）。

## Monitoring
TraceCollector, TraceAnalyzer

## Knowledge Infrastructure
KnowledgeStore, KnowledgeLifecycle (per-mode: rule/reference/context/signal), KnowledgeIngest, KnowledgeQuery (queryByMode, consume), KnowledgeAudit (7-dimension quality audit, 健康面唯一正本——ADR-0041 Phase 4：KnowledgeLinter / KnowledgeHealthScorer / ReferenceTracker 已删), KnowledgeIndexGenerator (single-file grep index, 76-96% output reduction), SDDIndexGenerator (scans docs/sdd/*/requirement.md, generates docs/sdd/_index.md)

## Agent Infrastructure
AgentLifecycle (idle→running→completed/failed)

## Governance
GovernanceExecutor (doc-code-config drift detection, detect-only)

## Doc Freshness
FreshnessRunner (config-driven doc freshness checking: changelog_version, context_docs, doc_dir_check, doc_regex_count), FreshnessAutoFix (regex count auto-fix)

## Release Integrity
verifyReleaseArtifacts / getCriticalArtifacts（#75 N4 收编）：关键发布物清单 = package.json 声明面（main/exports/bin）运行时推导 + 运行时 extras（bin 引导定义表）随源码维护；pkgRoot 缺省自动解析本包根，外部消费者零参数即自检已安装的 harness。挂载点：release 命令第 4 步、下游消费方发布流 dist 校验配套

## Runtime Bootstrap
`bootstrapHarness` / `bootstrapHarnessSync` / `HarnessBootstrap`（type）：运行环境组合根，一次调用装配 `ConstraintChecker` + `TraceCollector`（锚 projectPath，harness#88/#139）+ `SessionManager`，并加载 `.harness/config.yml` 产出 `mergedConstraints`。原 `## Hooks` 段的通用管线面（`HookRegistry` / `HookPipeline` / `assertHookRegistryClosed` / `toErrorStrategy` 四值符号 + 八类型）双仓零生产消费者，已随 ADR-0027 整体删除（#170）。

## Templates
node-api, python-api, nextjs-app
