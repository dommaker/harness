# Harness Capabilities

## CLI Commands (20)
check, validate, passes-gate, init, report, status, spec, acceptance, performance, security, contract, review, command, sync-docs, knowledge, sdd, failure, release, constraints, spec-baseline-check

约束治理子命令挂在 `constraints` 下：`constraints report`（使用统计 + 退役候选诊断 + 配置健康，`--export` 脱敏 markdown）、`constraints retire`（交互选择 + 人确认退役；带 id 直达需显式 `--yes`（#24 人确认闸门），无 `--yes` 报错 + 非零退出码且不落盘；写 config.yml retired 元数据 + KnowledgeStore 沉淀，可回滚。ADR-0029：custom 纯文本约束与注入段同步已随文本注入层关停一并退役）、`constraints disable`（裸禁用：config.yml `enabled:false` 无墓碑无沉淀（harness#190），直达需 `--yes`，幂等，写后验证生效集缩小、失败回滚）。

命令注册表（H5）：`COMMAND_DEFINITIONS`（非门禁命令）+ `GATE_DEFINITIONS.cli`（6 门禁命令）是命令形状单一来源，两者形状同为 `CommandDefinition`（ADR-0007），bin/harness.js 单引擎单循环注册表驱动生成（无手写命令块，R6）；实现引用 module+export per-command 懒加载（O2，任一命令执行只加载该命令模块，--help/--version 零命令实现加载）。

## Quality Gates (6)
AcceptanceGate, CommandGate, ContractGate, PerformanceGate, ReviewGate, SecurityGate

六个门禁各自实现 `id` 与真实 `check()`/`scan()` 方法，`passed=false` 到 `CommandResult` 的映射与失败措辞收在 `src/cli/gate-command.ts` 一处；定义↔实现闭环由 `src/gates/__tests__/definitions.test.ts` 断言（定义 id 双向对齐、CLI 实现引用可解析、入口形状）。链执行器与没有生产消费者的决策包装均已删除；门禁类与工厂只供内部 CLI 直引，不从包根导出。6 个门禁 CLI 命令由 `GATE_DEFINITIONS` 注册表驱动生成，命令名/别名/选项兼容。

## Constraint Model (severity 显式, ADR-0029)
- check (7)：severity 写死在定义上——errors (3) 违规阻断；warnings (4) 违规告警。channel='gate'（缺省）的约束必须带真实 checker，注册表闭环（ADR-0041 Phase 4：`Constraint.kind` 单值字段出清，通道判定走 `isGateConstraint`）。（ADR-0029：三层命名与 kind 二元模型废止，纯文本提示层（prompt 类 9 条 + promptInjection/injectPrompt/appliesTo 字段 + 注入段渲染/漂移校验）整体关停，文本规则由消费方手写治理段承接）
- 未评估与故障语义（ADR-0044 + Phase 2 收窄）：内置 7 checker 与 3 模板返回 `CheckerOutcome` 判别联合。约定未采用（capability_sync/docs_freshness/context_doc_sync/governance_presence 存在性探测）→ `not_applicable` + `ConventionAbsent`（不阻断、不计 pass/fail、不拉低 passed）；「没查成」（证据未接线/取证失败/同刻未知 → `unknown` + `ChangedFilesNotWired`/`EvidenceMissing`/`MtimeTie`，exec read-only 由 runner 在 evaluate 前统一产出 `not_run` + `ReadOnlyPolicy`）→ **required（error 级）项不再保持 passed=true**（假绿修复），report 的 passed 只数 `finding='pass'`。trace 记 result:'skip'，skipReason 随行；skip 恒带机器可读 reasonCode。工具/配置/执行通道故障（`ConfigInvalid`（含 `docs_freshness` / `context_doc_sync` 的 `context_files` enabled-empty）、`CheckerUnregistered`、`CheckerException`、`CommandSpawnFailed`、`CommandTimedOut`）由带码 `ConstraintCheckFaultError` 或 runner 隔离为 `execution='failed'`（satisfied=false + error，与对象违规的 message+evidence 分离，不再借 skip 表达、不靠中文正则猜分类），trace 记 skip 带故障详情不进 pass/fail 分母，同 run 其余检查照常
- 输入契约（harness#182）：checker 经 `needs{evidence}` 声明输入，编排层在 evaluate 前经 `findMissingInputs` 比对 `CheckEnv.evidenceAvailable`（git-evidence adapter 透出 memo 内的 ok 位：stagedDiffAvailable/changedFileNamesAvailable），缺输入统一降级为 `unknown` + `EvidenceMissing`——「检查器失效 ≠ 对象合规」，不再对空 diff 假 pass；fail-open 保留但一律发声（catch 路径 = console.warn + pass+evidence 或 unknown，对齐 capability_sync 既有姿势）。ADR-0041 Phase 1：`needs.contextFlags` 比对与六个死证据标志字段（ConstraintContext 上从不被置位的 hasRootCauseInvestigation 等）整串删除——旧「flag 未接线无声 skip」面随之消失
- 判定证据语义（harness#119/ADR-0016 + Phase 2）：内置 checker 返回 `{ kind: 'pass' | 'fail', evidence: string[] }`；旧公共 SDK `CheckDetail{pass, evidence}` / `boolean | 'skip'` 标 `@deprecated` 兼容保留，归一点唯一为 `normalizeCheckOutcome`（包根导出清单不扩大）。出口四个——`CheckFact.evidence` / `ConstraintResult.evidence`、`harness check` 的结论块与「💡 提示」块、trace `evidence`、error 级 `ConstraintViolationError.message`（error 级直接 throw，异常文案是其证据唯一外溢面）。分界看因果：**违规**=本次变更造成（进 pass/fail 分母）；**提示**=pass+evidence（与变更无因果的仓库级漂移，只露出、不拦）。`capability_sync` 的 Step 2 全量完备性属后者（降级后仓库级漏登无自动拦截点——CI/ship 的 `sync-docs --check` 跑在自补行的写入之后，缺口与候选修法见 ADR-0016「影响」）。
- checker 行为口径（harness#184/#185）：`no_hardcoded_credentials` fail 恒带「文件:行号 — 规则名」证据行，diff 路径与内容扫描同口径豁免模板/文档类文件（`.env.example`、`.md` 样例等），与 `security secrets`（gitleaks 全历史，ADR-0031）分工 = commit 时增量正则扫描 vs 全历史兜底；`no_test_simplification` 限定测试文件（`.test.`/`.spec.`/`__tests__`）判定、删增配对豁免（净删除才判，重命名/改断言不拦）、新增 `.skip(`/`.only(`/`xit(`/`xdescribe(` 判违规。
- `no_completion_without_verification` 产品定界（2026-12-15 Phase 1 裁决）：仅承诺**本地文件 mtime 新鲜度启发式**（最新 `status=passed` 结构化证据须严格晚于全部可读变更文件；`.harness/` 与 ignored 产物不进变更清单；同刻等值降级 `MtimeTie`），不绑定 commit/tree——已删除文件无 mtime 可核（证据前/后删除均不阻断），验证执行期间修改但 mtime 早于证据落盘的代码也会判新鲜。**不能独立授权业务完成**：业务完成以消费方同次受控验证执行与最终合并提交回执（mergeCommit）为准，不建 dirty workspace 摘要或全仓哈希。

## Effective Constraints
getEffectiveConstraints(projectRoot)：全仓唯一生效集来源——内置 → preset 裁剪 → config.yml 禁用。check 与外部消费者全部消费它。lintEffectiveConfig 提供 unknownIds 诊断。

## Run Facts
`createRun(options)` 统一装配 merged config、GitEvidence、RunEnv、command policy、trace、runId 与 policyHash；CLI check/validate/report 和包根快捷函数共用。`runConstraintChecks(run, request)` 对显式传入且与 `run.projectPath` 不同根的 `request.context.projectPath` 直接抛配置错误（fail-closed，禁止拿 A 仓证据查 B 仓）；`GitEvidence` 的 diff 命令带 `--relative`，projectPath 为仓内子目录时所有文件清单统一锚定 projectPath。包根 `collectConstraintFacts(context, options)` 以 collect 模式返回版本化 `RunFactReport`（`source` 缺省 `library`，支持 `customConfig`/`onTrace`/`traceRecorder`——传入 `traceRecorder` 时由 harness 直接写出带 runId/source 与五轴的 v2 trace，包根导出 `TraceRecorder` 类型），只报告执行与检查结果，不返回 `allowed/canProceed`。runner 单循环（`ConstraintChecker.runChecks` + `facts.ts` 的 `classifyCheckOutcome`/`classifyCheckFault`）每条检查只分类一次，同时产出 `CheckFact[]` 与旧 `ConstraintCheckResult`，trace 与 report 直接复用；CLI `check`/`report` 以 `factReport.items` 为判定与统计唯一来源，旧结果仅供人读展示，工具故障（`execution='failed'`）不混入 `report` 的 `violations`/`failed`。检查点命令直接返回 `CheckpointResult`，不额外生成第二份事实报告。未评估机器可读分类：ConventionAbsent→not_applicable，证据缺失/未接线/同刻→unknown，read-only→not_run；故障隔离为 failed，与对象违规分离。

## Constraint Usage Report
buildConstraintsUsageReport：check 约束统计表（ADR-0046 五轴分列 total/pass/fail/not_applicable/unknown/not_run/failed + evaluated 分母 = pass+fail+unknown、fail 率、首末触发）、四类退役候选诊断（零触发/零拦截/不可评估/高噪——**退休反证：unknown/failed/not_run 永不产生 unevaluable 候选**，进集成健康面）、trace 基线（按 schemaVersion v1/v2 与 source 分开 + 真实字节）；report 与 retire 共用此数据层，只读。

## Trace & Governance Baseline (ADR-0046)
trace v2 行（schemaVersion=2）：五轴 execution/finding/reasonCode + runId/source + changedFilesCount（反激励信号），旧字段保留兼容；读取侧 normalizeTraceOutcome 统一归一（v1 行按 result+reasonCode 映射，裸 skip→not_applicable，词表外 reasonCode→unknown 兜底），混合文件一套数字。机器可读基线面：`constraints report --json-output`/`--export`（内嵌 harness-constraints-baseline/v1 JSON 块）/`status`/`report`（run 段：generationAdvances 真值、cacheHitRate='unknown' 缺口明示）。治理事件 JSONL（`.harness/logs/governance-events.log`）：disable/reactivate 落盘 rule-disabled/rule-reactivated；未实现的 override 机制不预留事件形状。

## Monitoring
TraceCollector, TraceAnalyzer

## Knowledge Infrastructure
KnowledgeStore, KnowledgeLifecycle (per-mode: rule/reference/context/signal), KnowledgeIngest, KnowledgeQuery (query, search), KnowledgeAudit (7-dimension quality audit, 健康面唯一正本——ADR-0041 Phase 4：KnowledgeLinter / KnowledgeHealthScorer / ReferenceTracker 已删), KnowledgeIndexGenerator (single-file grep index, 76-96% output reduction), SDDIndexGenerator (scans docs/sdd/*/requirement.md, generates docs/sdd/_index.md)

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
