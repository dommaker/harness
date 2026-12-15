/**
 * sync-docs 的 CONTEXT.md 落点测试（harness#150）
 *
 * #132 把 init/validate 的脚手架三态收进 scaffold 模块，但 sync-docs 的
 * `createContextMd` 是票口径外的第 9 处同形写手：自带一份 CONTEXT.md 模板正文，
 * 与正本 `renderContextDoc` 已漂移。本票把它改消费正本（contextDocFile + runPlan）。
 *
 * 这里零真实文件系统（注入内存 fs 替身，手法照 scaffold.test.ts）钉三件事：
 * 1. 对撞：同一目录经 init（contextDocFile）与 sync-docs（createContextMd）生成的
 *    CONTEXT.md 骨架逐字相同（两条路径归一到单一正本）。
 * 2. 正本文案：并入副本独有的两行引导、四节占位取 HTML 注释形。
 * 3. 只在缺失时写：present → exists 分支不覆盖，正常 contextMissing 只走 created。
 */

import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

import * as path from 'path';
import chalk from 'chalk';

import { contextDocFile, type ScaffoldFileSystem } from '../scaffold';
import { createContextMd } from '../sync-docs/context-syncer';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  cyan: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
}));

/** 内存 fs 替身：写盘内容、建过的目录可断言 */
class MemoryFs implements ScaffoldFileSystem {
  readonly files = new Map<string, string>();
  readonly dirs: string[] = [];

  seed(target: string, content: string): void {
    this.files.set(target, content);
  }
  async exists(target: string): Promise<boolean> {
    return this.files.has(target);
  }
  async mkdir(dir: string): Promise<void> {
    this.dirs.push(dir);
  }
  async writeFile(target: string, content: string): Promise<void> {
    this.files.set(target, content);
  }
  async chmod(): Promise<void> {
    /* CONTEXT.md 无权限位 */
  }
}

const PROJECT = '/srv/project';
const USER_CONTENT = '# src\n\n我自己写的，不许覆盖\n';

/**
 * CONTEXT.md 骨架正文的冻结字面量（harness#158）：正本 `renderContextDoc('src')` 被改必红。
 * 上面的对撞闸只证明「init 与 sync-docs 同源」——两侧一起漂它看不见（复审 M3：给正本
 * 加一行 → 60/60 全绿）。骨架正文整体由此处逐字钉住，改骨架必须显式改这份字面量。
 */
const CONTEXT_MD_SKELETON = `# src

> 此文件描述 src 目录的职责和上下文
> 更新前先列出文档当前说法、代码实际情况和可核对证据。
> 代码改动直接涉及的事实时同步更新，并与代码一起评审。
> 后台自主修改先列出原因、证据和文件范围，经人批准后执行。

## 职责

<!-- 本目录的核心职责是什么 -->

## 核心导出

<!-- 本目录对外暴露的主要模块/函数 -->

## 依赖关系

<!-- 本目录依赖哪些其他模块，谁依赖本目录 -->

## 注意事项

<!-- 开发时需要注意的约束或约定 -->
`;

let fs: MemoryFs;
let io: CapturingIO;

beforeEach(() => {
  jest.clearAllMocks();
  fs = new MemoryFs();
  io = captureIO();
});

describe('createContextMd 消费 scaffold 正本（harness#150）', () => {
  it('对撞：sync-docs 落点与 init 站点生成的骨架逐字相同', async () => {
    await expect(createContextMd(PROJECT, 'src', io, fs)).resolves.toBe('created');
    const written = fs.files.get(path.join(PROJECT, 'src', 'CONTEXT.md'));

    // init 侧经由同一个 contextDocFile 工厂落盘（见 init.ts 的 contextDocPlan）——
    // 两侧共用单一正本，任何一份偷偷漂移都会在这里撞红
    expect(written).toBe(contextDocFile(PROJECT, 'src').content);
  });

  it('骨架正文逐字冻结：正本 renderContextDoc 被改必红（#158，M3 假闸补钉）', () => {
    expect(contextDocFile(PROJECT, 'src').content).toBe(CONTEXT_MD_SKELETON);
  });

  it('正本文案钉住：证据、同步边界和后台人审引导 + 注释形占位', async () => {
    const content = contextDocFile(PROJECT, 'src').content;

    expect(content).toContain('> 更新前先列出文档当前说法、代码实际情况和可核对证据。');
    expect(content).toContain('> 代码改动直接涉及的事实时同步更新，并与代码一起评审。');
    expect(content).toContain('> 后台自主修改先列出原因、证据和文件范围，经人批准后执行。');
    expect(content).not.toContain('先由人确认需要更新的文件和范围');
    expect(content).not.toContain('请求它分析并填写');
    expect(content).toContain('<!-- 本目录的核心职责是什么 -->');
    expect(content).not.toContain('本目录的核心职责是？');
  });

  it('缺失才写：present → exists 分支，用户内容一字节不动', async () => {
    const target = path.join(PROJECT, 'src', 'CONTEXT.md');
    fs.seed(target, USER_CONTENT);

    await expect(createContextMd(PROJECT, 'src', io, fs)).resolves.toBe('exists');

    expect(fs.files.get(target)).toBe(USER_CONTENT);
    expect(fs.dirs).toEqual([]);
    expect(printed(io)).toEqual(['src/CONTEXT.md 已存在']);
    expect(chalk.gray).toHaveBeenCalledWith('src/CONTEXT.md 已存在');
  });

  it('created 态：绿字文案由 runPlan 打印，与 init 落盘态同源', async () => {
    await createContextMd(PROJECT, 'src', io, fs);

    expect(printed(io)).toEqual(['✅ 已创建 src/CONTEXT.md']);
    expect(chalk.green).toHaveBeenCalledWith('✅ 已创建 src/CONTEXT.md');
  });
});

/** stdout 每次写入的文本（去掉 log 补的换行） */
function printed(capture: CapturingIO): string[] {
  return capture.outRecords().map(chunk => chunk.replace(/\n$/, ''));
}
