# Harness 架构对抗复核与新会话执行交接

> 日期：2026-12-15
> 性质：架构评估修正 + 实施交接，不是 ADR。当前代码与已接受 ADR 优先于本文。
> 调查基准：harness HEAD `df98c1b`，package `5.1.0`；studio HEAD `7475b085`，`@dommaker/studio-api` 依赖 `@dommaker/harness: ^5.1.0`。
> 工作区提醒：调查时 harness 已有 **242 条 `git status --short` 记录**，包含大量未提交减码、验证证据和文档改动。新会话必须重新核对现场，保留所有在途改动，不 reset、不 checkout 覆盖、不混入无关清理。

## 新会话入口

默认先执行 **Phase 0a：公开 Constraint 事实只读入口**。不要从通用 `runChecks`、全仓结果类型统一、证据哈希或拆包开始。

开工顺序：

1. 重新读取 `git status`、当前 `src/index.ts`、`src/core/constraints/quick.ts`、`src/core/run-facts/{run,constraint-run,facts}.ts`、`src/types/run-facts.ts`，确认调查后代码是否继续变化。
2. 阅读 `docs/2026-12-14-code-reduction.md`，尤其是 `createProjectHarness`、双视图和 Checkpoint 第二份事实报告因零消费被删除的记录。
3. 核对 studio `apps/api/src/modules/harness/run-facts.ts` 的真实消费字段，确保新公共入口足够替代消费方猜测，而不是再造一个无人使用的壳。
4. 按根仓“诊断→修复闸门”先呈现 Phase 0a 的具体改动面，得到确认后再改实现。

Phase 0a 完成标准：包根可以取得 harness 自己生成的版本化 `RunFactReport`；旧入口行为不变；相关契约测试、公共面测试、build、lint 和构建产物真实调用通过。详见下文。

## 最终修正结论

上一轮“从零重写”方案过度统一。经反对者复核，保留以下方向：

- 执行状态、检查结果、严重度和消费方放行政策分离。
- required 项的 `unknown/not_run/failed` 不得冒充通过。
- RunEnv、GitEvidence、统一命令政策、副作用后缓存失效继续保留。
- Gate 与 Checkpoint 的产品分工继续保留。
- 知识库原子写、跨进程锁、journal 恢复继续保留。
- 文件驱动 CLI、无常驻进程、无插件运行时、无默认 LLM 调用继续保留。

撤回或降级以下提案：

- 撤回通用 `runChecks({ source: 'constraints' | 'checkpoints' })`。
- 撤回强迫 Constraint、Checkpoint、Gate 共用一个全局 `Evaluation`。
- 撤回取消 block/collect 两种执行模式。
- 撤回“判别联合本身可以解决假绿”的表述；它只是可维护性改进。
- 撤回默认全工作区内容摘要；证据强度按使用场景选择。
- 撤回默认拆成 core/cli/knowledge 三个发布包。
- 撤回把规则定义与 checker 分文件直接判成历史包袱；注册闭环已经防止漂移。

**重新定位后的首要问题：harness 已计算可信事实，却没有把它作为公共契约交给消费方。内部旧布尔模型是后续债，不是第一刀。**

## 关键证据

### 1. 通用 ProjectHarness 已被真实消费证据否决

`docs/2026-12-14-code-reduction.md` 记录：

- `createProjectHarness`、`readConstraintCatalog`、`getExecutablePolicy` 因三仓无生产调用被删除。
- Checkpoint 不再生成无人读取的第二份事实报告。
- `RunFactory.startRun()` 简化为直接 `createRun()`。

因此不能仅凭“统一入口更优雅”重新创建同类包装。新能力必须绑定现有 CLI 或 studio 消费。

### 2. Constraint 与 Checkpoint 不能靠一个 source 字段压平

- 空 Checkpoint 当前合法返回通过：`src/core/validators/checkpoint.ts:102`。
- Checkpoint 有 `output`、`customHandlers` 和自己的聚合结果：`src/types/checkpoint.ts:251`。
- Constraint 有 trigger、severity、block/collect 和完成证据语义。

统一入口若保留全部行为，会长出按 source 生效的可选参数，调用方需要理解的规则反而更多。

### 3. block 是控制流，不只是输出格式

`src/core/run-facts/__tests__/constraint-run.test.ts:283` 明确冻结首个 error 级违规抛错停止的契约。

反例：第一条检查发现硬编码凭证，后续还有执行项目命令的 checker。永远 collect 会在本应停止时继续产生副作用。CLI 无法在完整执行后补回 fail-fast。

### 4. 真正的独立语义实现位于消费方

harness 内已有两个唯一归一点：

- `normalizeCheckOutcome()`：checker 输出归一。
- `constraintResultToFact()`：事实报告与 trace 共用。

但包根公共约束入口仍只返回旧结果：

- `src/index.ts:149` 导出 `checkConstraints` / `collectConstraints`。
- `src/core/constraints/quick.ts:39` 内部执行已生成事实报告，最终却只返回 `output.result`。

studio 因此维护自己的类型、汇总、trace 和 `normalizeLegacyResult()`，并在 `studio/apps/api/src/modules/harness/run-facts.ts:119` 通过中文文案猜 ReasonCode。

这套兼容代码对当前 `^5.1.0` 有必要，不能裸删；问题是缺少公共事实入口和退出路径。升级语义也不能靠直接替换包完成：harness 新事实把 checker 崩溃表示为 `execution='failed'`，studio legacy fallback 对一般 `satisfied=false` 会落成 `completed + finding='fail'`（同文件 `:166`）。

### 5. mtime 有删除文件歧义，但不自动推出全仓哈希

`src/core/constraints/__tests__/no-completion-without-verification.test.ts:294` 明确接受：

- 一个旧的可读变更文件；
- 一个已删除、无法取得 mtime 的变更文件；
- 一份较新的成功证据；
- 最终通过。

删除可能发生在验证前或验证后，当前证据无法区分。这证明本地 mtime 只是新鲜度启发式，不是严格代码主体证明。

但全工作区哈希会遭遇构建产物、证据自写入、ignored 输入、依赖和外部环境边界。只有确需跨调用强证据时才建立变更清单摘要。

## Phase 0：公共事实契约优先

### Phase 0a｜harness 提供只读事实入口

推荐形状：在现有快捷函数模块增加窄的 `collectConstraintFacts()`，直接复用 `createRun()` + `runConstraintChecks(..., mode: 'collect')`，返回 `RunFactReport`。名字可在具体改动面确认时调整，但职责不得再包成 ProjectHarness。

接口要求：

- 输入沿用真实 `ConstraintContext` 和现有 `customConfig/onTrace` 能力。
- 默认可像现有包根入口一样加载 merged config。
- `source` 缺省为 `library`；HTTP/MCP Adapter 可以传真实来源，缺省路径不得伪造成 CLI。
- 核心不返回 `allowed/canProceed`。
- 旧 `checkConstraints()` / `collectConstraints()` 的返回、异常、回调行为不变。
- 包根显式导出必要的 `RunFactReport` / `CheckFact` 及支撑类型，维持显式公共面，不恢复 `export *`。
- 若 studio 必需的人读 message 无法从事实取得，在 harness 侧定义明确投影或补充字段；消费方不得恢复文案正则猜语义。开工前先用真实调用字段决定最小形状，不预先添加一套无人使用的大类型面。

测试至少覆盖：

- 正常 pass/fail 与旧 collect 结果逐项同源。
- `ConventionAbsent` → not_applicable。
- required unknown → `evaluationComplete=false`，不自动放行。
- ReadOnlyPolicy → not_run。
- checker 异常 → execution failed，且不与对象违规混淆。
- trigger 未命中保持空 items；空选择不被描述成业务完成许可。
- `customConfig`、merged config 和 `onTrace` 与旧快捷入口一致。
- 包根值/类型公共面测试同步更新。

最小验证：

```bash
cd <harness-checkout>
npm test -- src/core/constraints/__tests__/quick-adapter.test.ts src/core/run-facts/__tests__/constraint-run.test.ts src/__tests__/public-exports.test.ts src/__tests__/public-type-surface.test.ts
npm run build
npm run lint
```

再用构建产物真实调用新入口，至少观察一条 pass、一条 required unknown 和一条 checker fault 的结构化事实。收尾按实际改动文件补充直接依赖测试，不机械照抄上面的清单。

同步当前文档：`src/core/CONTEXT.md`、`src/CONTEXT.md`、包根能力/使用说明中涉及公共入口的部分。不要顺手改写历史 ADR。

### Phase 0b｜CLI 与 studio 同源消费

在新入口真实可用后分票推进：

- CLI check/report 以事实为主要判定来源，旧结果只用于尚未迁移的兼容出口。
- studio 新路径直接消费 harness 事实，删除新路径上的 ReasonCode 文案猜测。
- 旧 `/check-constraints` wire 字段在兼容期保留；旧运行时 fallback 有明确版本条件和退出条件。
- 发布与部署顺序必须基于真实依赖验证：harness 能力可用 → studio 采用 → 契约/集成测试 → 部署证据 → 才删除旧 fallback。本文不授权自动 ship。

studio 最小验证范围：`modules/harness` 的 run-facts、policy、routes 测试，MCP safety 测试，以及 `tests/harness-integration.test.ts`。跨仓行为未实测前不得声称完成。

Phase 0 总验收：同一受控输入下，CLI、包根新入口、studio 新路径对执行状态、finding、required 完整性和 ReasonCode 给出一致语义；旧兼容输出不改写原始事实。

### Phase 0b 实施记录（2026-12-15）

- CLI `check` / `report` 改为以 `factReport.items` 为判定与统计唯一来源（`src/cli/commands/check.ts`、`report.ts`），旧 `ConstraintCheckResult` 仅按 `ruleId` 配对提供 `constraint`/`rule`/`severity`/`skipReason` 等人读展示。
- 语义修正：`report` 的 `failed` / `warningViolations` / `violations` 只收 `finding='fail'` 的对象违规；工具/配置/执行通道故障（`execution='failed'`）仅体现在 `run.executionSuccessful=false`，不再被旧 `satisfied=false && !skipped` 混算为违规。
- 逐字保持：check 各段输出与 kind 优先级（违规 > 未评估 > 故障）、`ConstraintViolationError.faults` 异常诊断、report JSON/Markdown 字段集合、read-only 本地 `skip`（0）/CI `incomplete`（2）、`report` 的 `operation='file_modification'`。
- 总验收测试：`src/cli/commands/__tests__/report-fact-parity.test.ts` 在同一受控项目上对撞包根 `collectConstraintFacts`（`source='cli'`）与 CLI `report`/`check` 的 execution/finding/required/reasonCode、统计与 trace；studio 同源测试在 studio 仓另行落地。

## Phase 1：按证据用途处理主体

先做产品裁决：哪些路径只是本地开发提示，哪些路径可以授权业务完成。

- 同一次调用或 studio 受控验证：直接传真实执行结果，不增加跨调用摘要系统。
- 已提交且干净的代码：绑定 commit/tree，并确认实际执行目录没有偏离该主体。
- 本地 mtime 若继续保留：文档只能承诺新鲜度启发式，不能称严格完成证明。
- 只有确需跨调用复用 dirty workspace 强证据时，才实现变更清单摘要。

变更清单摘要建议只覆盖：

- tracked 修改、untracked 和删除标记；
- 变更文件内容摘要，而非整仓；
- 明确排除 `.harness`、ignored 和项目声明的生成物；
- 执行定义摘要独立记录，不冒充完整环境摘要。

必须有的反例：删除发生在证据前/后、同路径内容再次修改、新增 untracked、`.harness` 证据落盘、ignored 生成物变化、subject 不匹配。无法取得可靠主体时返回 unknown 或要求重跑，不把摘要缺失当 pass。

### Phase 1 实施裁决（2026-12-15，最小完整落地）

- **产品定界**：`no_completion_without_verification` 定位为本地工作区文件 mtime 新鲜度启发式，不绑定 commit/tree，不能独立授权业务完成。业务完成依据 = 消费方（studio）同次受控验证执行 + 最终 `mergeCommit` 回执。
- **已落地**：`runConstraintChecks` 对跨根 `request.context.projectPath` 抛配置错误（fail-closed，不产出假绿事实报告）；`GitEvidence` diff 命令补 `--relative` 修复子目录 cwd 路径锚定；真实 git 反例测试钉住新增 untracked 使旧证据失效、`.harness` 落盘不自我失效、ignored 生成物不影响、同路径验证后再改失败，以及「证据前/后删除均判过」「验证期间重叠修改 mtime 早于证据落盘仍判新鲜」两处启发式盲区；`collectConstraintFacts` 新增可选 `traceRecorder` 直接写 v2 trace（供 studio 接入，替代 `onTrace` 手转 v1）。
- **明确不建**：dirty workspace 变更清单摘要、全仓内容哈希、`RunFactReport.subject` 公共字段（无真实消费者）；跨根拒绝与文档定界已覆盖当前边界。

## Phase 2：内部 checker 结果收窄

公共消费同源后，再考虑把 checker 输出收窄为：

```ts
type CheckerOutcome =
  | { kind: 'pass' | 'fail'; evidence: Evidence[] }
  | {
      kind: 'not_applicable' | 'unknown';
      reasonCode: ReasonCode;
      message: string;
    };
```

Runner 统一负责：

- checker 异常 → execution failed；
- 政策未执行 → not_run；
- severity/required 规则快照；
- runId、subject、policyHash；
- 汇总、trace 和旧结果 Adapter。

保留 block/collect。外部 YAML/JSON/HTTP 数据继续做运行时校验；TypeScript 判别联合不能替代这些检查。

### Phase 2 实施记录（2026-12-15）

- 内部判别联合 `CheckerOutcome`（`src/core/constraints/checkers/types.ts`）：`pass`/`fail` + `evidence: string[]`；`not_applicable`（`ConventionAbsent`）/`unknown`（`EvidenceMissing`/`ChangedFilesNotWired`/`MtimeTie`）+ `message`。内置 7 checker 与 3 模板全部切换；`CheckerOutcome` 与 `ConstraintCheckFaultError` 仅仓内导出，包根公共清单不扩大。
- 公共 SDK 兼容：`CheckOutcome` 扩为 `CheckerOutcome | 旧形状`，`CheckSkip`/`CheckDetail` 标 `@deprecated`；`normalizeCheckOutcome` 同时归一新旧两种，外部旧式 `ConstraintCheck` 实现不破坏编译。
- 类型化故障：新增 `ConstraintCheckFaultError(reasonCode, message, evidence?)`。`docs_freshness` 与 `context_doc_sync` 的 `context_files` enabled-empty 一致抛 `ConfigInvalid`（`docs_freshness` 置于 Step 1 之后、Step 2 fail-open catch 之外）；非 gate 分发与未注册模板抛 `ConfigInvalid`/`CheckerUnregistered`；`exec` spawn 失败/超时抛 `CommandSpawnFailed`/`CommandTimedOut`（归 `execution='failed'`，非对象违规），shell 非零退出（含 127）仍为 `fail`。runner 删除中文正则猜分类，且 `classifyCheckOutcome` 对旧式 SDK `CheckSkip` 携带故障组 `reasonCode` 优先归 `execution='failed'`（与 `constraintResultToFact` 一致）。
- Runner 单循环（`ConstraintChecker.runChecks` + `facts.ts` 的 `classifyCheckOutcome`/`classifyCheckFault`）：每条检查只分类一次，同时产出 `CheckFact` 与旧 `ConstraintResult`；`exec` 声明 `projectCommand`，read-only 由 runner 在 evaluate 前统一拦截为 `not_run` + `ReadOnlyPolicy`。v2 trace 与 `runConstraintChecks` 直接复用 `CheckFact`，无 `FailFastStopped` 幽灵项。

## 明确非目标

除非出现新的真实消费证据，本执行链不做：

- 通用 `runChecks` 或 ProjectHarness 总包装；
- Constraint/Checkpoint/Gate 全局结果类型合并；
- 删除 block/collect；
- 默认全工作区哈希、签名、CAS、merge queue 或沙箱；
- 默认物理拆包；
- 为形式统一合并两个 index-generator；
- 删除知识库锁、原子写、恢复或真实兼容读取；
- 重写全部实现或追求固定减码比例。

## 新会话推荐任务提示

> 继续 `harness/docs/2026-12-15-architecture-adversarial-review-handoff.md` 的 Phase 0a。先核对当前工作区和文档列出的源码，审计 studio 对事实字段的真实需求，再给出最小公共事实入口改动面；确认后只实现该入口、契约测试和必要文档，保留全部在途改动，不扩展到证据哈希、统一 Checkpoint/Gate、拆包或全仓重写。
