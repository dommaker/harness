/**
 * check 约束定义（severity='error' 组，ADR-0029）
 *
 * 只保留带真实 checker 的约束。每条必须：
 * - channel: 'gate'（ADR-0035：硬门禁通道，显式标注）
 * - severity: 'error'（违规即阻断）
 * - 在 checkers/ 注册表中有对应实现（注册表闭环，缺失即加载期抛错）
 */

import type { Constraint } from '../../../types/constraint';

export const ERROR_CONSTRAINTS: Record<string, Constraint> = {
  /**
   * 禁止无验证声明完成
   * 原因：质量底线，必须有验证命令
   */
  no_completion_without_verification: {
    id: 'no_completion_without_verification',
    channel: 'gate',
    rule: 'NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE',
    message: '禁止无验证声明完成，必须有晚于最新变更的验证证据（.harness/evidence 结构化记录）',
    severity: 'error',
    trigger: 'code_implementation',
    enforcement: 'verify-completion',
    description: '在声明任何任务完成之前，必须真实运行项目声明的测试等验证命令，由执行器生成 status=passed 的结构化验证记录（VerificationEvidence，.harness/evidence/*.json；harness passes-gate 运行或外部验证事件写入）作为完成证据；记录须晚于最新变更，缺失、过期或非 passed 状态即违规。旧 .log 输出与失败诊断（.harness/evidence/failed/）仅供人审排查，不构成成功证据。验证命令集由项目自行声明，全量验证留给 CI 流程。产品定界：本约束只是本地工作区文件 mtime 新鲜度启发式，不绑定 commit/tree——无法区分文件在证据前还是证据后删除，验证执行期间修改且 mtime 早于证据落盘的代码也可能被判新鲜；因此它不能独立授权业务完成，业务完成须由消费方的同次受控验证执行与最终合并提交回执（mergeCommit）共同确认。',
  },

  /**
   * 禁止硬编码凭证
   * 原因：密码/token/密钥泄露是最严重的安全漏洞，一旦提交到版本控制即不可逆。
   * ADR-0032：安全底线类约束，warning 不阻断等于没有——升级为 error（违规即阻断）。
   */
  no_hardcoded_credentials: {
    id: 'no_hardcoded_credentials',
    channel: 'gate',
    rule: 'NO HARDCODED PASSWORDS, TOKENS, SECRETS, OR CREDENTIALS IN ANY SOURCE FILE',
    message: '禁止在代码/文档/配置文件中硬编码密码、token、密钥、API key',
    severity: 'error',
    trigger: ['code_implementation', 'doc_update', 'config_change', 'commit'],
    enforcement: 'credential-scan',
    description: `凭证（密码/token/密钥/API key）必须从环境变量或加密配置读取，严禁以明文形式出现在任何源代码文件中。包括但不限于：源码、YAML/JSON 配置、脚本文件。模板文件（.example/.sample/.template）允许占位符但不得包含真实值。checker 做 commit 时增量扫描（staged diff/变更文件），文档类文件（.md 等）豁免——文档样例是误报大户，文档与全历史的真实泄露由 security secrets（gitleaks，ADR-0031）兜底。建议配合 pre-commit hook 做自动扫描。`,
  },

  /**
   * 禁止简化测试
   * 原因：质量底线，测试困难必须解决
   * （harness#174：checker 承载执行）
   */
  no_test_simplification: {
    id: 'no_test_simplification',
    channel: 'gate',
    rule: 'NO SIMPLIFYING TESTS TO AVOID DIFFICULTY',
    message: '禁止简化测试绕过困难',
    severity: 'error',
    trigger: 'test_creation',
    enforcement: 'full-test-coverage',
    description: `在编写测试时，不能因为遇到困难而简化或跳过测试。

遇到测试困难时：
1. 分析问题：是 mock 问题？异步问题？环境问题？
2. 尝试解决：查阅文档、搜索解决方案
3. 请求帮助：向用户说明困难，请求指示

禁止：
- 为了绕过 mock 困难而删除测试用例
- 为了绕过异步问题而跳过断言
- 降低测试覆盖率要求`,
  },
};
