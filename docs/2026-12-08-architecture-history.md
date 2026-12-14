# harness 架构历史考古报告（Git 历史 + 一手文档）

> 日期：2026-12-08
> 范围：历史研究 + 当前代码/消费方复核。数据源 = 本仓 git 历史（826 commits，2026-04-04 ~ 2026-11-29，HEAD `02962df`）、42 份 ADR、`docs/` dated 研究文档、CHANGELOG、GitHub PR/issue（gh 实测：147 issues / 75 PRs / 73 merged）、studio-config/bin/harness-ship（快照步骤），以及 harness/studio/mcp-local-rag 当前源码和 GitHub code search。
> 标注约定：**[事实]** = 有 commit SHA / PR 号 / 文件:行号直接证据；**[推断]** = 由证据链推得；**[未知]** = 证据不足。
> 「可删」分为可立即实施与需先断消费两类；公开符号的删除仍是 breaking，未知私有/npm 消费者无法穷举。
> 实施更新：P0 `CSOValidator` 整组已在本地 commit `82792f7` 删除；P1 `contract-presence` 整组已在本地 commit `bf9ff2f` 删除（含对 studio#649 保留决定的显式重评）；P1 `KnowledgeQuery.queryByMode()` / `consume()` 已在 harness `0988421` 删除，studio 埋点登记同步在 `f52a07a1` 移除；P2 `PassesGate.check()` 与三个专用类型已在本地 commit `fda073e` 删除；P3 `classifyCommitFiles` / `CommitFileClassification` 的包根导出已在本地 commit `79eddde` 收回（内部实现保留）；`PassesGate` 包根类导出已在本地 commit `80c3a34` 收回（内部实现保留）；`PassesGateConfig` / `TaskTestResult` 包根类型导出已在本地 commit `00e52ae` 收回（内部定义与 barrel 保留）；Session/Agent/bootstrap 跨仓发现已于 2026-12-10 完成，studio 消费端删除已在本地 commit `d05a72ec` 落地（含十个 HTTP 端点、契约、shared bootstrap 启动接线），尚未上线；harness 供给仍保留，待消费端部署后再删。

---

## 一、总量与节奏

- 仓库创建于 2026-04-04（GitHub `created_at` 同日），初始 commit `b8a5a18`「初始化 @kww/harness 项目」，**同日** `f589ed9` 改名 `@dommaker/harness`。**[事实]**
- 826 commits 月度分布：2026-04 131 / 05 166 / 06 29 / 07 24 / **08 141 / 09 265** / 10 44 / 11 26。两个高峰：5 月（知识引擎扩张）与 9 月（定位收窄 + 架构评审收缩潮）。**[事实]**
- 版本线：v0.1.0（2026-04-04）→ 0.16.x（6~8 月平台期）→ 0.17.0（ADR-0001 重构）→ 1.0.0（2026-08-16，PR #53~#56 H1~H3 收窄）→ 2.0.0（09-30）→ 3.0.0（10-08）→ 4.0.0（10-16）→ 5.0.0（11-23）→ 5.1.0（11-26，当前）。**[事实]**（git tag + CHANGELOG）
- 发布方式：推 `v*` tag 触发 GitHub Actions 发 npm（CLAUDE.md「CI/CD」节）；2026-09 起 release 全走 PR（#121~#222 几乎全是 `chore: release X`），master 受保护禁直推。**[事实]**（gh pr list）；分支保护开启的确切时间点 **[未知]**（推断在 2026-08 中 PR 流常态化前后）。
- 现行内置约束：**7 条**（`src/core/constraints/definitions/errors.ts` 3 条 + `warnings.ts` 4 条，grep `id:` 实测），对比 ADR-0001 背景的「12 Iron Laws + 28 Guidelines + 2 Tips = 42 条」。**[事实]**

## 二、架构演变六阶段

### 阶段 0｜诞生（2026-04-04 ~ 04 月底）：约束引擎 + 三层命名

- `b8a5a18` 初始化；`2e524c8`（2026-04-05）「three-layer constraint system (Iron Laws / Guidelines / Tips)」——**三层命名的起源**，比 ADR-0029 的退役早 5 个多月。**[事实]**
- `d55fc98`（04-05）ConstraintDoctor + **ConstraintEvolver**（自动进化子系统入场）；`537d665`（04-05）Execution Trace 系统。**[事实]**
- `9d837af`（04-16）gates 模块入场（Review/Security/Performance/Contract 四门）；`7272697`（04-16）SpecAcceptanceGate；`30308d5`（04-29）**CommandGate** 命令黑名单（SEC-006）。**[事实]**
- `57f824e`（04-10，v0.7.0）「抽象拦截器框架」——ConstraintInterceptor 第二执行引擎入场，后由 ADR-0004 删除。**[事实]**

### 阶段 1｜转型知识引擎（2026-05）：最大扩张，也埋下最大包袱

- `9ac4d04`（05-01）「add Phase 1-6 modules (knowledge, safety, context, agents, tools)」——按 `docs/2026-05-01-harness-transformation.md`（三包合一、知识飞轮、Token 流水线、沙箱、Dashboard）一次性铺出 knowledge/context/agents/tools 四个后来长期低消费的子系统。**[事实]**；该转型文档现已被标注 SUPERSEDED（方向大半被 ADR-0031 否决，见文档头部标注与 CHANGELOG [2.0.0] docs 条目）。**[事实]**
- `docs/2026-05-02-workflows-migration-plan.md`：把 `@dommaker/workflows` 的 113 个工具 yml + registry.json（760K）迁入 `src/tools/definitions/`——即 ADR-0037 所述「2026-05 完整工作流引擎定位时期的声明式数据」，**迁入后自 2026-05 起冻结零新增**。**[事实]**
- `0c1dbbd`（05-03）`autoEvolve()` 约束自动进化 API；`d384cbd`（05-22）knowledge 加 KnowledgeHealthScorer/ReferenceTracker（后来在 ADR-0041 Phase 4 被 audit 正本取代删除）；`b08ed48`（05-02，v0.10.0）knowledge/failure CLI + governance。**[事实]**

### 阶段 2｜平台期（2026-06 ~ 07）：月均 <30 commits

- SDD 索引生成器 `src/sdd/` 入场（`754265c`，PR #4，2026-07-07）——扫 `docs/sdd/*/requirement.md` 生成 `_index.md`。**[事实]**
- 0.16.1~0.16.6 一串 sync-docs/init 修复（PR #5~#13）。**[事实]**

### 阶段 3｜大审判（2026-08）：ADR 时代开启，1.0.0 收窄

- **ADR-0001**（2026-08-08 裁决，`32771fb` 落地，0.17.0 breaking）：删除自动进化子系统。背景实证极其具体——「自动降级链路六环断五环」（trace 读写路径不一致、拦截率无人计算、`degrade()` 只改内存、`autoEvolve` 无生产调用者）；studio 29,506 行 trace 实测 5 条 flag 型约束 100% 假拦截、约六成 pass 记录无意义。**[事实]**（ADR-0001 背景节）
- `docs/2026-08-15-harness-inventory.md`（wayfinder #27）：全量子系统消费分层盘点，判出 context 6/10 文件孤儿、tools registry/loader/core 孤儿、agents 仅类型消费——是后续 H1 删除包的直接依据。**[事实]**
- `docs/2026-08-15-dsh-plugin-architecture-research.md` + `2026-08-15-plugin-core-design-space.md`：DSH/Cordis 插件架构调研与设计空间菜单（为 HITL grilling 准备，**明确不自行下结论**）。落地结果：只采纳了「注册表闭环」模式推广（ADR-0002），**明确不引入 cordis/dsh 运行时依赖、不建 DI 容器、不做事件总线/热插拔**。**[事实]**（两份文档 + ADR-0002）
- PR #53~#56（2026-08-15，H1~H3）+ #58（completion-checkers）→ **1.0.0**（2026-08-16）：孤儿子系统清理、命名收敛、`./gates` 子路径。ADR-0002（定义即注册 + 构建期闭环）、ADR-0003（公共导出显式清单）同周落地。**[事实]**

### 阶段 4｜定位定稿与收缩潮（2026-09）：最密集的架构决策月（265 commits）

- **架构评审系列 ADR-0017~0022**（均 2026-09-08）：删 ConstraintViolationHandler 三策略、performance 门禁维度删薄、session-mining 迁 studio、TraceAnalyzer 纯函数化、git 取证 seam 收窄、六项零消费者公共面删除。发布级别裁决（2026-09-09 人类裁决）：**breaking 内容按 minor 号发布**（推翻原 major 判定），此判例此后被反复引用。**[事实]**
- **ADR-0027**（09-17，`#169` 裁决）：hooks 管线面整体删除。直接导火索：#167 当天发布 `HookPipeline.runOne`，唯一需求方 studio#562 同日裁决整层删除——「为已不存在的需求而建」的最极端样本（发布不足一日即失去全部消费者）。**[事实]**
- **ADR-0028**（09-20）注入规则瘦身删 11 条 → **ADR-0029**（09-20 裁决，`198d555` 落地）：**三层命名退役、severity 显式化、文本注入层整体关停**（详见 §三.1）。**[事实]**
- **定位四 ADR（0031~0034，2026-09-22）** + `docs/positioning.md` 定稿：harness 四件事（定标准/查落实/攒知识家具/治理流程）、三不做（执行面归 CLI、编排归 studio、应用内容归应用）；约束四分法（安全底线/诚信纪律/能力兜底/元约束，只有能力兜底会退化）；两层约束模型；知识「家具归 harness、货归 studio」。**[事实]**（ADR + positioning.md 头部出处标注：wayfinder 地图 harness-repositioning 票 01–09）
- **ADR-0037**（09-29，`71fc258` 落地，1.16.0）：`src/tools/` 整目录 760K 净删——「机制死、数据留」四个月后终局，删除测试「全链每一环通过：删掉后没有任何调用方需要吸收复杂度」。**[事实]**

### 阶段 5｜三个重构班次（2026-09-30 ~ 10-16）：2.0/3.0/4.0

- ADR-0040（2.0.0）：fail-fast 取向——31 处静默 catch 改抛出、any/非空断言清零、`./gates` 子路径删除。**[事实]**
- ADR-0041（3.0.0）：减法判据「三仓零消费即删、空转旁车按死代码论」——死字段/死旗帜出清、knowledge 健康面收口 audit 唯一正本（删 ReferenceTracker/KnowledgeLinter/KnowledgeHealthScorer）、`Constraint.kind` 出清、`hooks/` 正名 `bootstrap/`。**[事实]**
- ADR-0042（4.0.0）：公共面减法——`./core`/`./presets`/`./context` 子路径摘除（三仓零编程消费实证）、八项重复归正本、js-yaml→yaml、fast-glob→仓内 glob-match。**[事实]**
- `docs/2026-10-26-refactor-review-handoff.md`：P0~P2 切片化交接（主会话编排 + 子 agent 实现模式），D1~D7 安全/性能切片；`docs/2026-11-22-constraint-context-dead-fields.md`（#214）、`2026-11-22-dormant-public-api-boundaries.md`（#215）两份带行号的调研支撑 5.0.0。**[事实]**
- 5.0.0 的 `ingestExternal` 案例值得单列：3.0.0 Phase 1 误删 → 事后历史意图审计发现 AS-022 需求仍挂开而恢复 → #215 核到 studio `5a982122` 已删除 external-fetcher、需求撤回 → 5.0.0 再删。**同一符号在 2026 年 10–11 月「删→恢复→删」，每次都有一手证据，是「为活需求保留」判断随消费者现场翻转的教科书样本。**[事实]**（CHANGELOG [3.0.0] fix(knowledge) 条目 + [5.0.0] 首条 + 2026-11-22-dormant-public-api-boundaries.md §一/§三.10）

## 三、点名机制逐项考古

### 1. 约束 severity 三层命名退役 —— 真实存在，来历完整 **[事实]**

时间线：`2e524c8`（2026-04-05）三层命名诞生（Iron Laws/Guidelines/Tips）→ ADR-0001（08-08）实证 42 条虚胖（仅 12 条有真实 I/O 检查、15 条纯文本无检查）、确立 check/prompt 二元 → PR #2（06-07）prefer_worktree 降级先例 → ADR-0028（09-20）删 11 条冗余文本规则 → **ADR-0029（09-20，`198d555`）三层命名废弃、`Constraint.severity` 显式化、prompt 面与文本注入层（HARNESS_CONSTRAINTS 标记段 + 漂移校验 + injection-renderer）整体关停，内置约束 16 → 7 条** → ADR-0041 Phase 4 把残留的 `kind='check'` 单值字段也删掉，通道语义改由 `channel`（gate/workflow/discipline，ADR-0035）承担。裁决出处是 studio#603（2026-09-20 grilling 会话全项确认），执行票 studio#605。现行状态见 CLAUDE.md:22-32 与 `src/core/constraints/definitions/{errors,warnings}.ts`（3+4 条）。**[事实]**

### 2. 质量门（gates）—— 真实存在，两波建设 **[事实]**

第一波 2026-04：`9d837af` 四门 + `30308d5` CommandGate。第二波 2026-08：PR #50（H4，08-15）统一 `Gate` 三态接口（id/evaluate → GateDecision）、gateRegistry 构建期闭环、bin 注册表驱动。此后持续收缩：声明式配置面（`getEffectiveGates`、config.yml `gates.order/enabled`）删除（`209511e`，ADR-0002 后续变更注记）；ADR-0018 performance 维度删薄；ADR-0036（09-28）裁决 gates 与 checkpoint 两套机制分工。现行 6 门 + 定义↔实现闭环测试（CLAUDE.md Governance Rules 第 2 条）。**[事实]**

### 3. CLI —— 真实存在，20 子命令、注册表驱动 **[事实]**

初始 CLI `b8a5a18`；`8397c78`（04-05）统一命令入口；PR #51（H5，08-15）hook/命令注册表闭环 + per-command 懒加载（O2）；ADR-0007 门禁命令定义对齐 CommandDefinition、ADR-0010 别名表退回纯路由。单一来源 `src/cli/commands/definitions.ts`（COMMAND_DEFINITIONS），bin/harness.js 无手写命令块（CLAUDE.md:96）。命令实现返回 `CommandResult` 判别联合、禁 `process.exit`（架构评审候选 7）。**[事实]**

### 4. 插件/适配器 —— 插件运行时从未存在；调研后明确不建 **[事实]**

仓内没有任何 plugin loader/DI 容器/事件总线。2026-08-15 两份调研文档（dsh 插件架构 + 设计空间）是唯一一手材料，结论：可借鉴的只有「注册表闭环」模式（已落地为 ADR-0002 并推广到 hook——后者又随 ADR-0027 整体删除）与「变更=可逆 effect」建模思路；**「不引入依赖」「完整 DI 容器不值得」「事件总线/热插拔不值得」是明文裁决**（研究文档结论摘要表 #2/#3/#6）。所谓 adapter 是内部 seam 命名（如 `43e2fc9` GitEvidence adapter，harness#87），非插件机制。**[事实]**

### 5. 知识/索引/快照 —— 三者都存在，但形态与直觉不同 **[事实]**

- **知识引擎**（`src/knowledge/`）：`9ac4d04`（05-01）入场，是转型文档五阶段飞轮的遗产。现行定位 = ADR-0034「家具归 harness、货归 studio」：Store/Query/Ingest/Audit/Lifecycle 等代码是家具，知识条目正本在 `~/.studio/knowledge`，不回填 harness。旧代健康件（Linter/ReferenceTracker/HealthScorer）已被 audit 唯一正本取代删除（ADR-0041 Phase 4）。
- **索引**：两个。① `src/sdd/` SDD 索引生成器（PR #4，07-07）；② knowledge store 的 `index.json`（`harness knowledge index` 重建，`rebuildIndex()`）。**没有**向量索引——语义检索（mcp-local-rag）明文归 studio 编排，「harness 不认识它」（positioning.md §三）。
- **快照**：**不在 harness 仓内**。ADR-0001 决策 6 定的「约束进化快照」落点是 `studio-config/bin/harness-ship:409-445`（`constraint_snapshot()`）：release 前置对 studio 仓跑 `harness constraints report --export`，落盘 `studio-config/reports/harness/constraints-<YYYYMMDD>.md` 并 diff，仅提示不阻断，`SKIP_SNAPSHOT=1` 跳过。harness 侧只提供 `constraints report --export` 能力（ADR-0030 记名导出）。**[事实]**

### 6. 守护进程/工作流 —— 守护进程从未存在；工作流引擎是已删的数据残骸 **[事实]**

- **守护进程**：harness 无任何 daemon/常驻进程设计（grep 全仓 + git log -i --grep=daemon 零命中子系统；唯一命中是 `src/knowledge/__tests__/ingest.test.ts:547-562` 测试夹具里的 "events-daemon" 字符串，那是 studio 侧概念的测试数据）。设计哲学相反：`positioning.md` 与研究文档反复强调「harness 是文件驱动 CLI 框架、无常驻容器」。**[事实]**（仓根/各仓的 `.daemon/` 目录属于其他工具，与本仓无关。）
- **工作流引擎**：2026-05 定位时期的 `src/tools/definitions/`（113 yml + registry.json，760K，`9ac4d04` 引入）是「一台已死引擎的声明式数据残骸」——执行机体（builtin-handlers.ts / workflow.sh）从未进入或已不在任何仓；数据自 2026-05 冻结零新增；唯一消费链（studio capabilities → `GET /api/v1/capabilities`）无真实消费者。ADR-0037（09-29）裁决、`71fc258`（#196）整删，包体积 −1.5MB。**[事实]**；ADR-0035 的 channel `workflow` 值只是约束名册里的数据记录（不进入检查分发），不是引擎复活。**[事实]**（ADR-0029 修订记录）

## 四、有意设计 vs 历史遗留 vs 为已消失问题而建的机制

### 有意设计且至今存活（有 ADR 背书 + 现行代码佐证）

severity 二分 + 注册表闭环（ADR-0029/0002）、门禁三态与 deny 单调（ADR-0002 后续 + gates/CONTEXT.md）、生效集单源 `getEffectiveConstraints`（CLAUDE.md:30）、分层机器执法（harness#88，eslint + layering.test.ts）、文件存储 append-only、零 token 成本纯文件分析（CLAUDE.md Design Principles）。**[事实]**

### 为已不存在（或从未存在）的问题而引入的机制 —— 历史角度确认清单

| 机制 | 引入 | 死亡 | 死因（一手出处） |
|---|---|---|---|
| 自动进化子系统（ConstraintEvolver/autoEvolve/flow 命令） | `d55fc98` 04-05 / `0c1dbbd` 05-03 | ADR-0001，`32771fb`，0.17.0 | 六环断五环、从未运行一轮、拦截率信号语义错误 |
| ConstraintInterceptor 第二执行引擎 | `57f824e` 04-10 | ADR-0004，1.2.0 | 与 checker 双引擎重复 |
| guideline 例外机制 | 三层命名时代 | ADR-0005，1.2.0 | — |
| 文本注入层（HARNESS_CONSTRAINTS 段/promptInjection/漂移校验） | init/sync-docs 早期 | ADR-0029，`198d555` | 维护成本高，可被「机制 + 消费方手写治理段」完全覆盖（studio#603） |
| 项目自定义纯文本约束（custom-constraints/scenes） | `a7bcefb` 04-05 | 随 ADR-0029 连带退役 | 唯一执行语义就是文本注入 |
| hooks 管线（HookRegistry/HookPipeline/runOne） | #159/#167，为 studio 需求建 | ADR-0027，1.8.1 发布当日需求方消失 | studio#562 整层删除，双仓零消费 |
| workflow 引擎资产（tools/definitions 760K） | `9ac4d04` 05-01 | ADR-0037，`71fc258`，1.16.0 | 引擎机体从未存在/已死，数据冻结 4 个月 |
| 门禁声明式配置（gates.order/enabled） | ADR-0002 时代 | `209511e`，ADR-0002 后续变更 | 零消费者假想 seam |
| knowledge 旧代健康件（Linter/ReferenceTracker/HealthScorer） | `d384cbd` 05-22 等 | ADR-0041 Phase 4，3.0.0 | 被 audit 取代未退役的旧代；references.jsonl 从无写入方 |
| TokenEstimator | context 子系统早期 | 1.16.0（#197） | 双尺子合一 |
| session-mining / update-user-model / analyze-sessions | 个人环境工具 | ADR-0019，1.6.0 | 个人路径硬编码进公共包，迁 studio |
| ingestExternal/sanitizeExternalContent | AS-021/AS-022 | 5.0.0（删→恢复→再删） | 需求实现已撤回（studio `5a982122`） |

**[事实]**（逐行出处见表内 SHA/ADR；此表本身即「为已消失问题而建」的历史证据链）

### 历史候选的当前复核（详细证据见 §七）

1. **`src/context/` SessionManager** — studio 消费端已在本地 commit `d05a72ec` 删除，但尚未上线；harness 内部 bootstrap 装配与包根导出仍在。属于「消费端本地已断、部署未完成」，须等 studio 上线后再删 harness 供给。**[事实]**
2. **`src/agents/` AgentLifecycle** — studio 六个 HTTP 端点及类型消费已在本地 commit `d05a72ec` 删除，但尚未上线；真实 agent-loop 不受影响。须等部署后净删 harness `agents/`。**[事实]**
3. **spec 命令族** — 当前路径是 `src/cli/commands/spec.ts`、`spec/validator.ts`、`spec-baseline-check.ts` 与 `core/spec/baseline-check.ts`，不是旧盘点里的 `src/spec/`。studio 当前无调用，但它们是公开、写在 README 的通用 CLI 能力；没有 CLI 使用数据，不能仅凭「studio 不用」判安全删除。**[事实/未知]**
4. **残留分支**：本地 `chore/release-4.0.1-abandoned-20261017`、`chore/release-5.0.0-abandoned-20261123` 两个废弃 release 分支 + 远端 7 个已合并的 `chore/release-*` 分支——纯 git 卫生项；删除前仍须确认无独有提交。**[事实]**
5. **已删机制的文档残迹**：ADR 正文按惯例不改写历史（各 ADR「正文不改写，以修订记录为准」），`docs/2026-05-01/05-02` 两份 superseded 文档已标注——这些是有意保留的墓碑（ADR-0037「该 ADR 即数据墓碑」），**不建议删**。**[事实]**

## 五、治理机制的演变（元层面）

- **ADR 制度**：ADR-0001（2026-08-08）起，至 ADR-0042（2026-10-16）共 42 份，密度最高的决策期是 2026-09（0017~0039 共 23 份）。**[事实]**
- **「零消费者收缩」判据**的成形：ADR-0022（六项删除）→ ADR-0027（hooks）→ ADR-0038（CLI 可达 ≠ 导出理由）→ ADR-0041（「三仓零消费即删、空转旁车按死代码论」）——判据逐班收紧，且每次要求 harness/studio/mcp-local-rag 三仓 grep 复核。**[事实]**
- **breaking 发布级别判例**：2026-09-09 人类裁决「breaking 内容按 minor 号发布」（ADR-0017/0018/0019/0022 同车 1.6.0），后有 0040/0041 两次回归 major（2.0.0/3.0.0），5.0.0 又回 minor 判例之外的 major——级别裁决本身是逐案人裁，无机械规则。**[事实]**（各 ADR 影响版本行 + CHANGELOG）
- **发版流程外置**：`harness-ship` 在 studio-config（不在本仓），含约束快照、安全脱敏闸等步骤；npm 发布只走 tag + Actions。**[事实]**

## 六、证据不足之处

1. **分支保护开启时间、早期（4~7 月）决策过程**：4~7 月几乎无 ADR、无 PR（首个 PR merge 是 #1，08 月前多为直推 master），该时期设计意图只能从 commit message 与后来 ADR 的「背景」节反推，一手讨论记录（若有）不在仓内。**[未知]**
2. **wayfinder 地图与 grilling 会话全文**：ADR-0031~0034、0027 等引用 wayfinder 票号与「grilling 决策树」，这些过程稿在 `docs/wayfinder/`（/root/projects 层）与各 CLI 会话里，本报告未逐份核对，裁决细节以 ADR 正文为准。**[未知/未核]**
3. **studio 侧对应票（studio#603/#605/#562/#652/#657/#658 等）的正文**：本报告只读了 harness 侧引用与 studio-config 脚本，未逐票 gh 展开；跨仓因果链（如 AS-022 需求撤回）的关键 commit SHA（`5a982122`、`296d30ea`）来自仓内文档转述，未在 studio 仓复核。**[未核]**
4. **两个 abandoned release 分支的废弃原因**：分支名含日期（20261017/20261123），对应 4.0.1/5.0.0 实际均另有成功发布（PR #211/#221），推断是 ship 流程中断后的残留，未找到明文记录。**[推断]**
5. **2026-06~07 平台期**：月均 <30 commits 且无 ADR，无法判断是主动休整还是精力在他仓；对架构结论无影响。**[未知]**

---

## 七、当前代码审计：哪些现在能删，哪些不能

### 1. 审计口径

当前基线 = HEAD `02962df`（2026-11-29），package `5.1.0`。除历史阅读外，本轮做了：全 `src` 生产/测试调用分离 grep、TypeScript import 图反查、harness/studio/mcp-local-rag 当前源码核对、GitHub code search、相关 GitHub issue 正文复核。当前约 28,942 行非测试 TypeScript、45,412 行测试 TypeScript；测试多本身不是删除理由。

「现在能删」表示在已知消费者与仓内调用图中无生产消费，且历史保留前提已消失；**不表示非 breaking**。包根值、类型、公开类方法的删除仍须按仓内发布惯例记 CHANGELOG 和公共面冻结清单。

### 2. 第一档：可优先实施的小范围净删

| 优先级 | 删除面 | 当前证据与历史裁决 | 建议范围 |
|---|---|---|---|
| **P0** | **`CSOValidator` + `CSOIssue`/`CSOValidationResult` + `WorkflowMeta`/`StepMeta`/`ToolMeta`** | 实现只有自身测试、barrel 与包根导出（`src/core/validators/cso.ts:28-112`、`src/types/cso.ts:8-37`、`src/index.ts:193-210`）；harness CLI、studio、mcp-local-rag 均零调用，GitHub code search 只见 harness 自身。ADR-0038:44,67 明确「studio#659 端点删除后删类」；[studio#659](https://github.com/dommaker/studio/issues/659) 已于 2026-11-29 关闭，当前 `cso.routes.ts` 已不存在。 | 删 `cso.ts`、`types/cso.ts`、197 行专测，清 `core/validators/index.ts`、包根、两道公共面清单、`core/CONTEXT.md`。生产+专测直接减少 346 行，是最无争议的一笔。 |
| **P1** | **`verifyContractPresence` + 两个结果/上下文类型 + 配置里的 `contractPresence`/`contracts`** | 当前仅自身测试和导出（`src/completion-checkers/contract-presence.ts:13-40`、`src/index.ts:311-335`），GitHub code search 只见 harness。studio 曾在 PR #58 后接入，但 [studio#649](https://github.com/dommaker/studio/issues/649)已删除：它恒 skip，且与先执行的硬闸查同一字段，`violation` 结构性不可达；当前 `completion-gates.ts:204-206` 留有墓碑。 | 删实现、44 行专测、相关类型与配置字段；tdd-chain/phase-format 保留。**治理 caveat**：studio#649 当时明确写了「harness 通用件不随单一消费方删除」，所以新票要显式重判这条旧决定，不能假装没有保留裁决。 |
| **P1** | **`KnowledgeQuery.queryByMode()`、`consume()` 与只服务 consume 的 `filterByText()`** | `fd4d4f7`（2026-06-03，AS-021 P3）为 prompt 拼装加入；当前 harness 生产零调用，studio 生产只在打点方法名单和一条 facade 测试里提到，真实注入走 `KnowledgeQuery.query()`，任务消费走 studio `UnifiedQuery.queryEntries()`。这正对应 ADR-0031「prompt/消费编排归 studio」。 | 删方法、私有 helper 和对应测试，studio 同步从 `HARNESS_SPAN_QUERY_METHODS` 删除两个名字。保留 `query()`/`search()`/独立 `estimateTokens`/`EXTERNAL_SOURCE_MARKER`。公开类方法删除属 breaking。 |
| **P2** | **`PassesGate.check()` + `TestResult`/`PassesGateCheckResult`/`PassesGateViolation`** | 当前只有 `passes-gate-check.test.ts` 在调；harness CLI 只走 `runTests()`（`src/cli/commands/passes-gate.ts:11,59`），studio 当前无 `PassesGate` 引用。ADR-0014:47 的「studio 只穿过 check()」已过期。 | 只删 `check()` 及这三个输入/输出类型与 153 行专测；**保留** `runTests()`、内部 `TaskTestResult`、证据落盘和 CLI。另票可按 ADR-0038 把 `PassesGate` 包根导出收回而保留内部实现。 |
| **P3** | **`classifyCommitFiles` 的包根导出** | 它是 `verifyTddChain` 的内部步骤（`tdd-chain.ts:11,30`），studio 只用 tdd-chain/phase-format；无需把内部分类函数当公共承诺。 | 实现保留，仅收回包根值导出和 `CommitFileClassification` 类型导出。与 contract-presence 删除可同票，但语义上属于「收回导出」而非「删实现」。 |
| **P3** | **`AgentLifecycle.configs` 私有 Map** | `src/agents/lifecycle.ts:14,18,32` 只写不读，无任何公开读取口。 | 删字段与赋值即可，非 breaking；这只是微清理，不解决 AgentLifecycle 整体归属。 |

### 3. 第二档：历史包袱很重，但必须先断消费

| 子系统 | 为什么不能现在单仓删 | 推荐终局 |
|---|---|---|
| **`SessionManager` / `context/`** | studio 四个 `/sessions*` 端点及契约/测试已在本地 `d05a72ec` 删除，`/estimate-tokens` 保留；harness `bootstrap` 装配与包根导出仍在。原路由模块级 `Map` 使磁盘恢复在重启后不可达，checkpoint 也只有写、没有恢复读取面。当前生产进程自 2026-11-19 起 72,279 条请求日志中 Session/Agent 零命中；更早期无同类日志覆盖，不能外推全历史。 | 等 `d05a72ec` 上线并确认消费端消失后，再删 harness `context/`、bootstrap 字段、公共导出和测试。若要保留会话功能，应整体归 studio 并另建真实恢复链。 |
| **`AgentLifecycle` / `agents/`** | studio 六个 `/agents*` 端点、契约、路由测试和 shared `AgentState` 转发已在本地 `d05a72ec` 删除；harness 包根类与类型仍保留。原实现只是内存 Map：`maxRetries` 不执行重试、`retryCount` 永远 0、`terminated` 无转换入口、`configs` 只写不读；真实 agent-loop 不受影响。 | 与 Session 共用部署前置：`d05a72ec` 上线后再净删 harness `agents/`。 |
| **`bootstrapHarness` / `bootstrapHarnessSync` / `HarnessBootstrap`** | studio 启动调用、shared runtime bootstrap 文件、包根三符号与 `/harness/runtime/bootstrap` 子路径已在本地 `d05a72ec` 删除；harness 两个公开入口和类型仍保留。`assembleConstraintChecker()` 返回的是 `new ConstraintChecker(...)`，并没有写入 `ConstraintChecker.getInstance()` 的静态单例；studio 快捷 `checkConstraints()`/`collectConstraints()` 使用后者，因此原 bootstrap 没有向实际检查链注入配置或 trace recorder。删除的实际行为变化 = 启动时不再读取/校验 config、预建 `.harness/logs`、构造无人读取的对象与打印日志。 | 等 studio 上线后只删 harness 两个公开入口与 `HarnessBootstrap`，**保留 CLI check/report 使用的内部 `assembleConstraintChecker`**。 |
| **spec / spec-baseline-check** | studio 当前无调用，但二者是 README 明示的公共 CLI，不是只剩 barrel 的孤儿子系统。 | 需要 CLI 使用数据或维护者明确放弃通用 Spec 验证，不应套用「studio 零 import 即删」。 |
| **`pretool-use-hook`** | ADR-0031 明说它是过渡 shim，但退役条件 = 目标 CLI 原生 block 级执法覆盖。当前没有完成该条件的核验记录。 | 保留并记录退役条件；不能因「过渡件」三个字直接删安全控制。 |
| **旧索引、旧 Output Style、旧注入段兼容分支** | 它们服务盘上存量数据/文档，而不是代码调用方。 | 只有完成存量迁移或扫描证明旧格式消失后才删；源码 grep 不能证明这一点。 |

### 4. 明确保留：这些是有意设计，不是历史包袱

- **`severity = error/warning/info` + `channel`**：不是 Iron Laws/Guidelines/Tips 三层复活。`info` 仍被应用层约束和 hook audit 使用；`channel` 是名册/分发语义，workflow 值不代表工作流引擎复活。
- **Gate 与 Checkpoint 两套机制**：Gate 是 harness 内置成品质量门，Checkpoint 是项目声明的通用验证项；ADR-0036 明确分工，不能因「都是检查」强行合一。
- **注册表驱动的 CLI、公共导出显式清单、三道公共面冻结测试**：分别解决懒加载/单一入口和公共面漂移。`public-value-surface` 当前没有子路径可测仍留守，是防新入口绕过登记，不是空测试。
- **RunEnv、StateIO、GitEvidence 等注入接缝**：分别解决一次运行内读共享、运行状态写、git 取证；不是插件容器。仓内从未引入 DI/热插拔运行时。
- **knowledge 与 sdd 两个 index-generator 平行存在**：`src/knowledge/CONTEXT.md:48` 明确裁决不合并；两者扫描树、条目模型和输出口径不同，共用 frontmatter 已足够。
- **ADR、CHANGELOG、superseded 文档和 `.scratch` 历史快照**：是有意的决策墓碑，且不进 npm 发布文件清单。删除会损害下次考古，不会改善运行时。
- **`ConstraintSeverity` 的 `info`、GateDecision 的 `ask`**：前者有实际消费，后者是 fail-closed 的预留决策态；都不是三层命名残留。

## 八、建议执行顺序与验收

1. **已完成 CSO、contract-presence、KnowledgeQuery 两个编排方法、PassesGate.check 净删及三组包根导出收回**：CSO 在 `82792f7`、contract-presence 在 `bf9ff2f` 落地；KnowledgeQuery 的 harness 删除在 `0988421`、studio 埋点同步在 `f52a07a1` 落地；PassesGate.check 与 `TestResult`/`PassesGateCheckResult`/`PassesGateViolation` 在 `fda073e` 落地；`classifyCommitFiles`/`CommitFileClassification` 的包根导出在 `79eddde` 收回，内部实现与 tdd-chain 调用保留；`PassesGate` 包根类导出在 `80c3a34` 收回，内部实现与 CLI 保留；`PassesGateConfig`/`TaskTestResult` 包根类型导出在 `00e52ae` 收回，内部定义、core/validators barrel 与 CLI 保留。KnowledgeQuery 票的 harness 查询/公共面测试、build、lint 全绿，studio `pnpm verify` 的变更集测试与 typecheck 全绿（默认并发下两个动态 import 用例超过 5 秒，单 worker 正式复跑通过）。PassesGate.check 票的 11 个相关套件 91 项测试、三道公共面测试、build、lint 全绿；构建后 API 冒烟确认 `check` 不存在、`runTests()` 通过且证据正常写入，CLI 真跑同一组测试并落证据。提交分类票的 5 个相关套件 44 项测试、build、lint 全绿；构建后实测确认包根导出消失、内部函数仍返回正确分类，CLI 真跑相关测试并落证据。PassesGate 类导出票的 11 个相关套件 93 项测试、build、lint 全绿；构建后实测确认包根类导出消失、内部类与 `CheckpointValidator` 保留，CLI 真跑相关测试并落证据。两个内部类型导出票的 13 个相关套件 130 项测试（含三道公共面与 barrel 测试）、build、lint 全绿；构建后 `.d.ts` 确认两个类型只保留内部声明，内部类与 CLI 各真跑一次成功测试并分别落证据，CLI 再按提交钩子要求复跑同一组 13 套件并在本仓留下新证据。
2. **studio 消费端删除已在本地 `d05a72ec` 完成**：四个 `/sessions*` 端点、六个 `/agents*` 端点及对应契约/测试已删，`/estimate-tokens` 保留；API 启动调用、shared runtime bootstrap 三符号与 `/harness/runtime/bootstrap` 子路径已删，CAPABILITIES 幽灵登记由 `harness sync-docs` 清理。行为变化明确为启动时不再校验 harness config、预建 `.harness/logs` 或打印 bootstrap 日志。验证：路由/启动/token 14 项与契约/端点 28 项测试全绿；完整 `pnpm verify`（变更集测试 + typecheck）通过；shared 构建产物与 exports 冒烟通过；规范/需求两轴评审无未解决硬问题。**本地提交不等于消费端已上线。**
3. **下一项先部署 studio，再删 harness 供给**：取得 `d05a72ec` 的真实部署证据后，第二阶段净删 `context/`、`agents/`、两个公开 bootstrap 入口和 `HarnessBootstrap`，清理公共面清单、内部装配与模块文档；保留 CLI check/report 仍使用的内部 `assembleConstraintChecker`。没有部署证据前不得开始 harness 删除。
4. 每个实施票最小验证 = 相关 Jest 套件 + 三道公共面测试 + `npm run build` + `npm run lint`；涉及 studio 接线时再加 studio typecheck 与对应路由/agent-loop/knowledge 测试。研究阶段未执行删除；上述八个后续实施票已分别验证并提交，harness 侧 Session/Agent/bootstrap 供给仍待部署前置满足。

回滚上，P0/P1 都是单 commit revert 即可恢复；真正高风险的是 Session/Agent/bootstrap 的跨仓时序，不能和上述小净删混成一票。

## 九、关键 PR / issue 导航

### 关键 PR（确为 Pull Request）

| PR | 架构意义 |
|---|---|
| [#50 H4 门禁统一](https://github.com/dommaker/harness/pull/50) | Gate 三态、注册表闭环、bin 注册表驱动；其中声明式 order/enabled 与 runGates 后来又因零消费删除，说明同一 PR 内也有过渡设计。 |
| [#51 H5 hook/命令注册表](https://github.com/dommaker/harness/pull/51) | CLI 懒加载与注册表入口存活；hook 管线部分后来删除。 |
| [#53 H1 孤儿子系统清理](https://github.com/dommaker/harness/pull/53) / [#54 H2 命名收敛](https://github.com/dommaker/harness/pull/54) / [#55 H3 exports 治理](https://github.com/dommaker/harness/pull/55) | 1.0.0 的第一轮定位收窄与发布面治理。 |
| [#56 release 1.0.0](https://github.com/dommaker/harness/pull/56) | 从 0.x 扩张期进入 1.x 治理期。 |
| [#58 completion-checkers](https://github.com/dommaker/harness/pull/58) | 三个纯判定函数入场；当前 tdd/phase 仍活，contract-presence 已成遗留。 |

### 关键 issue / 执行票（不要误标成 PR）

- [#125 零消费者公共面收缩](https://github.com/dommaker/harness/issues/125)：ADR-0022 的删除判据落地。
- [#169 hooks 裁决](https://github.com/dommaker/harness/issues/169) / [#170 hooks 管线净删](https://github.com/dommaker/harness/issues/170)：需求方发布当日消失的极端案例。
- [#196 workflow 资产净删](https://github.com/dommaker/harness/issues/196)：760K 死引擎数据终局。
- [#198 约束变更库接口](https://github.com/dommaker/harness/issues/198)：studio 不再偷看 `.harness/` 布局。
- [#199 公共面复评第三轮](https://github.com/dommaker/harness/issues/199)：确立「CLI 可达 ≠ 导出理由」，并留下 CSO 删除 follow-up。
- [#214 ConstraintContext 死字段](https://github.com/dommaker/harness/issues/214) / [#215 休眠公共 API 调研](https://github.com/dommaker/harness/issues/215)：删除前同时核实现、需求与登记消费者。
- [#216 恢复 GC/配置接口](https://github.com/dommaker/harness/issues/216) / [#217 删除外部摄入](https://github.com/dommaker/harness/issues/217)：同一批需求状态纠偏的两种相反动作。
- [studio#649 删除 contract-presence 调用](https://github.com/dommaker/studio/issues/649) / [studio#659 删除 CSO 假端点](https://github.com/dommaker/studio/issues/659)：本次两个最具体删除候选的消费端证据。

## 十、结论边界

- 静态扫描与 GitHub 搜索无法覆盖私有仓、未 push 代码和直接调用 npm 包的脚本；因此「已知消费者为零」不等于数学上的全宇宙零消费者。
- studio Session/Agent 的零访问结论只覆盖当前生产进程（2026-11-19 起，72,279 条请求日志）；更早 journal 没有同类请求日志覆盖，不能证明全历史、其他部署或未推送私有脚本没有调用。因此 studio 消费端已先在本地 `d05a72ec` 删除，harness 供给仍须等真实部署证据，不能跨过上线的两阶段直接净删。
- 本报告的研究阶段没有修改生产代码；后续按报告顺序完成了 `82792f7`（CSO）、`bf9ff2f`（contract-presence）、`0988421`（KnowledgeQuery，harness）、`f52a07a1`（埋点同步，studio）、`fda073e`（PassesGate.check）、`79eddde`（提交分类包根导出收回）、`80c3a34`（PassesGate 包根类导出收回）、`00e52ae`（PassesGate 配置/私有产出类型的包根导出收回）与 `d05a72ec`（Session/Agent/bootstrap 消费端，studio）九笔本地实施提交，均未发布。报告文件本身仍为未提交研究成果；harness 侧 Session/Agent/bootstrap 供给等待 studio 部署后再删。
