# harness 从零重写架构评估与 studio 影响（2026-12-13 跨领域复核版）

> **文档性质**：架构评估提案 / 研究记录，不是新 ADR。ADR-0043～0046 已接受并实施的内容以对应 ADR 和当前代码为准；本文新增的修正建议如需实施，应另起裁决。
> **调查基准**：harness `2e35cd7`，studio `4b686097`，不是已发布的 v5.1.0。
> **方法**：核对当前源码、测试、ADR 与 studio 接线；在临时目录用当前 `dist` 真实执行失败测试和后续约束检查；以“当前方案错误”为前提做反对者复核，实测 Git 对未跟踪文件的覆盖边界；按“覆盖、执行、结果、主体、政策”五个第一性条件复核收益与副作用；最后用 GitHub、in-toto/SLSA、TAP、Kubernetes/HTTP、Bazel/Nix、WHO 的一手资料做跨领域反例检验，详见 `docs/2026-12-13-cross-domain-verification-evidence.md`。
> **验证边界**：只运行了针对性真实复现，没有运行完整 Jest 套件。local-rag 工具不可加载，历史意图以仓内 ADR 和现有考古稿为依据。
> **路径口径**：行内路径相对 harness 仓根；跨仓路径以 `studio/` 开头。

---

## 一、修订后的结论

### 1.1 核心判断

**失败测试产生假绿这一缺陷成立，但“因此需要围绕统一 changeSet 摘要重构 harness”不成立。**

当前更合理的方案是把三件事分开：

1. **检查事实**：现有 `ProjectHarness` + `RunFactReport` 继续承担，不急着原生重写 evaluator。
2. **验证证据**：用窄的 VerificationEvidence 执行与读取契约修复生产者/消费者一致性。
3. **业务完成授权**：studio 继续直接消费受控 WU 验证结果，不让通用 MCP 检查充当完成许可证；区分 agent 提交评审与最终 WU 交付，是否要求“进入评审前必须有验证命令”仍由产品裁决。

一个“允许完成”的结论必须分别回答五个问题：

- **覆盖**：必需检查是否进入执行集合，最低检查集是什么？
- **执行**：检查是否真实运行，没跑是否被明确标为 not_run？
- **结果**：成功、失败、未知是否互不伪装？
- **主体**：结果是否对应当前这份代码？
- **政策**：哪个业务方有权放行，例外是否显式可审计？

证据结构化和 HEAD 绑定只解决其中一部分，不能替代覆盖与执行政策。

从零设计时仍保留一个 `ProjectHarness`、两个窄入口：

```ts
checkConstraints(request)
validateCheckpoints(request)
```

但这只是约束与 Checkpoint 的执行面，不代表 harness 所有能力，也不要求为了它替换当前所有实现。

### 1.2 反对者复核推翻或削弱的判断

| 原判断 | 复核结论 |
|---|---|
| 通用链假绿说明 studio 主完成链也受影响 | **不能外推。**studio 主 WU 完成守卫直接消费受控验证结果，不经过通用 MCP。 |
| `ran=[]` 时 `action='complete'` 等于未验证直接最终完成 | **撤回。**该动作只进入 `in_review`；评审通过后还会合并并重跑目标目录验证，最终交付接受 `passed`，或 `unavailable + 人工 L3`。是否允许无命令进入评审是流程严格度问题，不是已确认的 P0。 |
| studio 需要新建最终验证状态和 mergeCommit 回执 | **撤回。**`WorkUnitMergeReceipt` 已绑定 mergeCommit/sourceCommit/targetBranch，并已有 `not-run/passed/failed/unavailable`。 |
| `design_request` 得到空 `items` 本身就是假绿 | **撤回。**trigger 未命中产生空清单是明确设计；问题只在于把该结果误用作完成授权。 |
| 所有验证都必须绑定统一 changeSet digest | **推翻。**Git diff 漏未跟踪文件，证据落盘还会改变工作区；不同阶段需要不同 subject，最终交付主体是 mergeCommit。 |
| 应默认新增条件写和 merge queue | **推翻默认建设。**studio 已有 Delivery 腿锁、HEAD 核验与 Assignment fencing；只有发现锁外写入窗口才补条件写。只有要求失败候选不得先进入目标分支时，才另评 merge queue 或预合并候选验证。 |
| 五轴事实必须立刻改为原生执行结果 | **降级。**当前投影尚未发现独立误判证据，先修证据错误，不为结构整洁重写。 |
| block 抛错是当前最重要的执行债之一 | **降级。**这是明确保留的 #119 兼容契约；新接口默认 collect 已提供完整事实出口。 |
| 知识库原子写、锁和恢复仍待实施 | **撤回。**ADR-0043 与当前代码已经完成。 |
| CLI 所有 `skip -> 0` 都应收紧 | **推翻全局改法。**无 Spec、已退役、用户取消等本来就是正常 no-op，应按命令语义区分。 |

### 1.3 修订后的优先级

- **P0**：修复 PassesGate 失败输出被当成成功证据的确定性缺陷，并补行为反例；这是本轮唯一已确认的 P0 代码缺陷。
- **产品决策**：代码 WU 无验证命令、配置损坏或最低检查集未满足时能否进入评审；最终交付已有目标目录重验及 `unavailable + 人工 L3` 例外。
- **P1**：收窄通用 MCP `allowed` 的用途；完成授权只走有真实业务上下文的专用路径。
- **P1**：提交评审的过程证据可绑定 WU/base/执行前后 HEAD/checks；最终交付继续以现有 mergeCommit 回执为准，不重复建状态机。
- **P1**：补齐 Git 对未跟踪文件等真实取证缺口，不引入笼统的全工作区哈希。
- **P2**：包根快捷函数经兼容 Adapter 收口到 `ProjectHarness`，用类型和测试收紧现有事实模型。
- **按缺口再做**：仅对实测未被现有锁覆盖的写入窗口补条件写；只有产品要求失败候选不得先进入目标分支时才评估 merge queue。
- **暂不做**：原生 evaluator 重写、知识库重做、统一 fail-fast 改造、完整签名/缓存/沙箱体系、TAP/JUnit 内容解析。

---

## 二、刻意设计、已落地能力与历史包袱

### 2.1 判断口径

不能凭代码年龄判断债务。只有以下情况才构成历史包袱：

- 当初服务的问题已经消失；
- 当前实现违背了明确的产品目标；
- 新旧两套机制并存且已经产生可证明的错误；
- 为假想消费者保留的复杂度超过真实收益。

有 ADR 背书、当前仍有消费者、仍解决真实问题的机制，默认是刻意设计。

### 2.2 必须保留的刻意设计

| 设计 | 依据 | 处理 |
|---|---|---|
| 产品“四件事、三不做” | `docs/adr/0031-harness-first-principles-positioning.md:13-18` | 不做执行沙箱、生产编排和应用内容。 |
| 真实 checker 注册闭环 | ADR-0029；`src/core/constraints/checker.ts` | 未注册 gate checker 继续报错，不默认通过。 |
| 关停 prompt 注入层 | ADR-0029 | 不恢复三层命名、文本约束和注入段。 |
| Gate / Checkpoint 产品分工 | `docs/adr/0036-gates-vs-checkpoint-division.md:18-28` | 可共享事实原语，不合并产品。 |
| run 级 `RunEnv` / `GitEvidence` | ADR-0023 | 保留入口构造、显式下传、跑完即弃。 |
| 损坏配置 fail-fast | ADR-0040 | 缺失与损坏分开，禁止空 catch 吞错。 |
| 知识家具与人审治理 | ADR-0034 | 家具归 harness，知识正本和消费编排归 studio。 |
| CLI 注册表与统一退出码出口 | `bin/harness.js:8-17,29-55` | 保留结构，只按具体命令修政策。 |
| 显式公共导出与减法纪律 | ADR-0038；`src/index.ts` | 禁 `export *`，CLI 可达不等于必须导出。 |

### 2.3 已经落地，不再列为重写工作的能力

- **知识库存储加固**：ADR-0043 已提供原子替换、跨进程写锁、journal 崩溃恢复、索引 generation、漂移检测与 rebuild；实现见 `src/knowledge/store.ts`、`src/knowledge/atomic-write.ts`、`src/knowledge/write-lock.ts`。
- **副作用授权与观察代际**：ADR-0045 已统一约束和 Checkpoint 的命令策略，并在真实命令完成后使文件缓存失效；见 `src/core/run-facts/run-factory.ts:120-150`。
- **五轴事实与政策分离**：ADR-0044 已提供 `ProjectHarness`、`RunFactReport`、`ReasonCode` 和政策 Adapter 边界。
- **trace v2 与治理基线**：ADR-0046 已区分 not_applicable、unknown、not_run、failed，不应重新设计成另一套统计模型。

### 2.4 不应误删的内容

- 测试多不是债；问题是关键反例是否被覆盖。
- ADR、CHANGELOG 和 superseded 文档是决策墓碑，不是运行时负担。
- SDD 与知识库两个 index-generator 服务不同数据模型，不为数量好看而合并。
- `RunEnv`、`GitEvidence` 是窄接口，不是插件容器；不引入 DI、热插拔或事件总线。
- Gate 与 Checkpoint 并存是 ADR-0036 的明确裁决。

### 2.5 不要复活的历史机制

自动进化子系统、第二约束拦截器、`HookPipeline`、文本注入、工作流引擎资产、声明式 Gate 配置和旧知识健康评分均有明确删除理由。详见 `docs/2026-12-08-architecture-history.md`。

---

## 三、仍然成立的 P0：证据假绿

### 3.1 代码事实

1. `PassesGate` 已根据退出码算出 `passed`，但无论成功失败都调用 `generateEvidence()`：`src/core/validators/passes-gate.ts:168-199`。
2. `generateEvidence()` 将输出写进 `.harness/evidence/test-*.log`，没有结构化保存退出码或验证主体：`src/core/validators/passes-gate.ts:202-214`。
3. `noCompletionWithoutVerification` 只扫描文件与 mtime：`src/core/constraints/checkers/no-completion-without-verification.ts:48-69`。
4. 时间条件满足后直接 `return true`：`src/core/constraints/checkers/no-completion-without-verification.ts:103-144`。

文件头明确把“不读内容、防伪”留作当时非目标（同文件 `:15-17`）。但“不防恶意伪造”与“把已经知道的失败结果当成功”是两件不同的事；后者即使在非对抗威胁模型下也是正确性缺陷。

### 3.2 真实复现

在临时项目目录执行确定以退出码 1 结束的命令，再调用当前 `ProjectHarness.checkConstraints()`：

| 观察项 | 实测结果 |
|---|---|
| `PassesGate.runTests()` | `passed=false` |
| 证据目录 | 仍生成一个 `test-*.log` |
| 随后的 `no_completion_without_verification` | `finding='pass'` |
| 整份事实报告 | `evaluationComplete=true` |

临时目录已清理。现有端到端测试 `src/core/constraints/checkers/__tests__/no-completion-without-verification.test.ts:210-226` 只覆盖成功路径，没有覆盖失败命令。

### 3.3 影响半径必须收窄

上述复现证明的是**通用 harness/MCP 检查链存在假绿**，不证明 studio 主 WU 完成链也经过这里。

studio 提交评审守卫的顺序是：

1. 有未提交改动则降级：`studio/apps/api/src/modules/agent-loop/completion-gates.ts:424-458`；
2. 检查相对 base 是否有提交：同文件 `:472-498`；
3. 直接调用受控 `runWuVerification()`：同文件 `:522-568`；
4. 失败降级，全绿才写 `verifyReport` 和 L1 attestation。

受控验证链还会：

- 校验 WU 专属 worktree：`studio/apps/api/src/core/wu-verification.ts:106-115`；
- 只接受固定检查名，命令与环境由服务端决定：`studio/apps/api/src/core/host-execution-policy.ts:66-92`；
- 只有全绿且确有命令执行才写证据：`studio/apps/api/src/core/wu-verification.ts:119-130`。

因此，P0 是对通用证据契约的确定性修复，不是宣称 studio 主完成链已经失效。

### 3.4 必须区分提交评审与最终交付

agent `action='complete'` 只把 WU 推进到 `in_review`，不是最终 `done`：`studio/apps/api/src/modules/agent-loop/loop/loop-record-events.ts:157-176`。代码 WU 评审通过后的现有流程还包括：

- 在合并目标目录重跑验证：`studio/apps/api/src/modules/workunit/merge-on-review-pass.ts:16-34,502-586`；
- `WorkUnitMergeReceipt` 绑定 mergeCommit/sourceCommit/targetBranch，并记录 `not-run | passed | failed | unavailable`：`studio/apps/api/src/modules/workunit/workunit.types.ts:21-41`；
- 最终只接受 `passed`，或 `unavailable + 人工 L3`：同文件 `:67-82`；端到端测试见 `studio/apps/api/src/modules/workunit/__tests__/merge-on-review-pass.test.ts:1333-1367`；
- Delivery 腿锁、来源/目标 HEAD 核验和 Assignment fencing 已保护合并与验证边界。

所以不能根据通用链假绿或提交评审无命令，推断 studio 最终交付也无验证。最终主体已经是 mergeCommit；WU HEAD 只是提交评审的过程证据。

### 3.5 仍待裁决的覆盖政策：ran=[] 能否进入评审

当前 `resolveVerifyCommands()` 只选择项目实际存在的 `test/typecheck/lint` 脚本；读取或 JSON 解析失败也返回空命令列表：`studio/apps/api/src/core/wu-verification.ts:85-99`。

`runWuVerification()` 对空命令返回 `{ ran: [], source }`，没有 failure；对应测试明确称为“跳过验证维持现状”：`studio/apps/api/src/modules/agent-loop/__tests__/wu-verification.test.ts:176-183`。

提交评审守卫对 `ran=[]` 不写 verifyReport 或 attestation，但保留 `action='complete'`：`studio/apps/api/src/modules/agent-loop/__tests__/completion-gates.test.ts:252-261`。这证明的是**可以进入评审**，不是未经最终验证就完成交付。

仍需产品裁决：

1. **没有可执行验证命令的代码 WU，是否允许进入评审？**最终交付已有目标重验和人工 L3 例外；是否在更早阶段阻断，是流程严格度与评审成本的取舍，不是已确定的 P0。
2. **最低检查集是什么？**当前“存在的脚本全绿”不等于测试、类型检查和 lint 都已执行。只有部分脚本时，是否足够应由项目或 WU 类型政策明确表达。
3. **人工 L3 例外是否保留？**它能表达显式承担风险，但不能被描述成自动证明代码正确。

配置损坏不应与“没有配置”共用空列表。前者是 unavailable，后者是 not_run；二者都不能被描述为验证通过，是否允许进入下一阶段由对应阶段政策决定。

---

## 四、反对者找到的证据反例与边界

### 4.1 Git diff 不是完整变更集

当前 `GitEvidence` 使用 `git diff --cached`、`git diff --name-only` 等命令：`src/core/constraints/git-evidence.ts:38-53,70-74`。

临时 Git 仓库实测：同时修改 tracked 文件并新增 untracked 文件时：

```json
{
  "status": ["M tracked.txt", "?? untracked.txt"],
  "unstagedNames": ["tracked.txt"],
  "unstagedDiffContainsUntracked": false
}
```

因此“改成服务端跑 Git”仍不能自动解决范围可信问题。未跟踪文件、ignored 文件、二进制内容、符号链接、submodule 和删除文件都需要明确口径。

### 4.2 全工作区摘要会自我失效

证据写在项目内 `.harness/evidence/`。如果摘要包含所有未跟踪文件：

1. 测试前计算摘要；
2. 测试通过；
3. 写入证据；
4. 工作区摘要改变；
5. 刚写的证据立即过期。

构建产物、测试快照和 trace 也有同类问题。必须区分被测试源文件、生成输出和 harness 内部文件，不能笼统哈希整个工作区。

测试过程中若真实源文件被修改，则证据应变为 unknown 或要求重跑；若只生成约定输出，则输出不应改变验证 subject。这个边界无法靠一个 `git diff` 哈希自动获得。

### 4.3 命令字符串和 policyHash 绑定不了实际测试内容

`npm test` 的实际脚本来自项目 `package.json`：`src/core/validators/passes-gate.ts:41-71`。

当前 `policyHash` 只包含 merged constraints 与执行选项：`src/core/run-facts/run-factory.ts:79-100`。所以命令仍是 `npm test`、policyHash 也没变时，项目脚本可能已经不同。

若需绑定执行定义，应记录解析后的命令与相关 manifest 摘要，而不是复用约束 policyHash。依赖、环境变量和外部服务仍需单独声明信任边界，不能假装一个 configHash 覆盖了全部环境。

### 4.4 退出码为零不等于测试充分

项目可以声明一个实际不执行测试但退出 0 的命令。当前 `PassesGate` 在成功但解析不到测试数量时，甚至可能给出 `passedTests=1`：`src/core/validators/passes-gate.ts:119-128`。

验证证据最多证明：

> 某个已解析命令在某个 subject 上以退出码 0 结束。

它不证明测试覆盖率、需求正确性或环境可复现性。测试选择和质量仍是项目策略。

### 4.5 空结果不是天然错误

`src/core/run-facts/__tests__/project-harness.test.ts:84-92` 明确规定：`design_request` 不命中约束时，`items=[]`、`evaluationComplete=true`。

所以：

- 对“查询 design request 有哪些约束”而言，这是正确结果；
- 对“证明某个代码 WU 可以完成”而言，这个通用结果不够。

修复点是**结果用途和业务授权边界**，不是强迫空清单变为失败。

### 4.6 无签名记录不是抗恶意写入的安全凭证

本地结构化记录能减少失败误用、旧结果重放和意外混用，但同 OS 权限的写入者仍可修改记录。`runner`、`executorId` 等字符串不能自行证明来源。

若威胁模型包含同权限恶意写入，需要已有的隔离执行路径或签名；否则应把记录称为一致性证据，而不是安全证明。

---

## 五、修订后的目标架构

### 5.1 三个面，不再混成一个问题

```text
A. 通用检查事实
   ProjectHarness / RunFactory / RunFactReport
   回答：声明范围内，各项检查跑成什么结果？

B. 验证证据
   VerificationEvidence runAndRecord + reader + 外部记录导入
   回答：哪个执行路径，对哪个 subject，跑出的真实结果是什么？

C. 业务阶段授权
   studio 提交评审守卫 + 最终 mergeReceipt 政策
   回答：当前阶段要求的验证是否发生，这个 WU 能否进入评审或最终交付？
```

A 可以消费 B，但 A 的通用 `allow` 不能自动升级成 C。C 可以直接使用受控验证结果，不必经由通用 MCP 或共享日志反推。

### 5.2 保留 ProjectHarness 与 RunFacts

五轴分工继续成立：

| 轴 | 归属 |
|---|---|
| `execution` | harness core |
| `finding` | harness core |
| `severity` | harness rule |
| `policyOutcome` | CLI/MCP Adapter |
| `canProceed` | studio |

当前 `runConstraintChecks()` 从旧结果投影成事实：`src/core/run-facts/constraint-run.ts:48-61`。这属于可维护性债，但目前没有独立证据证明投影本身造成了新的误判，因此不再把“原生 evaluator”列为前置工作。

近期只做两件低成本收紧：

- 用判别联合或构造器保证 `execution/finding/severity/reasonCode` 的合法组合；
- 明确 `evaluationComplete` 只表示**本次已选择项目**的完整性，不证明选择范围由可信来源决定。

### 5.3 新增窄的 VerificationEvidence 契约

不要让每个生产者继续手写“某种日志就算证据”，也不要公开一个“接收调用方自报 exitCode=0 就写成功记录”的通用 writer。后者只是把自报日志换成自报 JSON。

已知生产者至少包括：

- harness `PassesGate`；
- `studio/scripts/verify.mjs`；
- studio `runWuVerification`。

建议提供三类不同能力：

- `runAndRecord()`：执行器真实运行命令，并根据自己的观察生成记录；是本地成功证据的主要来源。
- `reader`：只读校验记录结构、结果和 subject，不接受任意文件作为成功证明。
- 外部 CI 导入：独立入口和信任等级，不能与本地真实执行混为同一来源。

writer 尽量内部化。记录最小事实：

```ts
type VerificationSubject =
  | { kind: 'local-execution'; invocationId: string }
  | { kind: 'git-commit'; commit: string; base?: string }
  | { kind: 'workspace-snapshot'; digest: string; algorithm: string }
  | { kind: 'external-run'; provider: string; runId: string; commit?: string };

interface VerificationRecord {
  schemaVersion: 'harness-verification/v1';
  subject: VerificationSubject;
  invocation: {
    resolvedCommand: string;
    executionDefinitionDigest: string;
  };
  outcome: {
    status: 'passed' | 'failed' | 'not_run' | 'unavailable';
    exitCode?: number;
    reason?: string;
  };
  executionPath: 'passes-gate' | 'studio-verify' | 'studio-wu' | 'external-ci';
  startedOn: string;
  finishedOn: string;
}
```

约束：

- 失败输出可以保留，但与成功证据物理分开，不能进入成功证据集合。
- 旧日志可供人排查；作为 required 成功证明时必须经过明确版本迁移，不能无限双轨。
- `executionDefinitionDigest` 针对解析后的实际执行定义，不冒充完整环境摘要。
- `resolvedCommand` 只记录必要的可展示形式；本地路径和敏感参数应省略或脱敏，摘要不能替代内容审查。
- 无法解析、字段缺失、`status != 'passed'`、已启动进程退出码非零或 subject 不匹配均不能通过。
- `not_run` 与 `unavailable` 可以没有 exitCode；显式状态与退出码共同防止把跳过、基础设施故障和测试失败混成一种结果。
- 信任来自实际调用路径和隔离边界，不来自记录里的自报字符串；不解析 TAP/JUnit 输出推断测试充分性。

### 5.4 subject 按阶段与执行路径选择

**本地一次性执行：只代表本次调用。**没有跨调用复用需求时，记录本地 invocation 身份即可，不为了形式完整制造 changeSet digest。

**studio 提交评审：WU HEAD 是过程证据。**提交评审守卫已经先要求工作区干净、确认有提交，再执行验证。因此 `verifyReport` / attestation 适合绑定 WU ID、base revision、执行前后 HEAD、实际检查集合与最低检查集判定。执行前后 HEAD 不一致时，证据对应关系不可判定，应重跑或显式降级。

**studio 最终交付：现有 mergeCommit 回执是最终主体。**评审通过后已经在合并目标目录重跑验证，回执已绑定 mergeCommit/sourceCommit/targetBranch，最终接受口径已有 `passed` 或 `unavailable + 人工 L3`。本方案不另建一套最终状态机，也不把 WU HEAD 的过程绿冒充合并结果的绿。

WU HEAD 绑定仍可能带来小变化后重跑；路径豁免属于业务政策。它也不能补救 `ran=[]`：没有执行时首先解决覆盖政策，而不是为“未验证”增加摘要。

**并发边界先复用现有锁。**执行前后 HEAD 比对不能发现验证结束到状态写入后的所有变化，但 studio 已有 Delivery 腿锁、HEAD 核验与 Assignment fencing。只有实测发现未被这些机制覆盖的完成写入窗口，才增加 `expectedHead` 或存储版本条件写；不默认新建 CAS 子系统。

**base 前进策略按产品要求选择。**GitHub merge queue 证明“最新 base + 候选”的 prospective merge 有独立价值，但 studio 已有合并后的目标目录验证。只有要求失败候选不得先进入目标分支时，才另评预合并候选验证或 merge queue。

**本地已提交检查：绑定 HEAD/tree。**

**本地未提交检查：只有确实需要跨调用复用时才建立 workspace snapshot。**快照必须明确包含 tracked 与 untracked 源文件、排除 ignored 和 harness 内部产物，并处理测试期间的源文件变化。不能提供该快照时，证据只代表本次直接执行结果，不应被包装成可复用的安全证明。

**外部 CI：绑定 provider run 与 commit。**必须保留外部原始结论，不能把 `skipped`/`neutral` 自动等价成本地受控执行通过；是否验签按实际信任需求决定。

### 5.5 通用 MCP 不再承担完成授权

`studio/apps/api/src/modules/mcp/safety.tools.ts:33-41` 当前从请求读取 operation，这可以保留为声明式查询输入。

但返回成功只能说明：

> 在调用方声明的范围里，本次选中的检查通过。

它不能单独说明某个 WU 可以完成。目标接口直接返回 facts，不返回泛化 `allowed`；兼容期可增加 `selectedChecksSatisfied` 并给旧字段加弃用说明，完成路径禁止消费旧字段。

MCP 是外部工具接口，仓内搜不到消费者不等于没有消费者。直接改名或改变旧 `allowed` 的含义会破坏外部 agent，必须先记录用途、版本化并设定退出条件，不能把兼容改名当成无成本操作。

提交评审继续使用 `runCompletionGuards()` 的直接验证结果，最终交付继续使用现有 mergeReceipt；是否给提交评审增加最低检查集与 not_run 阻断，由产品单独裁决。

### 5.6 block、CLI skip 与知识库的边界

- `block` 抛 `ConstraintViolationError` 是 #119 兼容契约：`src/core/constraints/checker.ts:422-434`。新消费者用默认 `collect`，不为删除旧契约而重写执行器。
- `FailFastStopped` 没有生产发射点可作为小清理，但不构成 P1 架构问题。
- CLI `skip` 同时承载无 Spec、已退役、用户取消和只读未执行：`src/cli/commands/` 多处使用。只有“CI 中必需验证未完成”应新增明确失败/incomplete 映射，不能全局把 skip 改成非零。
- 知识库维持 ADR-0043 已落地实现，不在本轮重写范围内。

---

## 六、对比现状：收益、副作用与净判断

ProjectHarness、RunFacts、知识库加固、观察代际和 studio 政策 Adapter 已经存在；studio 的提交评审/最终交付分阶段、mergeCommit 回执、目标目录重验、`unavailable + 人工 L3`、Delivery 腿锁与 HEAD 核验也已经是现状基线，不应再计作本方案收益。真正的增量及代价如下。

| 增量改动 | 带来的优化 | 主要副作用 / 成本 | 净判断 |
|---|---|---|---|
| VerificationEvidence 执行与记录契约 | 消除失败证据假绿；统一生产/消费口径；支持主体绑定与审计 | 旧证据失效后需重跑；跨仓版本排序；schema/测试维护；摘要误判与命令脱敏 | **明确净收益，P0；但记录必须由真实执行产生。** |
| 提交评审阶段显式区分 not_run/unavailable | 不再把无命令与配置损坏混为一谈；评审者能看清覆盖情况 | 若同时阻断，无测试项目无法进入评审；review/override 增多；需定义最低检查集 | **先产品裁决；最终交付已有验证与人工例外，不重复定为 P0。** |
| 提交评审记录绑定 WU/base/前后 HEAD/checks | 防跨提交复用过程证据；提高审计准确性；避免 dirty digest 复杂度 | HEAD 小变化也可能重跑；需处理验证期间提交；不证明测试充分或最终合并结果 | **P1 可选增强；最终交付仍以现有 mergeCommit 回执为准。** |
| 收窄 MCP allowed | 防止声明式查询被误用为完成许可；空 items 保持合法 | 外部消费者不可穷举；兼容期双字段；专用授权接口增加 | **方向正确，版本化弃用，不直接改名。** |
| 补未跟踪文件清单 | 新文件进入新鲜度与扫描范围 | 大仓库枚举成本；无关文件造成过期；内部产物排除复杂 | **P1 先补清单，不默认哈希所有内容。** |
| 快捷函数收口 ProjectHarness | 消除 ADR 与实现不一致；装配同源 | customConfig/onTrace/旧返回形状/throw 契约均有兼容成本 | **P2，经 Adapter 或弃用，不是直接换调用。** |
| 保留 RunFacts 投影 | 避免无证据重写；复用现有接线和测试 | 新旧模型并存；兼容层可能永久化 | **暂时保留，以使用指标和退出条件防永久化。** |
| CLI 仅收紧必需项未完成 | CI 能识别未验证；正常 no-op 不受误伤 | 新结果 kind 与交互/CI 政策增加测试矩阵 | **P2，独立于 P0。** |
| 默认新增 CAS / merge queue | 在确有锁外窗口或预合并门禁要求时补对应缺口 | 与现有锁、状态及合并流程重复；冲突和运维成本增加 | **不默认采用；先证明现有机制未覆盖的真实场景。** |

严格化最大的共同副作用是：过去静默通过的流程会集中变成重跑、review 或 override。必须观测重试率、review 率、规则禁用率和 override 率，避免用户为了恢复吞吐转向更宽的绕过路径。

---

## 七、当前技术债重新排序

| 优先级 | 项目 | 证据 | 处理 |
|---|---|---|---|
| P0 | 失败测试输出可被当成成功证据 | 已真实复现；`passes-gate.ts:186-199` + checker `:48-69,126-144` | 真实执行后生成结构化记录，失败输出不得成为成功证据，补失败反例。 |
| 产品决策 | 无验证命令时可进入评审；配置损坏归成空命令 | `completion-gates.test.ts:252-261`；`wu-verification.ts:91-99` | 先裁决进入评审是否必须有验证；显式 not_run/unavailable，定义最低检查集。最终交付已有目标重验和人工 L3。 |
| P1 | 通用检查结果可能被误用为完成授权 | MCP 自报 operation；空 items 是合法设计 | 收窄用途，完成只走业务专用验证链；外部接口版本化。 |
| P1 | 提交评审过程记录未显式绑定被验证 HEAD | 当前 `verifyReport` 主要记录 commands/source/passedAt：`completion-gates.ts:552-565` | 可增加 WU/base/执行前后 HEAD/checks；最终交付已有 mergeCommit 回执，不重复建设。 |
| P1 | Git 变更取证漏未跟踪文件 | 当前命令与临时仓库实测 | 先明确文件清单与排除口径，补未跟踪文件测试。 |
| P2 | 包根快捷函数未真正经过 RunFactory | `src/core/constraints/checker.ts:553-577`，与 ADR-0044 声称不一致 | 用兼容 Adapter 保留 customConfig/onTrace/旧返回与 throw 契约，或版本化弃用。 |
| P2 | 事实合法组合主要靠可选字段和运行时约束 | `src/types/run-facts.ts:88-103` | 类型收窄或统一构造，不重写 evaluator。 |
| P2 | 休眠 Session/Agent/bootstrap 公共供给 | `src/index.ts:268-276,356-374` | 等已删除消费端真实部署后净删。 |

不要再写成现状的问题：

- 包根缺省不加载 merged config：ADR-0044 已修。
- MCP 简单执行 `allowed = result.passed`：studio 已接 RunFacts 和政策 Adapter。
- 知识库没有原子写、锁和恢复：ADR-0043 已落地。
- 命令后快照不失效：ADR-0045 已落地。

---

## 八、推荐迁移顺序

### Phase 0：先消灭通用证据假绿

- 建立窄的 VerificationEvidence `runAndRecord`/reader；执行器根据真实结果写记录，不接收自报成功。
- `outcome` 同时记录显式 `passed | failed | not_run | unavailable` 与可选 exitCode；失败命令只留下独立失败诊断，不生成可被成功检查接受的记录。
- 旧日志不再无限期充当 required 成功证明；兼容策略必须版本化、可观测并有退出条件。
- 增加行为反例：失败命令留下输出后约束不得通过；成功路径仍产生证据；缺失字段、非零退出、旧 subject 不得通过。
- 同步裁决提交评审覆盖政策：无命令能否进入 `in_review`、最低检查集是什么、谁可批准例外。不要把该决策伪装成最终交付链已失效。

**退出条件**：当前失败命令复现路径稳定得到非 pass；成功生产链仍能产生证据。提交评审是否阻断 not_run/unavailable 按已裁决政策验收，不预设答案。

### Phase 1：按阶段绑定主体，并把完成授权与通用查询分开

- 提交评审过程证据可绑定 WU/base/执行前后 HEAD/实际检查集合；HEAD 变化时旧过程记录不可复用。
- 最终交付继续消费现有 mergeCommit 回执和目标目录重验结果，不另建最终状态机。
- MCP 明确为声明范围内的通用事实查询，先增加新语义字段和弃用警告，再版本化禁止其授权 WU 完成。
- 先补齐未跟踪文件清单和内部产物排除，不默认对所有内容做哈希。
- 审计是否真有锁外完成写入窗口；只有存在反例时才补 expectedHead/版本条件写。只有要求失败候选不得先进入目标分支时才另评 merge queue。

**退出条件**：自报 operation 或空 selected items 不影响业务阶段授权；未跑、失败、不可用和通过可区分；外部 MCP 消费者有迁移窗口；新增机制均对应已证明的缺口。

### Phase 2：收口真实实现分叉

- 包根快捷函数经兼容 Adapter 委托 `ProjectHarness`，保留 customConfig、onTrace、旧返回形状和 throw 契约；或按版本弃用旧函数。
- 收紧事实类型合法组合；公共类型变化随 major 处理。
- 只对“必需项未完成”调整 CLI 政策，保留正常 no-op skip。

**退出条件**：同一可信输入下，保留入口的规范化事实一致；旧选项和异常契约不被静默改变；既有 no-op 命令行为不受误伤。

### Phase 3：按真实需求删除旧面

- 用真实调用指标确认旧证据格式和 wire 字段可以退出，再删除兼容层，不以“搜索不到”为唯一证据。
- studio 消费端部署证据齐备后删除 Session/Agent/bootstrap 供给。
- 只有出现旧投影确实无法表达的 checker 时，才另评原生 evaluator。

回滚可以放宽业务政策，但不得把失败、未知或未执行改写为通过。需要例外时使用有作用域和过期时间的 override，原始事实不变；override 增多本身也是需要观测的反激励信号。

---

## 九、验收标准

- [ ] 失败命令即使留下输出文件，也不会使验证约束通过。
- [ ] 成功记录由真实执行路径产生，调用方不能仅靠自报 exitCode=0 制造成功证据。
- [ ] 所有已知成功证据生产者使用同一记录契约，失败诊断与成功证据物理分开。
- [ ] 证据只承诺实际观察到的命令、subject、显式状态和退出结果，不夸大为测试充分性证明；命令记录经过最小化与脱敏。
- [ ] 提交评审的最低检查集有明确政策；`ran=[]`、配置损坏和最低检查集缺失不会被描述为通过。
- [ ] 若进入评审前必须验证，not_run/unavailable 不会保留 `action='complete'`；若政策允许，必须有显式原因和人审责任。最终交付仍只接受现有 passed 或 unavailable + 人工 L3。
- [ ] 提交评审过程证据与最终 mergeCommit 回执分开；若补 WU/base/前后 HEAD 绑定，HEAD 改变后旧过程记录不可复用。
- [ ] 通用 MCP 的空 items 可以合法存在，但不能单独授权代码 WU 进入评审或最终交付；旧外部消费者有版本化迁移路径。
- [ ] required 项为 `unknown/failed/not_run` 时不自动 allow。
- [ ] `not_run` 不计入已评估；trigger 未命中不制造评估项。
- [ ] 未跟踪源文件进入明确的变更范围；ignored、构建产物和 harness 内部文件有稳定排除口径。
- [ ] 测试期间源文件或 HEAD 发生变化时，不错误复用测试前证据。
- [ ] 包根与 ProjectHarness 的旧选项、返回和异常契约经过兼容测试；CLI 正常 no-op 不被全局改成失败。
- [ ] override 不修改原始事实，并有作用域、过期时间和审计记录。
- [ ] review、重复重试、规则禁用和 override 率受到观测，严格化没有诱发异常绕过。
- [ ] 不因本轮方案重复建设 ADR-0043～0046 已完成能力。

---

## 十、开放决策

| 编号 | 问题 | 修订后的推荐意见 |
|---|---|---|
| Q1 | 是否保留一个 ProjectHarness + 两个窄入口？ | 保留现状，不为“从零”重写实现。 |
| Q2 | required unknown 对外如何表达？ | `review + allowed:false`，与已确认违规区分。 |
| Q3 | studio 宽松级别政策是否保留？ | 由 studio 决定，但不改写原始事实。 |
| Q4 | 验证 subject 如何定义？ | 按阶段选择：本地一次性执行为 invocation；提交评审过程证据用 WU/base/前后 HEAD；最终交付用现有 mergeCommit；本地 dirty 必要时用显式 workspace snapshot；外部 CI 用 run+commit。 |
| Q5 | 是否替换原生 evaluator？ | 暂不换；先修覆盖、证据与用途边界，出现表达反例再复评。 |
| Q6 | 是否现在提供 SARIF exporter？ | 有真实 CI/代码扫描消费者时再做。 |
| Q7 | 是否需要 attestation 签名？ | 先准确记录真实执行结果和 subject；只有威胁模型要求抵抗同权限写入时才引入签名或更强隔离。 |
| Q8 | 通用 MCP 是否保留 allowed？ | 兼容期保留并增加 selectedChecksSatisfied/弃用说明；先识别外部用途，再版本化退出，不得作为完成许可证。 |
| Q9 | 代码 WU 没有验证命令时能否进入评审？ | **需要产品裁决。**当前只进入 in_review，最终交付已有目标重验与 unavailable + 人工 L3；是否提前阻断取决于评审成本与严格度。 |
| Q10 | 最低检查集如何定义？ | 按项目或 WU 类型显式声明 test/typecheck/lint 的必需组合；不能以“存在的脚本全绿”代替政策；是否保留人工 L3 例外也需明确。 |
| Q11 | 是否新增条件写？ | 先审计现有 Delivery 腿锁、HEAD 核验与 Assignment fencing；只对实测未覆盖窗口补 expectedHead/版本条件写。 |
| Q12 | 是否引入 merge queue？ | 当前已有合并后目标验证；只有要求失败候选不得先进入目标分支时才评估 prospective merge 或 merge queue。 |

---

## 十一、外部模型参考

以下来源只用于校验语义，不要求照搬完整协议。21 个一手来源、规范事实与本地类比的逐项区分见 `docs/2026-12-13-cross-domain-verification-evidence.md`。

- [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html)：执行成功、结果 kind、严重度和 suppression 分离。
- [XACML 3.0](https://docs.oasis-open.org/xacml/3.0/xacml-3.0-core-spec-os-en.html)：Indeterminate 不默认为允许。
- [GitHub Check runs](https://docs.github.com/en/rest/checks/runs)、[Protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) 与 [Merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)：原始 outcome 与政策 conclusion 分离；skipped/neutral 的平台政策不能照搬；prospective merge 只在对应产品要求下采用。
- [TAP 13](https://testanything.org/tap-version-13-specification)：计划—实跑对账、显式 skip 和 Bail out 有参考价值；不引入输出内容解析来推断充分性。
- [Kubernetes API conventions](https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md#typical-status-properties) 与 [RFC 9110 If-Match](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1)：Unknown、机器可读 reason、版本条件写；本地先复用已有锁，不默认新建 CAS。
- [in-toto Statement](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) 与 [SLSA Provenance](https://slsa.dev/spec/v1.1/provenance)：subject 与执行记录绑定；信任来自受信 runner，是否采用签名另按威胁模型决定。
- [Bazel Remote Caching](https://bazel.build/remote/caching) 与 [Nix Store Derivation](https://nixos.org/manual/nix/stable/store/derivation/index.html)：显式输入边界和变更失效；不引入完整缓存、沙箱或构建系统。
- [WHO 手术安全清单实施手册](https://www.who.int/publications/i/item/9789241598590)：合法不适用应显式说明和批准；人工 override 不等于代码正确证明。
- [LLVM New Pass Manager](https://llvm.org/docs/NewPassManager.html)：副作用后的保守缓存失效，已由 ADR-0045 采用。
- [SQLite Atomic Commit](https://www.sqlite.org/atomiccommit.html)：本地原子提交与锁边界，知识库已由 ADR-0043 采用。

PostgreSQL `CHECK` 接受 `true` 或 `NULL` 仍是有益反例：数据库约束可以选择容忍未知，工程准入门禁不能把未知当合规；但“空选择合法”与“未知被当合规”必须分开，不能为了反假绿把所有空结果都判错。
