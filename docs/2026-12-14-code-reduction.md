# Harness 减码持续推进

> 目标：以生产代码减半为方向，删除无真实需求的抽象、转发层和死接口；不删真实功能，不降低可读性，不移除输入、路径、权限、安全和损坏数据校验。
>
> 这是一份实施记录，不改写历史 ADR。每批完成后更新当前指标和下一步。

## 统计口径

- 只统计 `src/**/*.ts` 的生产文件；排除 `__tests__/`、`*.test.ts`、`test-setup/` 和 Markdown。
- 主指标是 TypeScript scanner 统计的**含代码 token 行数**，避免用删注释或压缩空白冒充减码。
- 同时记录非空行数，用于观察注释和历史叙述是否拖累阅读。
- 删测试只允许删除被删抽象本身的专测；对外 JSON、文本、退出码和边界行为必须继续有测试。

## 当前基线（第六批完成）

| 指标 | HEAD 起点 | 当前 | 净变化 |
|---|---:|---:|---:|
| 含代码 token 行（token 起始行去重） | 12,056 | 11,069 | -987（-8.19%） |
| 非空行 | 28,808 | 26,162 | -2,646 |
| 生产文件 | 226 | 209 | -17 |

前四批曾按另一 scanner 调用方式记录 17,007 → 15,949，但脚本未随记录保存。为避免拼接不同口径，本批起用 TypeScript scanner 的 token 起始行去重，排除注释与空白，对 HEAD 和当前同脚本重算。第五批本身净删 164 行代码 token 行、280 行非空行、4 个生产文件；删注释、删测试和压缩空白均不计入代码收益。

## 已完成

1. **门禁去包装**：删除无生产链消费者的 `Gate`/`GateDecision`、预留 `ask`、冻结包装和只转发 `check()`/`scan()` 的 `evaluate()`。CLI 直接调用真实检查方法，`GateResult.passed` 到 `CommandResult` 的映射仍只有 `cli/gate-command.ts` 一处。命令黑名单不再为了类型形状伪造 `projectPath`。
2. **knowledge 直接输出**：九个子命令从 `view → sections/rows/cells → renderer` 改为 `取数 → emitKnowledge → JSON/文本行`。九个 JSON 字段清单、满态/空态人读文案和颜色映射测试全部保留。
3. **死实现删除**：移除只剩自测的 `replaceEnclosedRange`、`countGovernanceHeadings`、`registeredCheckCount`。
4. **测试工具归位**：`captureIO`/`lastJsonOutput` 移到不参与构建的 `test-setup/capture-io.ts`。
5. **死参数清理**：知识库路径解析不再携带 `_io`；retire/reactivate 不再透传这个从未参与路径解析的参数。

## 验证基线

- `npm run build`、`npm run lint`、`node bin/harness.js sync-docs --check` 通过。
- 门禁、knowledge、治理相关套件通过；真实 CLI 验证安全/危险命令、空知识库 JSON 和非法枚举退出码。
- 全量 Jest 除既有 `project-path-convention.test.ts` 外通过。该红灯来自工作区原有的 `core/verification/record.ts` 改动：相对路径默认值的冻结豁免清单尚未同步。不要把这个在途问题算到减码批次。
- 工作区原有 verification 修改保持独立，不回滚、不混入减码结论。

## 下一批评选规则

优先级从高到低：

1. 生产零调用、只剩测试或 barrel 的实现。
2. 同一能力已有直接入口的兼容别名和纯转发方法。
3. 只有一个实现、没有第二个真实变化来源的配置面或注册层。
4. 重复执行链；只有能证明两种形状仍必须同时存在时才保留双份产出。
5. 历史叙述型注释可以随对应实现清理，但不计入主指标收益。

明确不碰：真实 checker 注册闭环、RunEnv/GitEvidence、命令执行政策、Gate 与 Checkpoint 的产品分工、知识库原子写/锁/恢复、公开事实模型，以及磁盘旧格式的真实兼容读取。

## 当前候选

- `TraceCollector` / `TraceAnalyzer` / `KnowledgeQuery` 的其他纯转发方法：逐个按生产与下游调用证据判定，不因“薄”就一概删除。`recordPass`/`recordFail`、`recordReference`、`checkSkillCandidateRevocation` 已查明有 studio 消费，保留；带自定义 trace 文件的 `cleanupOldFiles` 也有独立行为，保留。
- `context/`、`agents/`、公开 bootstrap：studio master 已断消费，但 studio-prod 尚无部署祖先证据；仍冻结，不能抢跑。
- `RunFacts` 的零消费 ProjectHarness/双视图已删；约束 report 与 trace 仍共用真实事实映射。剩余CLI和库消费者继续走 `collectConstraints` / `checkConstraints`，不为新面保留双公共入口。

## 持续推进记录

后续批次在此追加：删除面、消费证据、代码 token 行变化、测试结果、未决阻塞。

### 2026-12-14 第二批

- `collectSourceFiles()` 移入 `test-setup/source-files.ts`；五个既有测试套件继续使用它，生产 judgement 不再携带测试扫描入口。
- 删除 `KnowledgeQuery.estimateTokens()` 类上转发，查询预算和外部调用统一用 standalone `estimateTokens()`。
- 删除三仓零生产消费者的 `FileKnowledgeStore.detectDrift()`；保留 `rebuildIndex()` 及其损坏索引恢复测试。
- 约束主循环复用 `findApplicableConstraints()`，不再另写一份 severity/channel/trigger 过滤。
- trace 写入直接复用 `constraintResultToFact()`，删除与事实报告平行的 `traceOutcomeOf()` 分类器。
- 第二批净删 28 行代码 token 行；累计净删 517 行（3.04%）。移动测试夹具本身不计收益。
- 验证：64 个核心约束/知识套件 1043 项通过；trace/事实共用后的 8 个针对性套件 78 项通过；build、lint、`sync-docs --check`、`git diff --check` 通过。

### 2026-12-14 第三批

- 删除三仓无生产调用的 `KnowledgeIngest.ingestBatch()`；studio/studio-prod 只有启动探针的方法名清单，没有调用点。批内 overlay、虚拟 index、写计划和双写路径随之删除，`ingestEntry` 直接执行单条 build → audit → 磁盘去重 → merge/save → auto-fix。单条去重、stale index、来源上限、自动修复和非法枚举拒写测试保留。
- 删除只剩自测的 `TraceCollector.getStats()`、`getWriteStats()` 及专用 `readJsonlEnds()`；保留 studio 实际消费的 `read()`、`readReport()`、`recordPass()`/`recordFail()`、`analyzeRecentReport()` 和异常分析。写性能与文件字节测试改用墙钟和 `fs.statSync`，坏行计数与文件锚定测试保留。
- 删除只剩自测的 `KnowledgeQuery.clearCache()` 和静态 `formatForPrompt()`；同日引用去重测试改为新查询实例，缓存命中行为不变。`EXTERNAL_SOURCE_MARKER` 公共标准保留。索引与全文查询共用同一排序 comparator，不再维护两份比较逻辑。
- 第三批净删 37 行代码 token 行、311 行非空行；累计净删 554 行代码 token 行（3.26%）。非空行额外下降主要来自死实现上的历史注释，不另计主收益。
- 验证：20 个针对性套件 221 项通过；build、lint、`sync-docs --check`、`git diff --check` 通过。构建后的公开 API 实测单条摄入、重复合并、查询缓存、非法枚举拒写、坏行读取与分析；真实 CLI 经 `KNOWLEDGE_BASE_DIR` 读到新条目，`status` 保留坏行警告和合法统计。

### 2026-12-14 第四批

- 删除三仓零生产消费者的 `createProjectHarness`、`readConstraintCatalog`、`getExecutablePolicy` 及配套公共类型和专测；保留真实使用的快捷约束函数、CheckpointValidator、生效集与 CLI。`createRunFactory(...).startRun()` 工厂壳改为直接 `createRun()`，checker 随一次运行直接构造。
- 检查点执行不再生成无人读取的第二份事实报告；原命令结果、只读跳过、工具故障与损坏配置测试改为直接断言 `CheckpointResult`，没有删除边界覆盖。
- 单条/批量知识引用共用 `referenceUpdate()`，保留同日去重、执行结果补记、回调顺序与预载优化。排查中发现 studio 通过 `onReference?.()` 真实消费回调，撤回早先候选并保留。知识库写事件、写计数和锁等待返回字段无生产消费者，随测试仪器一起删除；原子写、锁互斥、stale 回收、journal 恢复和路径校验不动。
- 退役/禁用共用 `writeConstraintEntry()`，备份、写后验证、失败回滚与 observation 只剩一份。bootstrap 两个公开入口形状不变，实际装配只剩一处；包根直引实现，删除八个只服务包根的中转 barrel 和无消费者的约束 barrel。
- ContractGate 的 JSON/YAML 共用 `utils/yaml`，删除按行扫描的平行解析；SecurityGate 删除固定值私有探测方法。合法契约的端点计数与破坏性变更判定测试保留，畸形输入仍失败。
- 本批净删 504 行代码 token 行、1,160 行非空行、11 个生产文件；累计净删 1,058 行代码 token 行（6.22%）。没有把删注释、改格式或测试删除计入主收益。
- 边界复核：真实构建产物完成知识写入/查询与 `onReference` 回调、OpenAPI 两端点检查、报告 run 字段和损坏 checkpoints.yml 非零退出；全部通过。
- 验证：`npm run build`、`npm run lint`、`node bin/harness.js sync-docs --check`、`git diff --check` 通过。全量 Jest 241 套件 / 2990 项通过、2 项跳过；唯一红灯仍是既有 `project-path-convention.test.ts` 对 `core/verification/record.ts` 的路径豁免漂移，与本轮减码无关。bootstrap 合并造成的重复豁免已同步修正并复测通过。

### 2026-12-14 第五批

- 冷启动四源只产出条目，保存与 `ImportResult` 组装回到总流程；验收的全部/已完成任务共用一条聚合链，原消息、details、空任务和 E2E 边界不变。
- 配置合并删除三个局部小函数；命令门禁内联两个单用途格式器；`status` 两类 severity 共用输出循环；`PassesGate` 只在入口探测一次测试命令。
- 审计维度复用 `summarizeIssues()`，不再为每项指标反复过滤 issues；知识查询的索引/全文两路共用同一 token 预算算法，旧索引与外部 store 回退仍在。
- 删除 `release/index.ts`、`presets/index.ts`、`checkers/templated/index.ts`、`bootstrap/index.ts` 四个纯转发 barrel 及 release barrel 专测，包根与仓内调用直引实现。
- 删除重复默认 `mapActionArgs`、无人读取的 `GateDefinition.description` 和验收构造器 `projectPath`；内联 `constraintsFromMerged()`。
- 删除无状态 `ConstraintChecker.getInstance()`、只返字段的 `getConstraints()`、仅搬运错误报告的 `ReviewCheckError`、空 `AppConstraintsError`；单条检查仍走未接线 checker。
- 删除只有类型和自测、明确无生产者的 `OverrideGrantedEvent`；真实 disable/reactivate 事件不变。删除 `SpecValidator.isSpecFile()` 永远不会增加命中的配置循环。
- 保留经复核有真实消费者的 `KnowledgeStore` 外部实现、`TraceAnalyzer`、`CheckpointContext.customHandlers`、旧索引/旧 trace 读取、原子写/锁/恢复和全部路径/枚举/损坏输入校验。
- 验证：构建、lint、`sync-docs --check`、`git diff --check` 通过。除既有 `project-path-convention.test.ts` 外，240 个套件中 234 个并行通过，6 个被外部 SIGTERM 的 worker 单独补跑全部通过。覆盖率模式报告 93.99% lines，但有 7 个 worker 同样被外部 SIGTERM，故不记作全绿运行。
- 真实构建产物验证：`--version`、安全命令 JSON、文档冷启动导入、知识搜索、验收和状态输出全部符合预期。未达 50% 目标；不把删除真实功能当作减码手段。

### 2026-12-15 第六批

- `CommandGate` 删除零生产消费者的 `createCommandGate`、`isAllowed`、兼容再导出和为已删 `addRule()` 预留的实例规则表副本；CLI 直接构造实例并直引规则表。`match()`、`check()`、风险等级、类别忽略和危险命令退出码不变。
- completion-checker 删除 `matchGlob`/`matchAnyGlob` 两层转发文件，文件分类直接使用唯一 `globToRegExp()`；默认 glob 与唯一消费方同址。
- 两个 shell 执行口共用一份进程组创建、超时杀组、启动错误与收尾实现；默认口仍保留分流首段 8KiB，`command_success` 仍保留合并流末段 4KiB，大量输出与超时测试保留。
- 删除只有自测的 `readGovernanceEvents()`；治理事件 CLI 测试直接按 JSONL 文件断言，disable/reactivate 写盘与幂等行为不变。事件来源类型收窄到当前唯一真实写入方 `cli`，不预留未来入口。
- `knowledgeSearch` 第二入口并回真实 `knowledgeSearchCommand`，原搜索与输出测试改走真实参数装配和查询链；非法 `--limit` 仍非零退出。
- 本批净删 32 行代码 token 行、92 行非空行、1 个生产文件；累计净删 987 行代码 token 行（8.19%）。未达 50% 目标，剩余代码大多是真实规则、配置与持久化行为，不能用功能删除凑数。
- 验证：17 个相关套件 291 项通过；build、lint、`sync-docs --check`、`git diff --check` 通过。真实构建产物验证 `--version`、安全/危险命令 JSON 与退出码、空知识库搜索 JSON、非法数值退出码、治理事件 JSONL 落盘，全部符合预期。
- 全量 Jest 首轮 234/241 套件通过；本批造成的 skip 读点冻结表漂移已同步并复测通过，4 个被 SIGTERM 的套件单独补跑通过。既有 `project-path-convention.test.ts` 路径豁免红灯仍在；`store-multiprocess.test.ts` 单独补跑仍被外部 SIGTERM，不记作通过。
