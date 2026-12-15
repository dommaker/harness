# @dommaker/harness

通用 AI Agent 工程约束框架。

约束即知识：运行时检查守住底线，治理回路沉淀经验，一切可追溯。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

## 为什么需要

Agent 能力强但不可靠。它会跳过测试、声称完成、反复循环、调用危险工具。传统做法是写更长的 Prompt——但 Prompt 只是建议，Agent 可以忽略。

Harness 提供两层核心价值：
1. **运行时约束** — Agent 行动前的代码级检查，不是 Prompt 级建议。check 层约束带真实 checker（diff 扫描、存在性探测、门控校验），fail 即阻断或告警。对未采用对应约定的项目（如无 CAPABILITIES.md），检查诚实报告 `skip`——不阻断、不计入通过率，绝不拿恒过桩凑数。skip 带机器可读原因码（ADR-0044）：`ConventionAbsent`（约定未采用）与「没查成」（证据缺失/变更清单未接线/同刻未知，`unknown`）分开——required 项「没查成」永不产出「已通过」结论
2. **知识沉淀** — 当模型内化了某条规则，人确认后用 `harness constraints retire` 将其退役：规则原文 + 退役原因 + 历史拦截统计一并写入 KnowledgeStore。模型内化了什么，有据可查

---

## 快速开始

```bash
npm install @dommaker/harness
npx @dommaker/harness init --preset standard
npx @dommaker/harness check
```

**作为库使用**：

```typescript
import { checkConstraints, collectConstraintFacts, getAllConstraints } from '@dommaker/harness';

// Agent 启动前检查
await checkConstraints({
  operation: 'code_implementation',
  taskDescription: '重构用户认证模块',
  projectPath: '/path/to/project',
});

// 报告/HTTP/MCP 消费方读取结构化事实；缺省 source='library'
const report = await collectConstraintFacts({
  operation: 'code_implementation',
  taskDescription: '重构用户认证模块',
  projectPath: '/path/to/project',
  changedFiles: [],
});
// report.items[] 携带五轴事实与非空人读 message；核心不返回 allowed/canProceed。
// evaluationComplete=true 仅表示本次 trigger/preset/disabled 声明范围内所选 required 项均已判定
//（空选择合法），不代表业务最低检查集、不能单独授权完成；evaluationComplete=false 时不得放行。

// 获取约束元数据
const meta = await import('child_process').then(cp =>
  JSON.parse(cp.execSync('npx @dommaker/harness constraints --json', { encoding: 'utf-8' }))
);
// { version, hash, counts: { errors, warnings } }
```

---

## 约束体系：severity 显式模型（ADR-0029）

| severity | 数量 | 行为 |
|------|:--:|------|
| **error** | 3 | 代码级检查，违规 throw `ConstraintViolationError` 阻断执行 |
| **warning** | 4 | 代码级检查，违规记录 warning 放行 |

- channel='gate'（缺省，ADR-0035）的约束每条必须带真实 checker（注册表闭环，引用未注册 checker 构建报错；ADR-0041 Phase 4：`Constraint.kind` 单值字段出清）；`capability_sync`/`docs_freshness`/`context_doc_sync` 为存在性探测——项目未采用对应约定文件时 skip（不阻断、不计 pass/fail）。
- ADR-0029：三层命名（Iron Laws / Guidelines / Prompts）废弃，纯文本提示层（prompt 类约束 + promptInjection 注入 + HARNESS_CONSTRAINTS 注入段与漂移校验）整体关停，文本规则由消费方手写治理段承接；项目自定义纯文本约束（custom-constraints / scenes）随之一并退役。
- 生效集由 `getEffectiveConstraints(projectRoot)` 统一计算：内置 → preset 裁剪 → config.yml 禁用。`harness check` 与包根快捷函数（`checkConstraints`/`collectConstraints`/`collectConstraintFacts`）走同一 merged config 链路和 `createRun` 装配。

约束定义按 severity 分组维护在数据文件中（`src/core/constraints/definitions/{errors,warnings}.ts`），检查逻辑在 `checkers/` 目录按规则独立实现。完整约束列表见 [CAPABILITIES.md](CAPABILITIES.md)。

---

## 约束治理回路

约束是知识，不是教条。约束的进化发生在外环——数据不出门，人确认每一步：

```
report 观测 → retire（人确认）→ 知识沉淀 → --export 回传 → 维护者发版演进内置集
```

- `harness constraints report` — 只读观测：check 层统计、四类退役候选诊断（零触发/零拦截/不可评估/高噪）、配置健康；`--export` 输出脱敏 markdown 摘要，供使用方回传给维护者。
- `harness constraints retire` — 交互选择退役候选，**执行前保留一次人确认**。带 id 直达（`harness constraints retire <id> --yes`）也须显式 `--yes` 确认，无 `--yes` 报错不执行。落盘为 config.yml `enabled: false` + `retired` 元数据，同时写入 **KnowledgeStore**（规则原文 + 退役原因 + 历史统计）。退役不是删除——删除 config.yml 中对应段即可回滚。
- 维护者收到回传摘要后编辑内置 definitions 并发版，内置集由此演进。不使用遥测，不做自动降级。

---

## CLI

```bash
# 核心
harness check          # 约束检查（pre-commit hook 用）
harness validate       # 检查点验证（读 .harness/checkpoints.yml，失败退出码 1，供 CI 检查用）
harness init           # 初始化 .harness/ 目录（不覆盖已有运行时配置）
harness status         # 项目健康状态、统计、异常检测
harness constraints    # 约束元数据（版本/hash/计数/文本大小）
harness constraints report   # 约束使用报告：统计 + 退役候选诊断 + 配置健康（--export 脱敏）
harness constraints retire   # 约束退役：交互选择 + 人确认 → config.yml + KnowledgeStore
harness constraints retire <id> --yes   # 直达退役：显式 --yes 人确认（无 --yes 拒绝执行）
harness constraints disable <id> --yes   # 裸禁用：config.yml enabled:false 无墓碑无沉淀（区别于 retire）
harness report         # 生成检查报告

# 门禁
harness passes-gate    # 测试门控（别名 pg）
harness acceptance     # 验收标准门控
harness performance    # 性能门控
harness security       # 安全门控
harness contract       # API 契约门控（OpenAPI Schema）
harness review         # 代码审查门控
harness command        # 命令黑名单检查

# 知识与演化
harness knowledge      # 知识库管理（list/search/import/decay/stats/audit）
harness failure        # 失败记录管理（list/stats/clear）

# 文档与 Spec
harness sync-docs      # 同步 CAPABILITIES.md + CONTEXT.md + AGENTS.md
harness spec           # Spec 验证
harness spec-baseline-check  # Spec 前置条件验证
harness sdd            # SDD 索引管理

# 发布
harness release        # npm 发布流水线（tsc → dist 验证 → version → push → publish → gh release）
```

完整参数见各命令 `--help`，能力清单见 [CAPABILITIES.md](CAPABILITIES.md)。

`harness check` 的通过输出只陈述本次 trigger/preset/disabled 声明范围内所选检查满足；0 条已评估 error 项时明确显示 0 条，不产出业务完成结论（退出码语义不变）。`harness passes-gate` 只承诺 `judgeTestRun` 的退出码为主 + 文本交叉否决判定，不推断测试数量；输出无汇总行时计数显示「未知」而非编造的 1/1。

---

## 配置

```yaml
# .harness/config.yml
preset: standard  # strict | standard | relaxed（relaxed 仅启用 2 条核心约束）
```

`preset` 真实影响运行时检查；`constraints.<id>.enabled: false` 可单独禁用。

---

## 核心能力

| 模块 | 说明 |
|------|------|
| 约束引擎 | severity/channel 显式约束 + 生效集合并（`getEffectiveConstraints`）+ checker 分发 |
| 运行事实 | check/report 共用 `createRun` 装配；trace 与检查报告使用 execution/finding/severity + ReasonCode，核心不返回业务放行结论；`evaluationComplete` 只覆盖本次声明范围内所选 required 项（空选择合法），不代表业务最低检查集，false 时不得放行，true 也不能单独授权完成 |
| 验证证据 | `runAndRecord` 记录本次命令真实执行的退出观察（成功 JSON / 失败诊断分离），仅作一致性/审计证据——不证明测试充分性、需求正确性或环境可复现；`no_completion_without_verification` 的 mtime 新鲜度仍只是本地启发式 |
| 知识引擎 | 约束退役 → KnowledgeStore 沉淀（规则原文 + 原因 + 历史统计），可检索、可追溯 |
| 门禁系统 | 6 种门禁：验收/性能/安全/契约/审查/命令（另有测试门控命令 passes-gate） |
| 检查点验证 | 项目在 checkpoints.yml 自声明的通用检查项（13 种 check type），由 `harness validate` 执行；与门禁的分工见 ADR-0036 |
| 运行环境引导 | `bootstrapHarness` / `bootstrapHarnessSync`：一次调用装配约束检查器 + trace 记录器 + 会话管理器（原「Hook 管线」面双仓零消费者，已随 ADR-0027 整体删除） |
| 上下文/监控 | 会话管理 + Trace 收集/分析（trace v2 五轴落盘 + 治理统计基线，ADR-0046：not_applicable/unknown/not_run/failed 分开统计，退休反证——unknown/failed 永不进退役候选） |

### 代码结构

```
src/
├── core/constraints/       # 约束定义（definitions/{errors,warnings}）+ checkers/ + 使用统计
├── core/run-facts/         # 一次运行的装配、约束/检查点执行与事实映射
├── core/effective-constraints.ts  # 生效集唯一来源（内置→preset→config）
├── core/validators/        # 检查点校验器（check-handlers/）
├── cli/                    # CLI 命令实现（sync-docs/ 模块族等）
├── knowledge/              # 知识引擎（存储/检索/衰减/诊断）
├── gates/                  # 各类门禁实现
└── monitoring/             # Trace 收集/分析 + 治理事件（trace v2、写延迟统计、基线面）
```

各目录的 `CONTEXT.md` 是权威模块文档。变更历史见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

MIT
