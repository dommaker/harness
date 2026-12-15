/**
 * contract 命令测试
 */

import { contract, validateSchema } from '../contract';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';
import { decide, fakeGate, throwingGate } from './gate-decision';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import { ContractGate } from '../../../gates/contract';

jest.mock('fs/promises', () => ({
  readFile: jest.fn(),
  access: jest.fn(),
}));

jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn(),
}));

jest.mock('../../../gates/contract', () => ({
  ContractGate: jest.fn().mockImplementation(() => ({
    check: jest.fn(),
  })),
}));

jest.mock('../../../utils/yaml', () => ({
  load: jest.fn(),
}));

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
}));

const mockFs = fs as jest.Mocked<typeof fs>;
const mockExistsSync = existsSync as jest.Mock;
const MockGate = ContractGate as jest.MockedClass<typeof ContractGate>;
const yaml = require('../../../utils/yaml');

describe('contract command', () => {
  let io: CapturingIO;

  beforeEach(() => {

    io = captureIO();
    jest.clearAllMocks();
  });

  describe('contract', () => {
    it('should print success when check passes', async () => {
      mockExistsSync.mockReturnValue(true);
      MockGate.mockImplementation(() =>
        fakeGate(decide('contract', true, 'ok', { endpoints: 10, breakingChanges: false })) as any
      );

      const result = await contract({}, io);

      expect(io.outText()).toContain('契约门控检查通过');
      expect(io.outText()).toContain('   端点数: 10');
      expect(io.outText()).toContain('   破坏性变更: 无');
      expect(result.kind).toBe('ok');
    });

    it('should exit 1 when file does not exist', async () => {
      mockExistsSync.mockReturnValue(false);

      const result = await contract({}, io);

      expect(io.outText()).toContain('契约文件不存在');
      expect(result.kind).toBe('fail');
    });

    it('should print failure and exit 1 when check fails', async () => {
      mockExistsSync.mockReturnValue(true);
      MockGate.mockImplementation(() =>
        fakeGate(
          decide('contract', false, 'validation errors', {
            errors: ['missing field X', 'invalid type Y'],
            breakingChanges: [{ type: 'removed', path: '/api/v1/users' }],
          })
        ) as any
      );

      const result = await contract({}, io);

      expect(io.outText()).toContain('契约门控检查失败');
      expect(io.outText()).toContain('  - missing field X');
      expect(io.outText()).toContain('  - removed: /api/v1/users');
      expect(result).toEqual({ kind: 'fail', reason: 'contract gate denied: validation errors' });
    });

    it('should handle thrown errors and exit 1', async () => {
      mockExistsSync.mockReturnValue(true);
      MockGate.mockImplementation(() => throwingGate(new Error('gate error')) as any);

      const result = await contract({}, io);

      expect(io.outText()).toContain('契约门控检查出错');
      expect(result).toEqual({ kind: 'fail', reason: 'contract gate error: gate error' });
    });
  });

  describe('validateSchema', () => {
    it('should validate a valid schema', async () => {
      mockFs.readFile.mockResolvedValue('yaml-content');
      yaml.load.mockReturnValue({
        openapi: '3.0.0',
        info: { title: 'Test API', version: '1.0.0' },
        paths: { '/users': {} },
      });

      await validateSchema({}, io);

      expect(io.outText()).toContain('Schema 验证通过');
    });

    it('should report missing fields', async () => {
      mockFs.readFile.mockResolvedValue('{}');
      yaml.load.mockReturnValue({});

      const result = await validateSchema({}, io);

      expect(io.outText()).toContain('Schema 验证失败');
      expect(result.kind).toBe('fail');
    });

    it('should report YAML parse errors', async () => {
      mockFs.readFile.mockResolvedValue('invalid: yaml: content:');
      yaml.load.mockImplementation(() => { throw new Error('parse error'); });

      const result = await validateSchema({}, io);

      expect(io.outText()).toContain('YAML 解析错误');
      expect(result.kind).toBe('fail');
    });

    it('should handle file read errors', async () => {
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'));

      const result = await validateSchema({}, io);

      expect(io.outText()).toContain('验证失败');
      expect(result.kind).toBe('fail');
    });
  });
});
