/**
 * CI 环境探测（2026-12-12 重写架构评估 §5.6：CLI skip 政策按命令语义区分）
 *
 * 只服务 CLI 退出政策：验证类命令（check / report / validate / passes-gate /
 * security）在「必需验证未完成」的路径上，CI 中返回 `incomplete`（退出 2），
 * 本地交互保持 no-op `skip`（退出 0）。判定口径与 `core/docs-sync/sync-state.ts`
 * 的既有 CI 探测一致（CI 变量真值且不是字面 'false'）。
 */
export function isCIEnvironment(): boolean {
  return Boolean(process.env.CI) && process.env.CI !== 'false';
}
