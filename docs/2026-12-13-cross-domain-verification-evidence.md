# 跨领域验证证据机制一手资料研究（2026-12-13）

> **文档性质**：架构研究记录，不是 ADR，不修改源码、配置或既有文档。
> **调查基准**：harness `2e35cd7`，studio `4b686097`。
> **前置阅读**：`docs/2026-12-12-rewrite-architecture-and-studio-impact.md`（覆盖、执行、结果、主体、政策五条件，VerificationEvidence、WU HEAD 绑定与 `ran=[]` 开放决策）。
> **研究口径**：不重复复现本地已知缺陷，只检验其他领域的一手规范/官方文档能否提供更优机制或推翻当前设计。每项严格区分“规范事实”与“对 harness 的类比/建议”；后者是本地设计推断，不构成原领域的正确性保证。

---

## 一、结论

1. **“检查事实 / 验证证据 / 完成授权”三分与 `runAndRecord` 方向成立**：in-toto Test Result、SLSA Provenance 都把“对哪个主体、用什么配置、跑出什么结果”与“谁按什么策略放行”分开。没有任何一手规范支持“通用检查查询通过 = 业务完成授权”。
2. **只绑定 WU HEAD 不足以覆盖“合并后语义”**：GitHub merge queue 检查的是最新 base + 队列前序 PR 合成的 prospective merge commit；base 前进时，旧 base 上的绿不等于新 base 上的绿。但 studio 当前已经在合并目标目录重跑验证，并用 mergeReceipt 绑定 mergeCommit，因此不需要为此重建 merge queue；额外候选合并验证只在“失败代码不得先落目标分支”时才有增量价值。
3. **执行前后 HEAD 检查仍有 TOCTOU 尾巴**：前后比对只能发现验证期间的 HEAD 变化，阻止不了“检查完之后、完成写入之前”HEAD 再变。可借鉴 K8s `resourceVersion` / HTTP `If-Match`；但 studio 已有 Delivery 腿锁、来源/目标 HEAD 核验和 Assignment fencing，应先复用这些原子边界，仅对未被覆盖的写入路径补 expectedHead/版本条件，不另建一套 CAS。
4. **`outcome.exitCode` 单独不足以表达执行语义**：GitHub 把 `skipped`/`neutral` 当通过，TAP 有 `SKIP ALL`/`Bail out!`，Bazel 有 `NO STATUS`。建议记录显式状态（如 `passed | failed | not_run | unavailable`），把“基础设施不可用”与“测试失败”及“未执行”区分开。
5. **最低检查集应在策略层做“计划—实跑”对账**：TAP 的 `1..N` plan 与 in-toto `test-result` 的 `configuration` + `passedTests`/`failedTests` 都说明“跑了且退出 0”不等于“该跑的都跑了”。这不需要在 harness 证据层引入复杂协议，放在 studio WU 完成策略即可。
6. **本地结构化记录不是抗恶意写入凭证**：SLSA 的信任来自 `builder.id` 代表的受信平台与 signer-builder 配对；Bazel 明确警告远程缓存写入权限与构建期输入篡改。同 OS 权限下，被测命令本身就能改写 `.harness/`，无隔离或签名时只能称“一致性/审计证据”。
7. **正常 no-op 与 skipped 不能一刀切判错**：TAP `1..0 # Skipped`、WHO 清单显式 `NOT APPLICABLE`、GitHub `skipped` 都说明空结果可以合法；关键是显式声明原因并由业务策略裁决，而不是靠空列表或 mtime 静默视同通过。

---

## 二、各来源规范事实与对 harness 的类比

### 2.1 GitHub：required checks、base up-to-date 与 merge queue

**规范事实**

- [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)：
  - Required status checks 接受 `successful`、`skipped` 或 `neutral`；可绑定预期上报的 GitHub App 来源，其他来源上报不生效。
  - 可选 “Require branches to be up to date before merging”（strict）。不勾选（loose）时文档明确警告：状态检查可能在合并后因分支与 base 存在不兼容变更而失败。
- [Status checks](https://docs.github.com/en/pull-requests/reference/status-checks) 与 [Check runs REST API](https://docs.github.com/en/rest/checks/runs)：
  - Actions 中被跳过的 job 会上报 “Success”，即使设为 required 也不会阻止合并。
  - check run 的 `conclusion` 枚举包含 `success`、`neutral`、`skipped`、`cancelled`、`timed_out`、`action_required`、`stale` 等；`stale` 只能由 GitHub 设置。
- [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)、[merge_group webhook](https://docs.github.com/en/webhooks/webhook-events-and-payloads#merge_group) 与 [Actions 触发事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#merge_group)：
  - merge queue 在临时分支 `gh-readonly-queue/{base_branch}` 上构造合并组，其 `sha` 与 PR 本身的 `sha` 不同，内容是最新 base + 队列中前序 PR。
  - CI 必须订阅 `merge_group` 事件并对该合并组的 head SHA 跑检查；否则检查不会触发上报，合并失败。
  - 队列另有 “Only merge non-failing pull requests” 开关：关闭时，前面未过检查的 PR 可加入组内，只要组尾 PR 通过合并组的必需检查即可合并。

**对 harness 的类比/建议（非 GitHub 保证）**

- **prospective merge 反例**：`base + WU HEAD` 只证明“当时那个组合”通过。绑定 base 能防止跨提交复用证据，但不能证明与前进后的 base 兼容。最小借鉴是让 studio WU 完成策略显式选择 strict（验证前对齐 base 或合并前重验），而不是在 harness 内实现 merge queue。
- **skipped/neutral 警示**：GitHub 为路径过滤 CI 的便利，把 `skipped`/`neutral` 视同满足 required check。代码 WU 的最低检查集若照搬这一默认，会把“没跑”直接当成“通过”；通用 MCP 的“选中项通过”同理，不能升级为完成许可证。

### 2.2 in-toto / SLSA：Statement、Link、Provenance 与 Test Result

**规范事实**

- [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md)：`subject` 是 `ResourceDescriptor` 数组，每项必须有 `digest`，假定工件不可变，纯按 digest 匹配；谓词内容任意，Statement 层本身不定义退出码或测试通过语义。
- [in-toto Envelope v1](https://github.com/in-toto/attestation/blob/main/spec/v1/envelope.md)：推荐 DSSE 签名，签名覆盖 `payload`（Statement）与 `payloadType`；消费者验签后才获得已认证的谓词内容。
- [in-toto Link v0.3](https://github.com/in-toto/attestation/blob/main/spec/predicates/link.md)：`subject` 对应步骤产物（products），`materials` 对应步骤输入（须带 `name` 与 `digest`），`command` 可选，`environment`/`byproducts` 为不透明字典。
- [SLSA Provenance v1.1](https://slsa.dev/spec/v1.1/provenance)：
  - `buildDefinition` 含 `buildType`、`externalParameters`（外部可控、不可信，下游必须校验）、`internalParameters`（平台内部可信参数）和 `resolvedDependencies`。
  - `runDetails` 含 `builder.id`、`invocationId`、`startedOn`/`finishedOn`、`byproducts`（如日志、已展开配置摘要）。
  - 信任来自 `builder.id` 代表的“忠实执行构建并记录 provenance 的受信实体传递闭包”；消费者必须只接受特定的 signer-builder 配对。
- [in-toto Test Result v0.1](https://github.com/in-toto/attestation/blob/main/spec/predicates/test-result.md)：
  - `subject` 为被测源工件（示例使用 `digest.gitCommit`）；必填 `result`（`PASSED | WARNED | FAILED`）与 `configuration`（测试配置 ResourceDescriptor 列表）；可选 `passedTests`、`warnedTests`、`failedTests`、`url`。
  - 验证策略负责核对预期配置与必过测试子集：例如部署到设备 A 的镜像只要求设备 A 对应的测试通过，设备 C 失败不阻塞 A。

**对 harness 的类比/建议**

- **支持提案**：`runAndRecord` 由真实执行器生成记录、不开放“调用方自报 exitCode=0 就写成功”的通用 writer，与 SLSA 的受信 builder 模型一致；`executionDefinitionDigest` 对应 Link/SLSA 对执行定义与配置的摘要绑定。
- **可借鉴增补**：`outcome` 除 `exitCode` 外增加显式状态；studio WU 策略维护预期检查集与实际执行检查集的对账（类比 Test Result 的 `configuration` + `passedTests`/`failedTests`）。
- **边界**：in-toto/SLSA 证明的是“经过认证的声明 + 受信 builder 报告”，不证明测试充分、无漏洞，也不防受信 builder 本身作恶。本地 runner 与被测命令同权限时，记录里的 `executionPath` 只是自报标签。

### 2.3 TAP 13：计划—实跑对账与空结果表达

**规范事实**

- [TAP 13 规范](https://testanything.org/tap-version-13-specification)：
  - `1..N` plan 必须出现且仅出现一次（开头或结尾），用于检查测试进程是否中途静默死亡。官方示例中 plan 为 `1..6` 却只输出 5 个测试点，harness 判为 `FAILED tests 1, 3, 6`。
  - 整个文件跳过写 `1..0 # Skipped: <原因>`；紧急中止写 `Bail out! <原因>`（例如依赖或数据库不可用）；单项跳过写 `# SKIP`，预期失败写 `# TODO`（`not ok ... # TODO` 不计为失败）。
  - 规范明确 harness 只解析 stdout，不读 stderr；文末 TODO 注明“Define the exit code of the process”，即 TAP 13 未标准化进程退出码语义。

**对 harness 的类比/建议**

- “预期集合 vs 实际集合”是独立维度：命令退出 0 可能意味着 0 个测试或缺测。harness 的 `evaluationComplete=true` 只表示已选集合评估完整；WU 完成策略需要自己的最低检查集对账。
- `Bail out!` 对应 `package.json` 损坏或 runner 启动失败：应标为 `unavailable`，而非测试 `failed` 或 `not_run`。
- **不借鉴**：不让 harness 解析 TAP/JUnit 文本来推断测试数量。当前 `PassesGate` 解析不到测试数就填 `passedTests=1` 已是过度承诺；证据层只承诺观察到的命令结果，测试充分性归项目策略。

### 2.4 Kubernetes / HTTP：条件写消除验证—提交间 TOCTOU

**规范事实**

- [Kubernetes API Concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/) 与 [API Conventions](https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md#concurrency-control-and-consistency)：
  - 客户端 PUT 携带先前读取到的 `resourceVersion`（对客户端不透明），服务端发现版本已变即返回 `409 Conflict`；冲突后客户端应重新 GET、重新应用变更再提交。
  - `resourceVersion` 当前底层基于 etcd `mod_revision`，但官方明确客户端不得依赖该实现细节。
  - [DeleteOptions.preconditions](https://kubernetes.io/docs/reference/kubernetes-api/common-definitions/delete-options/) 不满足时同样返回 409。
  - `status.observedGeneration` 只是异步控制器已观察到的 `metadata.generation`，用于判断状态是否过期，不是同步写锁。
- [RFC 9110 §13.1.1（If-Match）与 §15.5.13（412）](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1)：源服务器必须在执行方法前对 `If-Match` 做强比较（strong comparison），不满足返回 `412 Precondition Failed`，用于防止并行客户端造成“丢失更新”。

**对 harness 的类比/建议**

- 执行前后 HEAD 比对 ≈ 验证期间的并发修改检测，但验证结束到 WU 状态落库之间仍有窗口。
- 对未被现有 Delivery 腿锁和 HEAD 核验覆盖的写入路径，可接收 `expectedHead`（及 `expectedWuVersion`），在同一原子操作/事务中校验“WU 当前 HEAD 与状态未变”后才写完成；冲突时返回冲突并要求重读重验，而不是直接覆盖。已有锁覆盖的路径不重复增加 CAS。
- 不要把 `startedOn`/`finishedOn` 或文件 mtime 当并发版本号（时钟回拨、精度与人为 touch 均不可靠）；应使用单调递增的存储代际或不可变 commit SHA。

### 2.5 Bazel / Nix：缓存键边界、环境白名单与只读校验模式

**规范事实**

- [Bazel Remote Caching](https://bazel.build/remote/caching)：
  - action 由声明的输入、输出名、命令行和经 `--action_env` 白名单筛选的环境变量定义；action hash 索引结果元数据，CAS 存储输出文件。
  - 官方 “Known issues” 列出三类边界：
    1. 构建期间修改输入文件可能把无效结果上传缓存，需开启 `--experimental_guard_against_concurrent_changes`；
    2. 未白名单的环境变量不进入 action 定义，可能导致跨机误共享或漏命中；
    3. 不追踪工作区外的工具（如 `/usr/bin/` 下不同版本编译器会产生相同 action hash）。
  - 官方同时提醒：注意谁拥有远程缓存写权限，建议只允许 CI 写入。
- [Bazel 用户手册](https://bazel.build/versions/8.8.1/docs/user-manual)：
  - `--cache_test_results=auto`（默认）下，输入变化、标记 `external`、指定 `--runs_per_test` 或上次失败的测试会重跑。
  - `--check_tests_up_to_date` 不执行测试，只检查已有结果是否最新；无有效结果时记录 `NO STATUS` 并返回非零退出码。
- [Nix Reference Manual — Store Derivation](https://nixos.org/manual/nix/stable/store/derivation/index.html)：derivation 显式列出 `inputs`（被引用的 store 对象必须由创建者收集进 `inputs`）、`system`、builder/args/env；derivation 规范序列化后内容寻址得到 `.drv` store path。

**对 harness 的类比/建议**

- 支持提案“不引入完整 Bazel/Nix 缓存或沙箱”，只借两点：`executionDefinitionDigest` 绑定解析后的命令与相关 manifest/配置摘要；测试期间源文件变化使证据失效。
- 对 dirty workspace：只有确需跨调用复用时才建快照，且必须显式包含 tracked + untracked 源文件、排除 ignored 与 `.harness/` 等自身产物，否则证据一写就自我失效。不承诺复现完整系统环境。
- 借鉴 `--check_tests_up_to_date` 的职责分离：证据 reader 只读校验记录结构、subject 与结果，不触发执行，也不把“没跑/过期”包装成成功。

### 2.6 WHO 手术安全清单：N/A、独立复核与不可自动化边界

**规范事实**

- [WHO 新闻稿](https://www.who.int/news/item/24-06-2008-new-checklist-to-help-make-surgery-safer)：清单分 Sign in（麻醉前）、Time out（切皮前）、Sign out（离室前）三段，每段由清单协调员确认团队完成列明事项后才继续；Sign out 需核对器械、纱布与针头数量。
- [WHO 手术安全清单实施手册](https://www.who.int/publications/i/item/9789241598590)：清单条目设显式 `YES / NOT APPLICABLE` 选项；手册指出如某项检查或药物不适用，须在团队口头确认后勾选“not applicable”框，而非留空默认通过。

**对 harness 的类比/建议**

- `ran=[]` 若业务上确需放行（如纯文档 WU），应像 `NOT APPLICABLE` 一样记录“不适用原因 + 批准策略/人 + 时间”，而非靠空列表静默通过。
- 人工复核可类比 GitHub 的“最近一次可评审推送须由非推送者批准”及 base 变化导致 stale approval 失效。但人工 override 只能证明“有人显式承担了风险”，不能自动证明代码正确；同权限写入者同样能伪造签署字段，因此无对抗威胁时不引入签名，有对抗威胁时仅靠字段也不够。

---

## 三、当前提案反例检验与支持/推翻汇总

| 反例场景 | 当前提案的表现 | 跨领域证据给出的修正 |
| --- | --- | --- |
| prospective merge / base 前进 | 绑定 base + 前后 HEAD 只证明“旧 base 上的 WU HEAD 绿” | 记录实际被验组合（base + head），由 studio 策略决定是否要求 up-to-date 或合并前重验；勿把旧绿当新 base 的绿 |
| 验证后、完成写入前并发 HEAD 变化 | 前后 HEAD 比对发现不了这段窗口 | 先确认是否在现有 Delivery 腿锁与 HEAD 核验内；仅未覆盖窗口增加 `expectedHead` / WU 版本条件写 |
| 无命令 `ran=[]` / 部分检查 | 证据层无法区分“未要求”与“未跑成” | 显式 `not_run` / `unavailable`；策略层维护最低检查集，缺失不判通过 |
| 证据双写（旧 mtime 日志 + 新 JSON） | 旧消费者仍会把失败日志当绿 | 成功证据物理分离；旧格式迁移设版本与退出条件，不设永久双轨 |
| 外部 CI 导入 | `external-run` 只有 provider/runId/commit 标签 | 必须核对 CI 实际运行的 commit（PR head 或 merge group sha）与必需检查项；`skipped`/`neutral` 不自动等价本地受控通过 |
| 恶意同权限写入 / 被测脚本篡改证据 | 自报 `executionPath` 字符串无防伪力 | 明确定位为一致性证据；有对抗威胁才引入隔离执行或签名（signer-builder 配对） |
| 正常 no-op（空约束命中、无 Spec、纯文档变更） | 全局把 skip/empty 判失败会误伤 | 空选择保持合法；是否满足完成条件由业务策略显式裁决并留痕 |

**对当前提案的净判断**：

- **得到支持**：三面分离、`runAndRecord` 真实执行产生记录、失败与成功证据分离、按路径选 subject、通用 MCP 不授权完成、暂缓签名与原生 evaluator 重写。
- **需要修正/补强**：
  1. `outcome` 增加显式状态字段，不让 `exitCode: 0` 单独代表“验证通过”；
  2. 审计 studio 完成写入是否全部处于现有腿锁/HEAD 核验内；只给未覆盖窗口补条件写，不默认新增 CAS；
  3. 明确区分 WU HEAD 的提交评审证据与 mergeCommit 的最终交付证据，避免“绑定了 base”被误读为“已验证 prospective merge”；当前已有合并后目标验证。

### 3.1 各来源结果语义到统一 `status` 的映射（建议）

| 来源观察 | 原领域含义 | 建议映射到 `VerificationRecord.outcome` | 不应映射为 |
| --- | --- | --- | --- |
| 命令真实执行且退出码 0 | 该命令本次通过（不证明覆盖充分） | `status: 'passed'`，`exitCode: 0` | 业务 WU 自动可完成 |
| 命令真实执行且退出码非 0（含测试断言失败） | 检查失败 | `status: 'failed'`，`exitCode != 0` | 仅凭日志文件存在判通过 |
| 无命令可选、清单未触发、被策略跳过 | 未执行任何验证 | `status: 'not_run'`，附原因 | `passed`（除非策略显式豁免） |
| 配置损坏、runner 启动失败、依赖缺失（TAP `Bail out!`） | 验证不可用 | `status: 'unavailable'`，附诊断引用 | `failed`（测试未跑）或 `not_run` |
| 执行被取消或超时（GitHub `cancelled`/`timed_out`） | 未完成有效验证 | `status: 'unavailable'`（或单列 `cancelled`） | `passed` |
| 外部 CI 报 `skipped` / `neutral` | 平台按配置跳过或中性结束 | 保留外部原始结论；本地策略决定是否接受 | 自动等价本地受控执行通过 |

### 3.2 跨领域机制与“第一性五条件”的对应边界

| 第一性条件 | 可借鉴的跨领域机制 | 仍然不能解决的部分 |
| --- | --- | --- |
| 覆盖 | TAP plan 对账、in-toto `configuration` + `passedTests`、GitHub required checks | 检查集本身是否合理、是否漏掉关键场景，属项目/业务策略 |
| 执行 | `runAndRecord` 真实执行、TAP `Bail out!`、Bazel `NO STATUS` | 被测命令本身是否空转（如脚本只 `exit 0`），需项目策略与代码评审 |
| 结果 | 显式 `status` 与 `exitCode` 分离、SARIF/XACML 不将未知默认为允许 | 退出码 0 不代表需求正确或无缺陷 |
| 主体 | in-toto digest subject、SLSA builder、GitHub merge group SHA、K8s CAS | 同权限进程可伪造本地记录；未跟踪文件与测试期改动需显式快照/失效规则 |
| 政策 | WHO 显式 N/A + 人工签署、GitHub 分支保护与来源绑定 | 人工 override 不能自动化为“证明正确”，只能留下可审计的责任记录 |

---

## 四、推荐最小采用集与不采用集

**最小采用集（建议进入 Phase 0 / Phase 1）**

1. `runAndRecord` 真实执行 + 失败诊断与成功证据物理分离 + 旧日志版本化退出。
2. 记录最小结构：
   - `subject`：WU 路径含 base、pre/post HEAD（若验证了 prospective merge 可另记 `testedMergeCommit`）；本地 dirty 仅在需要复用时用显式 workspace snapshot；外部 CI 用 provider + runId + commit。
   - `invocation`：脱敏后的 `resolvedCommand` + `executionDefinitionDigest`。
   - `outcome`：`exitCode` + 显式 `status`（`passed | failed | not_run | unavailable`）。
3. 区分 agent `action=complete`（进入 in_review）与最终 WU `done`。当前最终交付已有 `not-run/passed/failed/unavailable` 和 unavailable+人工 L3；是否需要为提交评审另设最低检查集由产品裁决，不把现有 staged flow 误判成最终假绿。
4. 复用 studio 现有 Delivery 腿锁、HEAD 核验与 Assignment fencing；只有实测到未被这些机制覆盖的完成写入窗口时，才补 expectedHead/WU 版本条件更新。
5. 证据 reader 只读、严格校验 schema/subject/outcome，不触发执行。

**不采用集（当前阶段无真实收益）**

1. 完整 in-toto / DSSE 签名与 SLSA builder 体系：无独立信任域与同权限对抗需求时不引入。
2. GitHub 式 merge queue 或 harness 内建 prospective-merge 编排：属于 CI/业务合并策略，非 harness 职责。
3. Bazel/Nix 式全依赖内容寻址、CAS 缓存或沙箱：只借显式输入边界与并发变更失效原则，不建通用构建系统。
4. TAP/JUnit 输出解析来推断测试数量或覆盖率：超出一致性证据边界，易制造“测试充分”的假象。
5. 把 `skipped`/`neutral`/`not_run` 全局映射为通过或全局映射为失败：均应由具体业务策略裁决。

---

## 五、仍需产品裁决项

1. **Q9（无命令能否提交评审）**：当前 agent `complete` 只进入 in_review；最终交付已将无目标验证记为 unavailable，且只有人工 L3 能接受。需要裁决的是是否还要在“进入评审”前阻断，而不是把现状描述成“未验证直接 done”。
2. **Q10（最低检查集）**：`test`/`typecheck`/`lint` 是否必须全有，还是按 WU 类型配置？缺失脚本是 `not_run` 还是允许的策略裁剪？最终人工 L3 例外是否保留？
3. **Base 前进策略（新增）**：当前已有合并后目标验证；若要求失败候选不先进入目标分支，才需要另评 prospective merge 验证或 merge queue，不能把它写成当前完全缺失的能力。
4. **原子完成写入（新增）**：先审计现有 Delivery 腿锁、目标 HEAD 核验和 Assignment fencing 的覆盖；只有发现锁外窗口才补 CAS，并裁决冲突后的重验/降级行为。
5. **Q7（签名与威胁模型）**：是否把“同 OS 权限恶意 agent 篡改证据”列为威胁？若是，仅靠 harness 记录格式无解，需要独立 runner 身份或签名。

---

## 六、结合 studio 当前实现的二次纠偏

跨领域类比不能直接替代本地流程核对。当前代码已有以下保证：

1. agent `action='complete'` 进入 `in_review`，不是最终 `done`：`studio/apps/api/src/modules/agent-loop/loop/loop-record-events.ts:157-176`。
2. 代码 WU 评审通过后在合并目标目录重跑验证：`studio/apps/api/src/modules/workunit/merge-on-review-pass.ts:16-34,502-586`。
3. `WorkUnitMergeReceipt` 已绑定 mergeCommit/sourceCommit/targetBranch，验证状态已有 `not-run | passed | failed | unavailable`：`studio/apps/api/src/modules/workunit/workunit.types.ts:21-41`。
4. 最终接受口径已经是 passed，或 unavailable + 人工 L3：同文件 `:67-82`；对应端到端测试见 `studio/apps/api/src/modules/workunit/__tests__/merge-on-review-pass.test.ts:1333-1367`。
5. 合并与验证由 Delivery 腿锁保护，另有 Assignment fencing 和冲突提案的来源/目标 HEAD 核验。

因此：

- `ran=[]` 进入评审不是最终假绿；是否需要在更早阶段阻断，是流程严格度选择。
- 最终交付的主体已经是 mergeCommit，不只是 WU HEAD；主文档应把提交评审证据与最终交付回执分开。
- 不建议为已有保证重新发明显式状态机、CAS 或 merge queue。真正新增的 P0 仍是通用 PassesGate 失败证据；其他改动按具体未覆盖窗口立项。

---

## 七、无法完全核实的事项

- WHO 实施手册 IRIS PDF 在本机直接下载超时；N/A 须口头确认的规则来自 WHO 官方页面及搜索索引对该手册的原文摘录，未逐页核对 PDF 全文。
- GitHub 官方文档未逐项展开 `skipped` job 报 `Success` 在经典 branch protection 与 rulesets 并存时的所有边角差异，本文仅按官方文档一般规则陈述。
- 未检索到 FAA 检查清单中比 WHO 更直接适用于软件证据模型的公开一手条款，故第 2.6 节仅采用 WHO 一手资料。
