/**
 * sync-docs 命令测试
 */

import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

import * as fs from 'fs';

import * as path from 'path';
import * as os from 'os';
import { syncDocs } from '../sync-docs';

let io: CapturingIO;
beforeEach(() => {
  io = captureIO();
});

describe('sync-docs command', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-test-sync-docs-'));
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateModuleTable', () => {
    it('空模块列表应该跳过表格生成', async () => {
      const testDir = path.join(tempDir, 'empty-table');
      fs.mkdirSync(testDir, { recursive: true });

      // No src dir → no modules → nothing to report
      const result = await syncDocs({ projectPath: testDir }, io);

      expect(result).toEqual({ kind: 'ok' });
      // When no modules and no changes, all docs are current
      expect(io.outText()).toContain('所有文档');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('有模块时应该生成完整表格', async () => {
      const testDir = path.join(tempDir, 'with-table');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // Create a source file with JSDoc comment
      fs.writeFileSync(path.join(srcDir, 'mymodule.ts'), '/**\n * My test module\n */\nexport const x = 1;');

      await syncDocs({ projectPath: testDir }, io);

      const capPath = path.join(testDir, 'CAPABILITIES.md');
      const content = fs.readFileSync(capPath, 'utf-8');
      expect(content).toContain('| 模块 | 文件 | 说明 |');
      expect(content).toContain('mymodule');
      expect(content).toContain('My test module');

      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });

  describe('extractFirstComment', () => {
    it('JSDoc 注释应该被提取为模块描述', async () => {
      const testDir = path.join(tempDir, 'jsdoc-extract');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(path.join(srcDir, 'jsdoc-mod.ts'), '/**\n * JSDoc module description\n */\nexport const y = 2;');

      await syncDocs({ projectPath: testDir }, io);

      const capPath = path.join(testDir, 'CAPABILITIES.md');
      const content = fs.readFileSync(capPath, 'utf-8');
      expect(content).toContain('JSDoc module description');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('单行 // 注释应该被提取为模块描述', async () => {
      const testDir = path.join(tempDir, 'linecomment-extract');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // Create a file with // style comment
      const filePath = path.join(srcDir, 'line-mod.ts');
      fs.writeFileSync(filePath, '// Line comment module\nexport const z = 3;');

      await syncDocs({ projectPath: testDir }, io);

      const capPath = path.join(testDir, 'CAPABILITIES.md');
      const content = fs.readFileSync(capPath, 'utf-8');
      expect(content).toContain('Line comment module');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('无注释文件应该使用文件名作为描述', async () => {
      const testDir = path.join(tempDir, 'no-comment');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(path.join(srcDir, 'bare.ts'), 'export const a = 1;');

      await syncDocs({ projectPath: testDir }, io);

      const capPath = path.join(testDir, 'CAPABILITIES.md');
      const content = fs.readFileSync(capPath, 'utf-8');
      // Should use file basename as description when no comment
      expect(content).toContain('bare');

      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });

  describe('syncDocs', () => {
    it('无 src/ 目录应该跳过模块扫描', async () => {
      const emptyDir = path.join(tempDir, 'empty');
      fs.mkdirSync(emptyDir, { recursive: true });

      const result = await syncDocs({ projectPath: emptyDir }, io);
      expect(result).toEqual({ kind: 'ok' });
      // 无 src/ 目录，模块扫描返回空，无差异
      expect(io.outText()).toContain('所有文档都是最新的');

      fs.rmSync(emptyDir, { recursive: true, force: true });
    });

    it('所有文档都是最新的应该返回 true', async () => {
      const testDir = path.join(tempDir, 'up-to-date');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // 创建 CAPABILITIES.md，无表格
      fs.writeFileSync(path.join(testDir, 'CAPABILITIES.md'), '# Capabilities\n\nNo table.');

      const result = await syncDocs({ projectPath: testDir }, io);
      expect(result).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('--check 模式应该检测新增文件', async () => {
      const testDir = path.join(tempDir, 'check-mode');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // 创建源文件
      fs.writeFileSync(path.join(srcDir, 'new-module.ts'), 'export const x = 1;');

      // CAPABILITIES.md 有表格但不包含新文件
      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| old | src/old.ts | old |'
      );

      const result = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('文档不是最新') });
      expect(io.outText()).toContain('文档不是最新的');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('描述以 / 结尾的表格行不应被误判为目录条目（check 必须收敛）', async () => {
      // 回归：JSDoc 首行在 "gitRepo /" 处换行时，生成的描述单元格以 / 结尾，
      // 旧目录条目正则将其误判为目录 → --check 永远报「包含已删除的模块」
      // （2026-08-04 CI Governance 不收敛事故）
      const testDir = path.join(tempDir, 'trailing-slash-desc');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(
        path.join(srcDir, 'workspace.ts'),
        '/**\n * 归属链解析 — metadata.workspaceRoot（Requirement→gitRepo /\n * 人工绑定）优先。\n */\nexport const x = 1;\n'
      );

      // 第一轮：生成 CAPABILITIES.md（描述行以 / 结尾）
      await syncDocs({ projectPath: testDir }, io);
      const cap = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(cap).toContain('workspace.ts');
      expect(cap).toMatch(/gitRepo\s*\/\s*\|/);

      // 第二轮：生成后立即 --check 必须收敛（修复前此处必 false）
      io = captureIO();
      const check = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(check).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('真正的目录条目（如 agents/）仍应被识别', async () => {
      const testDir = path.join(tempDir, 'dir-entry');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(path.join(srcDir, 'mymodule.ts'), 'export const x = 1;');

      // CAPABILITIES.md 用目录条目记录 src/ 下的模块
      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| all | src/ | 全量记录 |'
      );

      // src/ 目录条目覆盖 mymodule.ts → 无 added，check 通过
      const result = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(result).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('应该检查 CONTEXT.md 是否存在', async () => {
      const testDir = path.join(tempDir, 'context-check');
      const harnessDir = path.join(testDir, '.harness');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(harnessDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });

      // 写入 governance 配置
      const yaml = require('../../../utils/yaml');
      fs.writeFileSync(
        path.join(harnessDir, 'config.yml'),
        yaml.dump({
          governance: {
            context_files: {
              enabled: true,
              required_dirs: ['src'],
            },
          },
        })
      );

      // 不创建 CONTEXT.md

      const result = await syncDocs({ projectPath: testDir }, io);
      expect(result).toEqual({ kind: 'ok' });
      expect(io.outText()).toContain('缺少 CONTEXT.md');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('CONTEXT.md 已存在应该通过', async () => {
      const testDir = path.join(tempDir, 'context-exists');
      const harnessDir = path.join(testDir, '.harness');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(harnessDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });

      const yaml = require('../../../utils/yaml');
      fs.writeFileSync(
        path.join(harnessDir, 'config.yml'),
        yaml.dump({
          governance: {
            context_files: {
              enabled: true,
              required_dirs: ['src'],
            },
          },
        })
      );

      // 创建 CONTEXT.md
      fs.writeFileSync(path.join(srcDir, 'CONTEXT.md'), '# src\n\nTest context');

      const result = await syncDocs({ projectPath: testDir }, io);
      expect(result).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('无 governance 配置不应该检查 CONTEXT.md', async () => {
      const testDir = path.join(tempDir, 'no-governance');
      fs.mkdirSync(testDir, { recursive: true });

      // 无 .harness/config.yml

      const result = await syncDocs({ projectPath: testDir }, io);
      expect(result).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('应该创建缺失的 CONTEXT.md', async () => {
      const testDir = path.join(tempDir, 'create-context');
      const harnessDir = path.join(testDir, '.harness');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(harnessDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });

      const yaml = require('../../../utils/yaml');
      fs.writeFileSync(
        path.join(harnessDir, 'config.yml'),
        yaml.dump({
          governance: {
            context_files: {
              enabled: true,
              required_dirs: ['src'],
            },
          },
        })
      );

      await syncDocs({ projectPath: testDir }, io);

      // 验证 CONTEXT.md 被创建
      const contextPath = path.join(srcDir, 'CONTEXT.md');
      expect(fs.existsSync(contextPath)).toBe(true);
      const content = fs.readFileSync(contextPath, 'utf-8');
      expect(content).toContain('职责');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('CAPABILITIES.md 不存在时应该创建', async () => {
      const testDir = path.join(tempDir, 'no-cap');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // 创建源文件
      fs.writeFileSync(path.join(srcDir, 'module.ts'), 'export const x = 1;');

      await syncDocs({ projectPath: testDir }, io);

      // 验证 CAPABILITIES.md 被创建
      const capPath = path.join(testDir, 'CAPABILITIES.md');
      expect(fs.existsSync(capPath)).toBe(true);

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('--json 模式应该输出结构化 JSON', async () => {
      const testDir = path.join(tempDir, 'json-output');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(path.join(srcDir, 'new.ts'), 'export const x = 1;');
      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| old | src/old.ts | old |'
      );

      const result = await syncDocs({ projectPath: testDir, check: true, json: true }, io);
      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('文档不是最新') });

      // 验证 console.log 被调用了 JSON
      const jsonCall = io.outRecords().map(chunk => [chunk] as string[]).find(
        (call: unknown[]) => typeof call[0] === 'string' && call[0].startsWith('{')
      );
      expect(jsonCall).toBeDefined();
      const parsed = JSON.parse(jsonCall![0]);
      expect(parsed.stale).toBe(true);
      expect(parsed.added.length).toBeGreaterThan(0);

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('--json 模式无差异应该输出 stale:false', async () => {
      const testDir = path.join(tempDir, 'json-ok');
      fs.mkdirSync(testDir, { recursive: true });
      fs.writeFileSync(path.join(testDir, 'CAPABILITIES.md'), '# Capabilities\n\nNo table.');

      const result = await syncDocs({ projectPath: testDir, check: true, json: true }, io);
      expect(result).toEqual({ kind: 'ok' });

      const jsonCall = io.outRecords().map(chunk => [chunk] as string[]).find(
        (call: unknown[]) => typeof call[0] === 'string' && call[0].startsWith('{')
      );
      expect(jsonCall).toBeDefined();
      const parsed = JSON.parse(jsonCall![0]);
      expect(parsed.stale).toBe(false);

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('「未找到 srcDir」警告：人读模式打印、--json 不打印（历史行为钉）', async () => {
      // required_dirs 配了 lib/ 但目录不在场 → 采集记入 SyncState.missingSrcDirs。
      // 旧实现（自多目录扫描引入起，sync-state 内联 log 带 isJson 守卫）该警告
      // 在 --json 下从来不打印；P2.8 移到 emitHumanReport（只走人读分支）后行为必须一致。
      const testDir = path.join(tempDir, 'missing-srcdir-warning');
      const harnessDir = path.join(testDir, '.harness');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(harnessDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'a.ts'), 'export const a = 1;');

      const yaml = require('../../../utils/yaml');
      fs.writeFileSync(
        path.join(harnessDir, 'config.yml'),
        yaml.dump({
          governance: {
            context_files: {
              enabled: true,
              required_dirs: ['src', 'lib'],
            },
          },
        })
      );

      await syncDocs({ projectPath: testDir, json: true }, io);
      expect(io.outText()).not.toContain('未找到 lib 目录，跳过');
      // JSON 出口不受影响，仍打出结构化报告
      const jsonCall = io.outRecords().map(chunk => [chunk] as string[]).find(
        (call: unknown[]) => typeof call[0] === 'string' && call[0].startsWith('{')
      );
      expect(jsonCall).toBeDefined();

      io = captureIO();
      await syncDocs({ projectPath: testDir }, io);
      expect(io.outText()).toContain('未找到 lib 目录，跳过');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('写入模式应移除已删除文件的行', async () => {
      const testDir = path.join(tempDir, 'remove-stale');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      // 创建两个源文件
      fs.writeFileSync(path.join(srcDir, 'kept.ts'), 'export const kept = 1;');
      fs.writeFileSync(path.join(srcDir, 'removed.ts'), 'export const removed = 1;');

      // 先让 syncDocs 创建初始 CAPABILITIES.md（包含两个文件）
      await syncDocs({ projectPath: testDir }, io);
      let content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('kept.ts');
      expect(content).toContain('removed.ts');

      // 删除 removed.ts
      fs.unlinkSync(path.join(srcDir, 'removed.ts'));

      // 重新运行 syncDocs（写入模式）
      await syncDocs({ projectPath: testDir }, io);
      content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('kept.ts');
      expect(content).not.toContain('removed.ts');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('.tsx 登记行指向真实文件时不得误判为已删除（#33），--check 收敛', async () => {
      const testDir = path.join(tempDir, 'tsx-row');
      const srcDir = path.join(testDir, 'src', 'components');
      fs.mkdirSync(srcDir, { recursive: true });
      // 复刻下游消费方场景：同目录混合 .ts 与 .tsx
      fs.writeFileSync(path.join(srcDir, 'statusClasses.ts'), 'export const statuses = {};');
      fs.writeFileSync(
        path.join(srcDir, 'DistillProposalCard.tsx'),
        'export const DistillProposalCard = () => null;'
      );

      // 手工登记一行 .tsx 模块（表格格式承诺支持 ts|tsx|js|jsx）
      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        [
          '# CAPABILITIES.md', '',
          '> 最后更新: 2026-01-01', '',
          '| 模块 | 文件 | 说明 |', '|------|------|------|',
          '| statusClasses | src/components/statusClasses.ts | 状态类 |',
          '| DistillProposalCard | src/components/DistillProposalCard.tsx | 人审卡 |',
          '',
        ].join('\n')
      );

      await syncDocs({ projectPath: testDir }, io);
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('DistillProposalCard.tsx');

      // 修复前：--check 每跑必报「包含已删除的模块」不收敛
      io = captureIO();
      const check = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(check).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('未登记的 .tsx 源文件应进入 added，写入模式生成表格行', async () => {
      const testDir = path.join(tempDir, 'tsx-added');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'util.ts'), 'export const util = 1;');
      fs.writeFileSync(path.join(srcDir, 'Card.tsx'), 'export const Card = () => null;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| util | src/util.ts | util |'
      );

      const check = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(check).toEqual({ kind: 'fail', reason: expect.stringContaining('文档不是最新') });
      expect(io.outText()).toContain('Card.tsx');

      await syncDocs({ projectPath: testDir }, io);
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('Card.tsx');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('真实存在的非扫描扩展名登记行（.js/.jsx）也不得误删（存在性过滤兜底）', async () => {
      const testDir = path.join(tempDir, 'js-row');
      const srcDir = path.join(testDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'helper.js'), 'module.exports = {};');
      fs.writeFileSync(path.join(srcDir, 'Helper.jsx'), 'export default () => null;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        [
          '# CAPABILITIES.md', '',
          '> 最后更新: 2026-01-01', '',
          '| 模块 | 文件 | 说明 |', '|------|------|------|',
          '| helper | src/helper.js | 手工登记 |',
          '| Helper | src/Helper.jsx | 手工登记 |',
          '',
        ].join('\n')
      );

      await syncDocs({ projectPath: testDir }, io);
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('src/helper.js');
      expect(content).toContain('src/Helper.jsx');

      io = captureIO();
      const check = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(check).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('basename 碰撞的幽灵条目（文件已删但同名文件存在）也应被移除', async () => {
      const testDir = path.join(tempDir, 'ghost-basename-collision');
      const srcA = path.join(testDir, 'src', 'a');
      fs.mkdirSync(srcA, { recursive: true });

      // 真实存在的同名文件
      fs.writeFileSync(path.join(srcA, 'routes.ts'), 'export const routes = 1;');

      // CAPABILITIES.md 另有一条指向不存在路径的 routes.ts（basename 碰撞，
      // 按 basename 对比时永远不可见 —— 2026-08-08 CI 4 连红事故）
      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        [
          '# CAPABILITIES.md', '',
          '> 最后更新: 2026-01-01', '', '---', '',
          '| 模块 | 文件 | 说明 |', '|------|------|------|',
          '| routes | src/a/routes.ts | 真实文件 |',
          '| routes | src/ghost/routes.ts | 幽灵条目 |',
          '',
        ].join('\n'),
      );

      await syncDocs({ projectPath: testDir }, io);
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('src/a/routes.ts');
      expect(content).not.toContain('src/ghost/routes.ts');

      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });

  describe('module 模式（governance.capabilities.mode=module）', () => {
    /** 写入 module 模式配置 */
    const writeModuleConfig = (testDir: string) => {
      const yaml = require('../../../utils/yaml');
      fs.mkdirSync(path.join(testDir, '.harness'), { recursive: true });
      fs.writeFileSync(
        path.join(testDir, '.harness', 'config.yml'),
        yaml.dump({ governance: { capabilities: { mode: 'module' } } })
      );
    };

    it('写入模式不自动加文件行', async () => {
      const testDir = path.join(tempDir, 'module-no-autorow');
      writeModuleConfig(testDir);
      fs.mkdirSync(path.join(testDir, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(testDir, 'src', 'newdir'), { recursive: true });
      fs.writeFileSync(path.join(testDir, 'src', 'core', 'a.ts'), 'export const a = 1;');
      fs.writeFileSync(path.join(testDir, 'src', 'newdir', 'b.ts'), 'export const b = 1;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| 核心 | src/core/ | 核心模块 |'
      );

      const result = await syncDocs({ projectPath: testDir }, io);
      // 有未覆盖目录，仍报不同步
      expect(result).toEqual({ kind: 'ok' });
      // 但不自动给 b.ts 加表格行
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).not.toContain('b.ts');
      expect(content).toContain('src/core/');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('--check 模式 added 聚合为未覆盖目录', async () => {
      const testDir = path.join(tempDir, 'module-check-dirs');
      writeModuleConfig(testDir);
      fs.mkdirSync(path.join(testDir, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(testDir, 'src', 'newdir'), { recursive: true });
      fs.writeFileSync(path.join(testDir, 'src', 'core', 'a.ts'), 'export const a = 1;');
      fs.writeFileSync(path.join(testDir, 'src', 'newdir', 'b.ts'), 'export const b = 1;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| 核心 | src/core/ | 核心模块 |'
      );

      const result = await syncDocs({ projectPath: testDir, check: true }, io);
      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('文档不是最新') });
      expect(io.outText()).toContain('未登记以下模块（目录）');
      expect(io.outText()).toContain('src/newdir/');

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('--json 模式 added 输出聚合目录', async () => {
      const testDir = path.join(tempDir, 'module-json-dirs');
      writeModuleConfig(testDir);
      fs.mkdirSync(path.join(testDir, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(testDir, 'src', 'newdir'), { recursive: true });
      fs.writeFileSync(path.join(testDir, 'src', 'core', 'a.ts'), 'export const a = 1;');
      fs.writeFileSync(path.join(testDir, 'src', 'newdir', 'b.ts'), 'export const b = 1;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        '# Capabilities\n\n| 模块 | 文件 | 说明 |\n|------|------|------|\n| 核心 | src/core/ | 核心模块 |'
      );

      const result = await syncDocs({ projectPath: testDir, check: true, json: true }, io);
      expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining('文档不是最新') });

      const jsonCall = io.outRecords().map(chunk => [chunk] as string[]).find(
        (call: unknown[]) => typeof call[0] === 'string' && call[0].startsWith('{')
      );
      expect(jsonCall).toBeDefined();
      const parsed = JSON.parse(jsonCall![0]);
      expect(parsed.added).toEqual([{ dir: 'src/newdir/' }]);
      expect(parsed.resolution.some((r: any) => r.action === 'register-capability-dirs')).toBe(true);

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('幽灵行仍剔除', async () => {
      const testDir = path.join(tempDir, 'module-ghost');
      writeModuleConfig(testDir);
      fs.mkdirSync(path.join(testDir, 'src', 'a'), { recursive: true });
      fs.writeFileSync(path.join(testDir, 'src', 'a', 'kept.ts'), 'export const kept = 1;');

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        [
          '# CAPABILITIES.md', '',
          '> 最后更新: 2026-01-01', '',
          '| 模块 | 文件 | 说明 |', '|------|------|------|',
          '| kept | src/a/kept.ts | 真实文件 |',
          '| ghost | src/a/ghost.ts | 幽灵条目 |',
          '',
        ].join('\n')
      );

      await syncDocs({ projectPath: testDir }, io);
      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content).toContain('src/a/kept.ts');
      expect(content).not.toContain('ghost.ts');

      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });

  describe('--compact 迁移', () => {
    it('同目录 ≥2 个文件条目折叠为目录条目，且幂等', async () => {
      const testDir = path.join(tempDir, 'compact-basic');
      fs.mkdirSync(testDir, { recursive: true });

      fs.writeFileSync(
        path.join(testDir, 'CAPABILITIES.md'),
        [
          '# CAPABILITIES.md', '',
          '> 最后更新: 2026-01-01', '',
          '<!-- PRESERVE:说明 -->',
          '手工说明',
          '<!-- /PRESERVE:说明 -->', '',
          '| 模块 | 文件 | 说明 |', '|------|------|------|',
          '| foo | src/core/foo.ts | Foo 模块 |',
          '| bar | src/core/bar.ts | Bar 模块 |',
          '| solo | src/utils/solo.ts | 单独文件 |',
          '',
        ].join('\n')
      );

      const result = await syncDocs({ projectPath: testDir, compact: true }, io);
      expect(result).toEqual({ kind: 'ok' });

      const content = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      // 折叠为目录条目（说明取组内第一行）
      expect(content).toContain('| core | src/core/ | Foo 模块 |');
      expect(content).not.toContain('src/core/bar.ts');
      // 单独成组的文件行保留
      expect(content).toContain('src/utils/solo.ts');
      // 非表格内容原样保留
      expect(content).toContain('<!-- PRESERVE:说明 -->');
      expect(content).toContain('手工说明');

      // 幂等：再跑一遍内容不变
      await syncDocs({ projectPath: testDir, compact: true }, io);
      const content2 = fs.readFileSync(path.join(testDir, 'CAPABILITIES.md'), 'utf-8');
      expect(content2).toBe(content);

      fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('CAPABILITIES.md 不存在时返回 false', async () => {
      const testDir = path.join(tempDir, 'compact-missing');
      fs.mkdirSync(testDir, { recursive: true });

      const result = await syncDocs({ projectPath: testDir, compact: true }, io);
      expect(result).toEqual({ kind: 'ok' });

      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });
});
