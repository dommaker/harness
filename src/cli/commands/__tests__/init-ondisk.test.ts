/**
 * init 落盘集成测试（harness#132）
 *
 * init.test.ts 把 fs/promises 整体 mock 掉，只能看到「调过 writeFile」，看不到
 * 真写出了什么内容。本文件不 mock 任何 IO：在临时目录里真跑两遍 init——
 * 第一遍断言 8 个受管文件的落盘字节，第二遍（文件已在场且被用户改过）断言
 * 8 站点各自的第三态、用户内容一字节不动、以及「打印片段 == 真正落盘的内容」。
 * ADR-0029：custom-constraints.yml 示例站与 AGENTS.md 治理契约段 writer 已随
 * 文本注入层关停移除，落盘集合同步收缩。
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as yaml from '../../../utils/yaml';
import { init, type InitOptions } from '../init';
import { captureIO, type CapturingIO } from '../../../test-setup/capture-io';

jest.mock('chalk', () => ({
  blue: jest.fn((s: string) => s),
  yellow: jest.fn((s: string) => s),
  green: jest.fn((s: string) => s),
  gray: jest.fn((s: string) => s),
  red: jest.fn((s: string) => s),
  cyan: jest.fn((s: string) => s),
  bold: jest.fn((s: string) => s),
}));

const INIT_OPTIONS = { preset: 'standard' as const, governance: 'standard' as const };

/** 版本号随发布漂移，冻结时归一化 */
function normalize(text: string, root: string): string {
  return text.split(root).join('<P>').replace(/\(v[\d.]+\)/g, '(v*)');
}

async function makeProject(withGit = true): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-scaffold-'));
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'index.ts'), 'export const x = 1;\n');
  if (withGit) await fs.mkdir(path.join(root, '.git'));
  return root;
}

/** expected 里的行按顺序出现在 lines 中（中间可夹片段正文等其他行） */
function expectOrderedSubsequence(lines: string[], expected: string[]): void {
  let cursor = -1;
  for (const want of expected) {
    const found = lines.indexOf(want, cursor + 1);
    if (found <= cursor) throw new Error(`第三态缺失或顺序错乱: ${want}\n实际输出:\n${lines.join('\n')}`);
    cursor = found;
  }
}

/**
 * .git/hooks/pre-push 的字节级冻结基线（harness#144；正本：`scaffold-templates.renderPrePushHook`）。
 * 三道决定都在这里被钉住：整仓全量（`check` 不带 `--staged`）+ validate、任一失败 exit 1、
 * 无增量解析/无逃生机制。改模板必须同步改这份基线——「同步」这个动作正是拦住门禁被削弱的地方。
 */
const PRE_PUSH_HOOK_BYTES = `#!/bin/sh
# Harness pre-push hook

echo "🔍 Running harness pre-push checks (whole repo)..."

# 分工：pre-commit 查暂存的（增量、快反馈），pre-push 查整仓的（全量、兜底）。
# 同一次改动跑两遍是设计使然——这道拦的是 git commit --no-verify 绕出去的内容。
# 本地 hook 只是自检与提醒，真正的门禁在服务端 CI；逃生口只有 git 原生 push --no-verify。
# 不解析 pre-push 从 stdin 收到的 ref 清单，子进程一律不给它读（< /dev/null）。
npx @dommaker/harness check < /dev/null
if [ $? -ne 0 ]; then
  echo "❌ Iron law check failed"
  exit 1
fi

npx @dommaker/harness validate < /dev/null
if [ $? -ne 0 ]; then
  echo "❌ Validate failed"
  exit 1
fi

echo "✅ All pre-push checks passed"
`;

/**
 * src/CONTEXT.md 骨架的字节级冻结基线（harness#158；正本：`scaffold-templates.renderContextDoc('src')`）。
 * #150 把 init 与 sync-docs 归一到单一正本后，「改正本无测试报警」成了新缺口（复审 M3：
 * 给正本加一行 → 全绿）。改骨架必须同步改这份基线——「同步」这个动作正是拦住骨架被静改的地方。
 */
const CONTEXT_MD_BYTES = `# src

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

describe('init 真落盘（无 IO mock）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('第一遍：受管文件逐字节落盘，整屏输出逐字冻结', async () => {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();

    expect(await init({ ...INIT_OPTIONS, projectPath: root }, io)).toEqual({ kind: 'ok' });

    // 冻结的整屏 = scaffold 8 站点 + 治理段 writer 的落盘提示。#149 前 io 在
    // setupGovernance 调用点被丢，治理 writer 的提示逃到 process.stdout、不进捕获面；
    // io 贯通后它回到捕获面，真机输出的字节不变。
    expect(normalize(io.outText(), root)).toBe(`🚀 初始化 harness 配置...
配置目录: <P>/.harness
预设: standard
治理级别: standard
✅ 已创建配置文件: <P>/.harness/config.yml (v*)
✅ 已创建示例检查点文件: <P>/.harness/checkpoints.yml
✅ 已创建 Resolutions 文件: <P>/.harness/resolutions.json
✅ 已创建 .git/hooks/pre-commit
✅ 已创建 .git/hooks/pre-push
✅ 已创建 .github/workflows/harness-check.yml

📋 设置治理文件...
✅ 已创建 CHANGELOG.md
✅ 已创建 src/CONTEXT.md
治理检查已由 harness-check.yml 覆盖，跳过创建 harness-governance.yml

✅ harness 初始化完成！

下一步:
  1. 编辑 .harness/config.yml 自定义配置
  2. 正常开发：每次 git commit 查暂存的（增量快反馈），每次 git push 查整仓的（全量兜底）——重复是设计使然
  3. 运行 harness status 查看状态

💡 提示: 使用 harness init --print-snippets 查看配置代码片段
`);

    const read = (rel: string) => fs.readFile(path.join(root, rel), 'utf-8');

    const hook = await read('.git/hooks/pre-commit');
    expect(hook.startsWith('#!/bin/sh\n# Harness pre-commit hook\n')).toBe(true);
    expect(hook).toContain('echo "🔍 Running harness checks..."');
    expect(hook).toContain('npx @dommaker/harness check --staged');
    expect(hook.endsWith('echo "✅ All checks passed"\n')).toBe(true);

    // 第 9 站点（#144）：字节级冻结，改模板必须同步改这份基线（同 GITLAB_PLAIN 手法）
    expect(await read('.git/hooks/pre-push')).toBe(PRE_PUSH_HOOK_BYTES);

    expect(await read('.github/workflows/harness-check.yml')).toContain('name: Harness Check');
    expect(await read('.harness/checkpoints.yml')).toContain('id: build-success');
    expect(JSON.parse(await read('.harness/resolutions.json')).capability_sync).toBeDefined();
    expect(await read('CHANGELOG.md')).toContain('Keep a Changelog');
    // src/CONTEXT.md 骨架（#158）：字节级冻结，同 PRE_PUSH_HOOK_BYTES 手法
    expect(await read('src/CONTEXT.md')).toBe(CONTEXT_MD_BYTES);

    for (const hookFile of ['.git/hooks/pre-commit', '.git/hooks/pre-push']) {
      const stat = await fs.stat(path.join(root, hookFile));
      expect(stat.mode & 0o111).toBeTruthy();
    }
  });

  it('第二遍（harness 自己的文件在场）：8 站点走冲突分支，打印片段即磁盘正文', async () => {
    const root = await makeProject();
    roots.push(root);
    await init({ ...INIT_OPTIONS, projectPath: root }, captureIO());

    const io = captureIO();
    await init({ ...INIT_OPTIONS, projectPath: root }, io);
    const lines = io.outLines();

    // 顺序 = init 的落盘顺序；harness-governance.yml（末站）因既有 workflow 覆盖而跳过
    expectOrderedSubsequence(lines, [
      'checkpoints.yml 已存在，跳过',
      'resolutions.json 已存在，跳过',
      '⚠️  .git/hooks/pre-commit 已存在',
      '💡 请手动添加以下内容到文件末尾：',
      '⚠️  .git/hooks/pre-push 已存在',
      '💡 请手动添加以下内容到文件末尾：',
      '⚠️  检测到已存在的 CI 配置：',
      '  - .github/workflows/harness-check.yml',
      '💡 请手动添加以下内容到 jobs 中：',
      'CHANGELOG.md 已存在',
      'src/CONTEXT.md 已存在',
      '治理检查已由 harness-check.yml 覆盖，跳过创建 harness-governance.yml',
    ]);

    // 同源不变量（#103 判据）：冲突分支打印的就是磁盘上那份正文
    const hook = await fs.readFile(path.join(root, '.git/hooks/pre-commit'), 'utf-8');
    expect(hook.startsWith('#!/bin/sh\n# Harness pre-commit hook\n')).toBe(true);
    expect(io.outText()).toContain(hook.replace('#!/bin/sh\n# Harness pre-commit hook\n', ''));
    const prePush = await fs.readFile(path.join(root, '.git/hooks/pre-push'), 'utf-8');
    expect(prePush).toBe(PRE_PUSH_HOOK_BYTES);
    expect(io.outText()).toContain(prePush.replace('#!/bin/sh\n# Harness pre-push hook\n', ''));
    const workflow = await fs.readFile(path.join(root, '.github/workflows/harness-check.yml'), 'utf-8');
    expect(io.outText()).toContain(workflow);
  });

  it('第三遍（用户已接管这些文件）：一字节都不改', async () => {
    const root = await makeProject();
    roots.push(root);
    await init({ ...INIT_OPTIONS, projectPath: root }, captureIO());

    const userFiles = {
      '.git/hooks/pre-commit': '#!/bin/sh\n# 我自己的钩子\n',
      '.git/hooks/pre-push': '#!/bin/sh\n# 我自己的推送钩子\n',
      '.github/workflows/harness-check.yml': 'name: 我自己的流水线\n',
      '.harness/checkpoints.yml': 'checkpoints: []\n',
      '.harness/resolutions.json': '{}\n',
      'CHANGELOG.md': '# 我的更新日志\n',
      'src/CONTEXT.md': '# src\n\n我写的\n',
    } as const;
    for (const [rel, content] of Object.entries(userFiles)) {
      await fs.writeFile(path.join(root, rel), content);
    }

    await init({ ...INIT_OPTIONS, projectPath: root }, captureIO());

    for (const [rel, content] of Object.entries(userFiles)) {
      expect(await fs.readFile(path.join(root, rel), 'utf-8')).toBe(content);
    }
  });

  it('治理 CI 站点：github 下既有 workflow 不覆盖治理命令时自建，第二遍告知已存在', async () => {
    const root = await makeProject(false);
    roots.push(root);
    // 用户自带的 workflow 不含治理命令：harness-check 站点走 manual（只打印不落盘），
    // 治理命令无任何覆盖 → 自建 harness-governance.yml（本站点唯一会真落盘的场景）
    await fs.mkdir(path.join(root, '.github/workflows'), { recursive: true });
    await fs.writeFile(path.join(root, '.github/workflows/ci.yml'), 'name: 我自己的流水线\n');
    const first = captureIO();

    await init({ ...INIT_OPTIONS, projectPath: root }, first);
    expect(normalize(first.outText(), root)).toContain('✅ 已创建 .github/workflows/harness-governance.yml');
    const governance = await fs.readFile(path.join(root, '.github/workflows/harness-governance.yml'), 'utf-8');
    expect(governance).toContain('name: Harness Governance');
    expect(governance).toContain('npx @dommaker/harness passes-gate');

    const second = captureIO();
    await init({ ...INIT_OPTIONS, projectPath: root }, second);
    expect(second.outLines()).toContain('harness-governance.yml 已存在');
    expect(await fs.readFile(path.join(root, '.github/workflows/harness-governance.yml'), 'utf-8')).toBe(governance);
  });

  it('治理 CI 站点：--ci none（含 --no-github-actions 别名）带 -g 也一律不建（harness#156 裁决 F1）', async () => {
    // 本用例原是「无 GH Actions 旗帜时自建」——钉的是 #143 有意保留的旧边界；
    // #156 裁决 F1 走「none = 不创建任何 CI 文件」，旧断言整体翻面
    const root = await makeProject(false);
    roots.push(root);
    const io = captureIO();

    await init({ ...INIT_OPTIONS, githubActions: false, projectPath: root }, io);

    expect(io.outLines()).toContain('⚠️  --no-github-actions 已废弃，请改用 --ci none');
    expect(io.outText()).not.toContain('harness-governance.yml');
    expect(await exists(path.join(root, '.github'))).toBe(false);
    expect(await exists(path.join(root, '.gitlab-ci.yml'))).toBe(false);
    // 治理文档面照常：CHANGELOG / CONTEXT.md 不受 CI 豁免影响
    expect(await exists(path.join(root, 'CHANGELOG.md'))).toBe(true);
  });

  it('无 .git 与无源码目录时仍按原措辞告知，不写任何文件', async () => {
    const root = await makeProject(false);
    roots.push(root);
    await fs.rm(path.join(root, 'src'), { recursive: true });

    const io = captureIO();
    await init({ ...INIT_OPTIONS, governance: undefined, projectPath: root }, io);
    expect(io.outLines()).toContain('⚠️  未检测到 Git 仓库，跳过 Git hooks');

    const withDocsDir = await makeProject(false);
    roots.push(withDocsDir);
    const io2 = captureIO();
    await init({ ...INIT_OPTIONS, projectPath: withDocsDir }, io2);
    expect(io2.outText()).not.toContain('不存在，跳过 CONTEXT.md');
  });
});

describe('init 重跑保留消费方配置（harness#210，真落盘）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('旧 config.yml 的非受管键原样保留并逐名列出，preset 与版本戳照常更新', async () => {
    const root = await makeProject();
    roots.push(root);
    await fs.mkdir(path.join(root, '.harness'), { recursive: true });
    await fs.writeFile(path.join(root, '.harness', 'config.yml'), `preset: relaxed
governance:
  level: standard
  context_files:
    enabled: true
    # AUTO-GENERATED:required_dirs
    required_dirs:
      - apps/api/src
      - packages/shared/src
    # /AUTO-GENERATED:required_dirs
    generated_by: pnpm gen:required-dirs
consumer:
  nested:
    keep: true
harness:
  version: 0.0.0
  consumer: keep
`);

    const io = captureIO();
    expect(await init({ preset: 'standard', gitHooks: false, ci: 'none', projectPath: root }, io))
      .toEqual({ kind: 'ok' });

    const configText = await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8');
    expect(configText).toContain('    # AUTO-GENERATED:required_dirs\n    required_dirs:');
    expect(configText).toContain('    # /AUTO-GENERATED:required_dirs');
    const config = yaml.load(configText) as {
      preset: string;
      governance: {
        level: string;
        context_files: {
          enabled: boolean;
          required_dirs: string[];
          generated_by: string;
        };
      };
      consumer: unknown;
      harness: { version: string; consumer: string };
    };
    expect(config.preset).toBe('standard');
    expect(config.governance).toEqual({
      level: 'standard',
      context_files: {
        enabled: true,
        required_dirs: ['apps/api/src', 'packages/shared/src'],
        generated_by: 'pnpm gen:required-dirs',
      },
    });
    expect(config.consumer).toEqual({ nested: { keep: true } });
    expect(config.harness.version).not.toBe('0.0.0');
    expect(config.harness.consumer).toBe('keep');
    expect(io.outLines()).toContain('保留 3 个非受管键：governance、consumer、harness');
  });

  it('显式 -g 时 governance 整段按新档位覆盖，其余消费方键仍保留', async () => {
    const root = await makeProject();
    roots.push(root);
    await fs.mkdir(path.join(root, '.harness'), { recursive: true });
    await fs.writeFile(path.join(root, '.harness', 'config.yml'), `preset: standard
governance:
  level: strict
  context_files:
    enabled: true
    required_dirs:
      - old/consumer/path
  consumer_only: remove-me
consumer:
  keep: true
harness:
  version: 0.0.0
`);

    const io = captureIO();
    expect(await init({
      preset: 'standard',
      governance: 'minimal',
      gitHooks: false,
      ci: 'none',
      projectPath: root,
    }, io)).toEqual({ kind: 'ok' });

    const config = yaml.load(await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8')) as {
      governance: {
        level: string;
        context_files: { enabled: boolean; required_dirs: string[] };
        consumer_only?: string;
      };
      consumer: unknown;
    };
    expect(config.governance.level).toBe('minimal');
    expect(config.governance.context_files).toEqual({ enabled: false, required_dirs: [] });
    expect(config.governance.consumer_only).toBeUndefined();
    expect(config.consumer).toEqual({ keep: true });
    expect(io.outLines()).toContain('保留 1 个非受管键：consumer');
  });
});

// ── CI 平台维度（harness#143）：落盘正文的字节级正本 ─────────────────────

const RULES = `  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == "main"
    - if: $CI_COMMIT_BRANCH == "master"
`;

const GITLAB_PLAIN = `# 由 harness init 生成 —— 以下 harness-* 任务是 harness 的 CI 接线
# 门禁真正生效还需在 GitLab 侧开分支保护：pipeline 成功才允许合并

image: node:20

stages:
  - test

harness-check:
  stage: test
  script:
    - npm ci
    - npx @dommaker/harness check
    - npx @dommaker/harness validate
    - npx @dommaker/harness passes-gate
${RULES}`;

const GITLAB_GOVERNED = GITLAB_PLAIN + `
harness-governance:
  stage: test
  script:
    - npm ci
    - npx @dommaker/harness check
    - npx @dommaker/harness passes-gate
${RULES}
harness-docs-freshness:
  stage: test
  script:
    - npm ci
    - npx @dommaker/harness sync-docs --check
${RULES}  allow_failure: true
`;

/** GitLab 站点的 harness-check 任务正文（冲突分支打印的 job 片段即此份） */
const GITLAB_CHECK_JOB = GITLAB_PLAIN.slice(GITLAB_PLAIN.indexOf('harness-check:'));

const CI_OPTIONS = { preset: 'standard' as const };

async function exists(rel: string): Promise<boolean> {
  try {
    await fs.access(rel);
    return true;
  } catch {
    return false;
  }
}

describe('init --ci 平台维度（harness#143，真落盘）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('--ci gitlab：逐字节落盘 .gitlab-ci.yml，不写 GH workflow，平台持久化进 config.yml', async () => {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();

    expect(await init({ ...CI_OPTIONS, ci: 'gitlab', projectPath: root }, io)).toEqual({ kind: 'ok' });

    expect(await fs.readFile(path.join(root, '.gitlab-ci.yml'), 'utf-8')).toBe(GITLAB_PLAIN);
    expect(await exists(path.join(root, '.github'))).toBe(false);
    expect(io.outLines()).toContain('✅ 已创建 .gitlab-ci.yml');
    expect(io.outLines()).toContain('CI 平台: gitlab');
    expect(await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8')).toContain(
      'ci:\n  platform: gitlab',
    );
  });

  it('迁移方向：gitlab 已持久化后再 --ci github → config.yml 的 ci 键消失，回到 GitHub 形状', async () => {
    const root = await makeProject();
    roots.push(root);
    await init({ ...CI_OPTIONS, ci: 'gitlab', projectPath: root }, captureIO());
    expect(await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8')).toContain(
      'ci:\n  platform: gitlab',
    );

    const io = captureIO();
    expect(await init({ ...CI_OPTIONS, ci: 'github', projectPath: root }, io)).toEqual({ kind: 'ok' });

    // github 是缺省平台，非默认平台才写键（旧配置零迁移）——显式 --ci github 必须把
    // 已持久化的 ci: 键抹掉，而不是留下 platform: github（harness#158 补钉，复审 M9 留口）
    const config = yaml.load(await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8')) as Record<string, unknown>;
    expect('ci' in config).toBe(false);
    expect(io.outText()).not.toContain('CI 平台:');
    expect(await fs.readFile(path.join(root, '.github/workflows/harness-check.yml'), 'utf-8'))
      .toContain('name: Harness Check');
    // 旧的 gitlab 站点是用户文件，不删不动
    expect(await fs.readFile(path.join(root, '.gitlab-ci.yml'), 'utf-8')).toBe(GITLAB_PLAIN);
  });

  it('第二趟（.gitlab-ci.yml 已在场）：manual 态，用户内容一字节不动，打印的 job 片段即落盘正文的一部分', async () => {
    const root = await makeProject();
    roots.push(root);
    await init({ ...CI_OPTIONS, ci: 'gitlab', projectPath: root }, captureIO());
    const gitlabFile = path.join(root, '.gitlab-ci.yml');
    const userContent = '# 我自己的流水线\n\ntest:\n  script:\n    - echo hi\n';
    await fs.writeFile(gitlabFile, userContent);

    const io = captureIO();
    await init({ ...CI_OPTIONS, ci: 'gitlab', projectPath: root }, io);

    expect(io.outLines()).toContain('⚠️  .gitlab-ci.yml 已存在');
    expect(io.outLines()).toContain('💡 请手动添加以下内容到文件中：');
    expect(io.outText()).toContain(GITLAB_CHECK_JOB);
    expect(await fs.readFile(gitlabFile, 'utf-8')).toBe(userContent);
    expect(await exists(path.join(root, '.github'))).toBe(false);
  });

  it('--ci gitlab -g standard：治理任务并入同一份 .gitlab-ci.yml，docs 新鲜度 allow_failure: true', async () => {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();

    await init({ ...INIT_OPTIONS, ci: 'gitlab', projectPath: root }, io);

    expect(await fs.readFile(path.join(root, '.gitlab-ci.yml'), 'utf-8')).toBe(GITLAB_GOVERNED);
    expect(await exists(path.join(root, '.github'))).toBe(false);
    expect(io.outText()).not.toContain('harness-governance.yml');
  });

  it('平台持久化：裸 init 与 --print-snippets 都按 config.yml 的 ci.platform 出面', async () => {
    const root = await makeProject();
    roots.push(root);
    await init({ ...CI_OPTIONS, ci: 'gitlab', projectPath: root }, captureIO());
    await fs.rm(path.join(root, '.gitlab-ci.yml'));

    const bare = captureIO();
    await init({ ...CI_OPTIONS, projectPath: root }, bare);
    expect(bare.outLines()).toContain('✅ 已创建 .gitlab-ci.yml');
    expect(bare.outText()).not.toContain('harness-check.yml');
    expect(await fs.readFile(path.join(root, '.gitlab-ci.yml'), 'utf-8')).toBe(GITLAB_PLAIN);
    // 裸 init 重写 config.yml 时不得丢掉已持久化的平台
    expect(await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8')).toContain(
      'ci:\n  platform: gitlab',
    );

    const snippets = captureIO();
    await init({ ...CI_OPTIONS, printSnippets: true, projectPath: root }, snippets);
    expect(snippets.outLines()).toContain('GitLab CI:');
    expect(snippets.outText()).toContain(GITLAB_CHECK_JOB);
    expect(snippets.outText()).not.toContain('GitHub Actions:');
  });

  it('--ci none 不落任何 CI 文件；--no-github-actions 与之等价并打 deprecation warning', async () => {
    const noneRoot = await makeProject();
    roots.push(noneRoot);
    const none = captureIO();
    await init({ ...CI_OPTIONS, ci: 'none', projectPath: noneRoot }, none);
    expect(await exists(path.join(noneRoot, '.github'))).toBe(false);
    expect(await exists(path.join(noneRoot, '.gitlab-ci.yml'))).toBe(false);
    expect(none.outText()).not.toContain('已废弃');
    expect(await fs.readFile(path.join(noneRoot, '.harness', 'config.yml'), 'utf-8')).toContain(
      'ci:\n  platform: none',
    );

    const legacyRoot = await makeProject();
    roots.push(legacyRoot);
    const legacy = captureIO();
    await init({ ...CI_OPTIONS, githubActions: false, projectPath: legacyRoot }, legacy);
    expect(legacy.outLines()).toContain('⚠️  --no-github-actions 已废弃，请改用 --ci none');
    expect(await exists(path.join(legacyRoot, '.github'))).toBe(false);
    expect(await fs.readFile(path.join(legacyRoot, '.harness', 'config.yml'), 'utf-8')).toContain(
      'ci:\n  platform: none',
    );
  });

  it('--ci gitlab 与 --no-github-actions 同时给出：用法错误且什么都不落盘', async () => {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();

    const result = await init({ ...CI_OPTIONS, ci: 'gitlab', githubActions: false, projectPath: root }, io);

    expect(result).toEqual({
      kind: 'usage-error',
      reason: expect.stringContaining('--no-github-actions'),
    });
    expect(io.errText()).toContain('用法错误');
    expect(await exists(path.join(root, '.gitlab-ci.yml'))).toBe(false);
    expect(await exists(path.join(root, '.harness', 'config.yml'))).toBe(false);
  });

  it('--ci 非法值：用法错误并列出可取值', async () => {
    const root = await makeProject();
    roots.push(root);
    // CLI 边界：commander 把用户敲的字符串原样递进来，合法域由命令层校验
    const dirty = { ci: 'bitbucket' as unknown as InitOptions['ci'] };

    const result = await init({ ...CI_OPTIONS, ...dirty, projectPath: root }, captureIO());

    expect(result).toEqual({
      kind: 'usage-error',
      reason: expect.stringContaining('github | gitlab | none'),
    });
    expect(await exists(path.join(root, '.gitlab-ci.yml'))).toBe(false);
  });

  it('config.yml YAML 解析失败时 fail-loud，原配置与其他站点均不落盘', async () => {
    const root = await makeProject();
    roots.push(root);
    const configPath = path.join(root, '.harness', 'config.yml');
    const dirty = 'preset: standard\nci:\n  platform: [\n';
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, dirty);

    const io = captureIO();
    const result = await init({ ...CI_OPTIONS, projectPath: root }, io);

    expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining(configPath) });
    expect(io.errText()).toContain('无法读取旧配置');
    expect(await fs.readFile(configPath, 'utf-8')).toBe(dirty);
    expect(await exists(path.join(root, '.harness/checkpoints.yml'))).toBe(false);
    expect(await exists(path.join(root, '.github/workflows/harness-check.yml'))).toBe(false);
    expect(await exists(path.join(root, '.gitlab-ci.yml'))).toBe(false);
  });

  it.each(['null\n', '[]\n', 'scalar\n'])('非 map 旧配置（%#）也返回 fail，且不覆盖原文件', async dirty => {
    const root = await makeProject();
    roots.push(root);
    const configPath = path.join(root, '.harness', 'config.yml');
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, dirty);

    const result = await init({ ...CI_OPTIONS, projectPath: root }, captureIO());

    expect(result).toEqual({ kind: 'fail', reason: expect.stringContaining(configPath) });
    expect(await fs.readFile(configPath, 'utf-8')).toBe(dirty);
    expect(await exists(path.join(root, '.harness/checkpoints.yml'))).toBe(false);
  });
});

// ── --ci × -g 组合边界（harness#156）：none = 零 CI 文件；-g 值域校验在命令入口 ──

/** 项目下全部文件的相对路径（排序），逐字冻结「落盘文件集合」这个投影 */
async function listProjectFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
  await walk(root);
  return out.sort();
}

describe('init --ci × -g 组合边界（harness#156，真落盘）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('--ci none -g standard：零 CI 文件、治理文档面照常；落盘文件集合与 config.yml 两投影逐字冻结', async () => {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();

    expect(await init({ ...INIT_OPTIONS, ci: 'none', projectPath: root }, io)).toEqual({ kind: 'ok' });

    // 投影一：落盘文件集合逐字冻结。反证可跑——把 setupGovernanceWorkflow 的豁免写回
    // `platform === 'gitlab'`（不豁免 none），集合里会多出
    // `.github/workflows/harness-governance.yml`，本断言即红（harness#156 F1 的形态）
    expect(await listProjectFiles(root)).toEqual([
      '.git/hooks/pre-commit',
      '.git/hooks/pre-push',
      '.harness/checkpoints.yml',
      '.harness/config.yml',
      '.harness/resolutions.json',
      'CHANGELOG.md',
      'src/CONTEXT.md',
      'src/index.ts',
    ]);

    // 投影二：config.yml 逐字冻结（版本号随发布漂移，归一化）——ci.platform: none
    // 与磁盘状态一致：配置声称不接任何 CI 平台，磁盘上也没有任何 CI 文件
    const config = await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8');
    expect(config.replace(/version: [\d.]+/, 'version: *')).toBe(`preset: standard
governance:
  level: standard
  docs:
    sync_command: harness sync-docs
    check_on_ci: true
    files:
      - CAPABILITIES.md
      - README.md
  context_files:
    enabled: true
    required_dirs: []
  changelog:
    format: keep-a-changelog
  testing:
    test_first: true
    coverage_threshold: 85
    incremental_coverage: false
ci:
  platform: none
harness:
  version: *
`);

    // 治理文档面（CHANGELOG / CONTEXT.md）在 none 下照常生成，不受 CI 豁免影响
    expect(await fs.readFile(path.join(root, 'CHANGELOG.md'), 'utf-8')).toContain('Keep a Changelog');
    expect(await fs.readFile(path.join(root, 'src/CONTEXT.md'), 'utf-8')).toBe(CONTEXT_MD_BYTES);
  });

  it('-g 非法值在 github / gitlab / none 三平台后果一致：usage-error、零落盘（钉「一致」本身）', async () => {
    // CLI 边界：commander 把用户敲的字符串原样递进来，合法域由命令入口校验
    const dirty = { governance: 'bogus' as unknown as InitOptions['governance'] };
    const runs: Array<{ platform: string; result: unknown; files: string[]; err: string }> = [];

    for (const platform of ['github', 'gitlab', 'none'] as const) {
      const root = await makeProject();
      roots.push(root);
      const io = captureIO();
      const result = await init({ ...CI_OPTIONS, ...dirty, ci: platform, projectPath: root }, io);
      runs.push({ platform, result, files: await listProjectFiles(root), err: io.errText() });
    }

    // 钉的是「三平台一致」这件事本身（harness#156 F2：同一非法输入，gitlab 曾落三个任务、
    // github 曾静默不建治理站），不是各自冻一份基线
    expect(runs[1].result).toEqual(runs[0].result);
    expect(runs[2].result).toEqual(runs[0].result);
    expect(runs[1].files).toEqual(runs[0].files);
    expect(runs[2].files).toEqual(runs[0].files);
    for (const run of runs) {
      expect(run.result).toEqual({
        kind: 'usage-error',
        reason: expect.stringContaining('minimal | standard | strict'),
      });
      expect(run.err).toContain('用法错误');
      // 零落盘：只剩夹具文件（src/index.ts；.git 是空目录不产生文件条目）
      expect(run.files).toEqual(['src/index.ts']);
    }
  });

  it.each(['constructor', 'toString'])(
    '-g %s 不穿透原型链：usage-error、零落盘（harness#164：`in` 走原型链可拿到 Object 构造函数的反证）',
    async dirty => {
      const root = await makeProject();
      roots.push(root);
      const io = captureIO();

      const result = await init(
        { ...CI_OPTIONS, governance: dirty as unknown as InitOptions['governance'], projectPath: root },
        io,
      );

      expect(result).toEqual({
        kind: 'usage-error',
        reason: expect.stringContaining('minimal | standard | strict'),
      });
      expect(io.errText()).toContain('用法错误');
      expect(await listProjectFiles(root)).toEqual(['src/index.ts']);
    },
  );

  it.each(['minimal', 'standard', 'strict'] as const)(
    '-g 合法值 %s 行为不变：ok 且治理级别写进 config.yml',
    async level => {
      const root = await makeProject();
      roots.push(root);

      expect(await init({ ...CI_OPTIONS, governance: level, projectPath: root }, captureIO()))
        .toEqual({ kind: 'ok' });

      const config = await fs.readFile(path.join(root, '.harness', 'config.yml'), 'utf-8');
      expect(config).toContain(`level: ${level}`);
    },
  );
});

// ── --print-snippets 的 CI 片段视图（harness#153）：打印的 job 正文 == 落盘正本的一段 ──

/**
 * harness-check.yml 的字节级冻结基线（正本：`scaffold-templates.HARNESS_CHECK_WORKFLOW`）。
 * 与 `GITLAB_PLAIN` 同族：改模板必须同步改这份基线，而「同步」这个动作正是拦住门禁被削弱的地方。
 */
const HARNESS_CHECK_BYTES = `name: Harness Check

on:
  push:
    branches: [main, master]
  pull_request:
    branches: [main, master]

jobs:
  harness-check:
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install dependencies
        run: npm ci

      - name: Run harness check
        run: npx @dommaker/harness check

      - name: Run harness validate
        run: npx @dommaker/harness validate

      - name: Run harness passes-gate
        run: npx @dommaker/harness passes-gate
`;

/** 打印面里那份 job 正文（一次 log 调用 = 一条记录；片段自带的首尾换行按基线口径归一） */
function printedJob(io: CapturingIO): string {
  const record = io.outRecords().find(chunk => chunk.includes('harness-check:'));
  if (!record) throw new Error('--print-snippets 没有打印 harness-check 的 job 正文');
  return record.replace(/^\n+/, '').replace(/\n$/, '');
}

/** job 正文（含两空格缩进）的 run 命令清单：按 YAML 解析枚举 steps，不靠子串碰运气 */
function runCommands(jobBody: string): string[] {
  const doc = yaml.load(`jobs:\n${jobBody}`) as {
    jobs: Record<string, { steps?: Array<{ run?: string }> }>;
  };
  return (doc.jobs['harness-check'].steps ?? [])
    .map(step => step.run)
    .filter((run): run is string => run !== undefined);
}

const GH_GUIDANCE_LINE = '添加到 .github/workflows/*.yml 的 jobs 下（以下正文取自 harness-check.yml 的 job 段）';

describe('init --print-snippets 的 GitHub Actions 片段视图（harness#153）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  async function snippetsOfCiView(): Promise<CapturingIO> {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();
    await init({ ...CI_OPTIONS, printSnippets: true, projectPath: root }, io);
    return io;
  }

  it('同源闸：打印的 job 正文逐字等于落盘正本的 jobs: 段之后（抄回去的就是 init 写出的那一段）', async () => {
    const printed = await snippetsOfCiView();
    const job = printedJob(printed);

    expect(job).toBe(HARNESS_CHECK_BYTES.slice(HARNESS_CHECK_BYTES.indexOf('  harness-check:')));

    const root = await makeProject();
    roots.push(root);
    await init({ ...CI_OPTIONS, projectPath: root }, captureIO());
    const written = await fs.readFile(path.join(root, '.github/workflows/harness-check.yml'), 'utf-8');
    expect(written.includes(job)).toBe(true);
    expect(runCommands(written.slice(written.indexOf('  harness-check:')))).toEqual(runCommands(job));
  });

  it('steps 集合闸：打印的 job 覆盖 check / validate / passes-gate 三道门禁，一道不缺', async () => {
    const printed = await snippetsOfCiView();

    expect(runCommands(printedJob(printed))).toEqual(
      expect.arrayContaining([
        'npx @dommaker/harness check',
        'npx @dommaker/harness validate',
        'npx @dommaker/harness passes-gate',
      ]),
    );
  });

  it('引导语逐字冻结：说清打印的是完整 workflow 的 job 段', async () => {
    const lines = (await snippetsOfCiView()).outLines();

    expect(lines[lines.indexOf('GitHub Actions:') + 1]).toBe(GH_GUIDANCE_LINE);
    expect(lines).not.toContain('添加到 .github/workflows/*.yml 的 jobs 中');
  });
});

// ── --print-snippets 的 GitLab CI 片段视图（harness#157）：打印的任务正文 == 落盘正本的一段 ──

/** 打印面里 GitLab 那份任务正文（一次 log 调用 = 一条记录；归一化口径同 printedJob） */
function printedGitLabJobs(io: CapturingIO): string {
  const record = io.outRecords().find(chunk => chunk.includes('harness-check:'));
  if (!record) throw new Error('--print-snippets 没有打印 harness-check 的任务正文');
  return record.replace(/^\n+/, '').replace(/\n$/, '');
}

/** .gitlab-ci.yml 文本里 harness 拥有的任务名（顶层键中 harness-* 的那些），排序后比对 */
function harnessJobNames(gitlabCiText: string): string[] {
  const doc = yaml.load(gitlabCiText) as Record<string, unknown>;
  return Object.keys(doc).filter(key => key.startsWith('harness-')).sort();
}

/** GitLab 任务正文里某任务的 script 命令清单：按 YAML 解析枚举，不靠子串碰运气 */
function gitLabScriptCommands(jobsBody: string, job: string): string[] {
  const doc = yaml.load(jobsBody) as Record<string, { script?: string[] }>;
  return doc[job]?.script ?? [];
}

describe('init --print-snippets 的 GitLab CI 片段视图（harness#157）', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  });

  async function gitlabSnippets(options: Partial<InitOptions> = {}) {
    const root = await makeProject();
    roots.push(root);
    const io = captureIO();
    const result = await init(
      { ...CI_OPTIONS, ci: 'gitlab', printSnippets: true, ...options, projectPath: root },
      io,
    );
    return { io, result };
  }

  it('同源闸（-g standard）：打印的任务正文逐字等于落盘正本的任务段，任务集合与真落盘文件一致', async () => {
    const { io } = await gitlabSnippets({ governance: 'standard' });
    const printed = printedGitLabJobs(io);

    // 逐字等于字节级冻结基线的任务段（改模板必须同步改 GITLAB_GOVERNED——同步动作正是闸）
    expect(printed).toBe(
      GITLAB_GOVERNED.slice(GITLAB_GOVERNED.indexOf('harness-check:')),
    );

    // 与真落盘对撞：任务集合按 YAML 解析比对（非子串）——给落盘正本删一个任务，
    // 集合即不等，本闸必红（harness#157 验收 2 的反证）
    const root = await makeProject();
    roots.push(root);
    await init({ ...INIT_OPTIONS, ci: 'gitlab', projectPath: root }, captureIO());
    const written = await fs.readFile(path.join(root, '.gitlab-ci.yml'), 'utf-8');
    expect(harnessJobNames(written)).toEqual(harnessJobNames(printed));
    expect(written).toContain(printed);
  });

  it('script 集合闸：打印的 harness-check 覆盖 check / validate / passes-gate 三道门禁，一道不缺', async () => {
    const { io } = await gitlabSnippets({ governance: 'standard' });

    expect(gitLabScriptCommands(printedGitLabJobs(io), 'harness-check')).toEqual(
      expect.arrayContaining([
        'npx @dommaker/harness check',
        'npx @dommaker/harness validate',
        'npx @dommaker/harness passes-gate',
      ]),
    );
  });

  it('不传 -g：只打 harness-check 一个任务，与无治理档的落盘正本一致', async () => {
    const { io } = await gitlabSnippets();
    const printed = printedGitLabJobs(io);

    expect(printed).toBe(
      GITLAB_PLAIN.slice(GITLAB_PLAIN.indexOf('harness-check:')),
    );
    expect(harnessJobNames(printed)).toEqual(['harness-check']);
  });

  it('-g 非法值：usage-error（harness#156 裁决 F2 同判），不打印任何 CI 片段', async () => {
    // CLI 边界：commander 把用户敲的字符串原样递进来，合法域由命令入口校验
    const dirty = { governance: 'bogus' as unknown as InitOptions['governance'] };

    const { io, result } = await gitlabSnippets(dirty);

    expect(result).toEqual({
      kind: 'usage-error',
      reason: expect.stringContaining('minimal | standard | strict'),
    });
    expect(io.outText()).not.toContain('GitLab CI:');
    expect(io.outText()).not.toContain('harness-check:');
  });
});

