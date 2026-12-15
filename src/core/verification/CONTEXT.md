# core/verification

验证证据记录契约与读写面（2026-12-14 P0：失败测试输出不得充当成功证据）。

## 职责

- `evidence.ts` — VerificationEvidence 记录契约（schemaVersion、VerificationSubject 判别联合、invocation/outcome/executionPath）+ 命令最小化脱敏 `sanitizeCommand` + `buildRecord` 组装。
- `record.ts` — `runAndRecord()`：唯一允许生成成功记录的写方。本模块调用默认 shell 或调用方受控执行器，退出码来自执行观察；判过写 `.harness/evidence/test-*.json`，判负只写 `failed/failed-*.log` 诊断。文件名含随机后缀，同毫秒逐条执行不会互相覆盖。`passed=true` 只是本次命令的退出观察（含文本交叉否决），不证明测试充分性、需求正确性或环境可复现，记录仅作一致性/审计证据。
- `reader.ts` — 只读校验：字段缺失、status != 'passed'、exitCode 非零、subject 形状非法、executionPath 非法、时序倒挂一律不过；`readVerificationEvidence` 附文件 mtime 供新鲜度判定。

## 核心导出

- `runAndRecord` / `RunAndRecordOptions` / `RunAndRecordResult`
- `readVerificationEvidence` / `validateVerificationEvidence` / `VerificationEvidenceRead`
- `buildRecord` / `digestCommand` / `sanitizeCommand`
- 类型：`VerificationEvidence`、`VerificationSubject`、`VerificationOutcome`、`VerificationExecutionPath`

## 边界

- `runAndRecord` 及关联执行/记录类型经包根公开，供下游受控验证链复用；reader 与纯记录组装原语仍只在包内使用。
- 不解析 TAP/JUnit 输出推断测试充分性。
- 不默认哈希整个工作区；subject 按阶段选择，本地一次性执行用 `local-execution`。
- 旧 `.log` 不再充当 required 成功证明；失败诊断与成功证据物理分开。
- 成功记录的用途边界：`runAndRecord` 判过只承诺本次命令的退出观察，不承诺测试充分、需求正确或环境可复现；记录定位为一致性/审计证据，若威胁模型包含同权限恶意写入，需独立执行边界或签名。
- 证据消费边界（2026-12-15 Phase 1 裁决）：`no_completion_without_verification` 以证据文件 mtime 严格晚于全部可读变更文件 mtime 判新鲜，`.harness/` 内部产物由 GitEvidence 排除以免证据落盘自我失效。该判定只是本地 mtime 新鲜度启发式，不绑定 commit/tree（删除时序与同刻精度外不可判），不能独立授权业务完成；业务完成须由消费方同次受控验证执行与最终 mergeCommit 回执共同确认。
