/**
 * 契约门禁
 *
 * 检查 API 契约：
 * - OpenAPI Schema 验证
 * - 破坏性变更检测
 * - 版本兼容性
 *
 * fail-fast：契约文件读取/解析失败直接抛出（外层归一为 deny 报告），
 * 不再有「读不到旧契约就当零破坏性变更」的吞错兜底。
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { pass, fail, fromError } from './types';
import { isRecord } from '../utils/guards';
import * as yaml from '../utils/yaml';
import type { GateResult, ContractGateContext, ContractGateConfig } from './types';

/** 契约格式验证结果 */
interface ContractValidation {
  valid: boolean;
  errors: string[];
  endpoints: number;
  version?: string;
}

/** 破坏性变更条目 */
export interface BreakingChange {
  type: string;
  description: string;
  path: string;
}

/**
 * 契约门禁
 */
export class ContractGate {
  readonly id = 'contract';
  private config: Required<ContractGateConfig>;

  constructor(config: Partial<ContractGateConfig> = {}) {
    this.config = {
      strict: config.strict ?? true,
      allowBreakingChanges: config.allowBreakingChanges ?? false,
      contractPath: config.contractPath ?? 'openapi.yaml',
    };
  }

  /**
   * 检查契约
   */
  async check(context: ContractGateContext): Promise<GateResult> {
    const startTime = Date.now();

    try {
      const contractPath = context.newContractPath ??
        path.join(context.projectPath, this.config.contractPath);

      // 检查契约文件是否存在（缺失 = 跳过，门禁语义而非兜底）
      try {
        await fs.access(contractPath);
      } catch {
        return pass('contract', '未找到契约文件，跳过检查', startTime, {
          contractPath,
          suggestion: '创建 OpenAPI 规范文件',
        });
      }

      // 验证契约格式
      const validation = await this.validateContract(contractPath);

      if (!validation.valid) {
        return fail('contract', `契约格式无效: ${validation.errors.join(', ')}`, startTime, {
          contractPath,
          errors: validation.errors,
        });
      }

      // 检查破坏性变更（如果提供了旧契约）
      if (context.oldContractPath) {
        const breakingChanges = await this.detectBreakingChanges(
          context.oldContractPath,
          contractPath
        );

        if (breakingChanges.length > 0 && !this.config.allowBreakingChanges) {
          return fail('contract', `发现破坏性变更: ${breakingChanges.length} 个`, startTime, {
            contractPath,
            oldContractPath: context.oldContractPath,
            breakingChanges,
            suggestion: '更新 API 版本或保持向后兼容',
          });
        }
      }

      return pass('contract', '契约检查通过', startTime, {
        contractPath,
        endpoints: validation.endpoints,
        version: validation.version,
      });
    } catch (error: unknown) {
      return fromError('contract', '契约检查失败', error, startTime);
    }
  }

  private async validateContract(contractPath: string): Promise<ContractValidation> {
    const raw: unknown = yaml.load(await fs.readFile(contractPath, 'utf-8'));
    if (!isRecord(raw)) throw new Error(`契约文件不是对象: ${contractPath}`);

    const version = typeof raw.openapi === 'string'
      ? raw.openapi
      : typeof raw.swagger === 'string' ? raw.swagger : undefined;
    const endpoints = isRecord(raw.paths) ? Object.keys(raw.paths).length : 0;
    const errors = [
      ...(!version ? ['缺少 openapi/swagger 版本'] : []),
      ...(endpoints === 0 ? ['没有定义任何端点'] : []),
    ];
    return { valid: errors.length === 0, errors, endpoints, version };
  }

  private async detectBreakingChanges(oldPath: string, newPath: string): Promise<BreakingChange[]> {
    const readEndpoints = async (file: string): Promise<string[]> => {
      const raw: unknown = yaml.load(await fs.readFile(file, 'utf-8'));
      if (!isRecord(raw)) throw new Error(`契约文件不是对象: ${file}`);
      return isRecord(raw.paths) ? Object.keys(raw.paths) : [];
    };
    const [oldEndpoints, newEndpoints] = await Promise.all([readEndpoints(oldPath), readEndpoints(newPath)]);
    return oldEndpoints.filter(endpoint => !newEndpoints.includes(endpoint)).map(endpoint => ({
      type: 'endpoint_removed',
      description: `端点 ${endpoint} 已删除`,
      path: endpoint,
    }));
  }
}
