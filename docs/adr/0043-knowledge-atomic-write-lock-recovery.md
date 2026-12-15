# ADR-0043: 知识存储写路径加固——原子替换、跨进程写锁、崩溃恢复、索引 generation

- 日期：2026-12-12
- 状态：已接受
- 影响版本：行为兼容（index.json 磁盘格式升级 v2，读取侧兼容旧格式）；无包根导出变化
- 关联：`docs/2026-12-12-rewrite-architecture-and-studio-impact.md`（Phase 4 知识存储独立上线的实施件，§5.7「atomic rename 单独提供不了跨文件事务」、§8.10、§8.13 写锁+rebuild 行）；ADR-0040（fail-fast 口径：损坏 ≠ 缺失）；ADR-0034（知识家具归 harness）；harness#107/#134（一次索引写与批量出口契约）

## 背景

架构评估定稿（2026-12-12）把「知识原子写」从原重写方案的孤例主张里拆出来，复核结论是：**单文件 atomic rename 解决不了跨文件一致性**——`FileKnowledgeStore` 一次变异要动两类文件（条目 Markdown + `index.json`），「条目已写、索引未写」或反向的半更新状态在 rename 之下依然存在。Phase 4 的完整措施是四件套：跨进程写锁、崩溃恢复、`index.json` generation + 可重建、原子替换。

同时有两条既有契约不能破坏：

1. **下游 memo 缓存的失效契约**：消费方以 `index.json` 的 stat 指纹（mtime+size）当 generation 做实例级缓存失效，前提是「每次条目写都重写 index.json」。索引若改延迟重建或独立 generation 文件，该失效口径立即失真。
2. **#107/#134 的一次写出口**：saveAll/applyAll/ingestBatch 批内只重写一次 index.json，写入闸整批预校验——加固不得把 O(1) 索引写打回 O(K)。

## 决策

### 1. 原子替换（`src/knowledge/atomic-write.ts`，包内）

条目 Markdown、`index.json`、journal、锁文件全部经同目录 `temp + fsync + rename` 落盘，rename 后尽力 fsync 目录（目录 fd 不可 fsync 的平台吞掉，原子性由文件系统保证）。临时文件 `<target>.<pid>-<rand>.tmp` 永不覆盖正本，崩溃现场只会残留 tmp。rename 失败清掉 tmp 再抛。

### 2. 跨进程写锁（`src/knowledge/write-lock.ts`，包内）

全部变异（save/saveAll/applyAll/delete/update/rebuildIndex）经 `acquireWriteLock` 互斥：baseDir 下 `openSync 'wx'` 独占创建，锁内容记录 owner（pid + 随机 token + 创建时间）。

- **超时**：等待超 `timeoutMs`（默认 15s）抛错，错误带当前持有者 owner 信息；
- **stale 检测（pid 存活优先，不看 mtime）**：读出锁里记录的 owner pid——确认已死
  （signal 0 → ESRCH）立即 rename 抢占回收；仍存活则永不抢占（长 saveAll 持锁数分钟、
  mtime 不变但进程活着，凭 mtime 抢锁会造成双写）；无法确认（EPERM / 锁内容不可读 /
  形状非法）按保守口径同样不抢，等超时后由错误信息指引人工处置——误等只是慢，
  误抢是数据损坏，保守方向取前者。
- **安全回收**：release 前核对锁内容仍含本 owner token 才删除——自己超时后锁被别人接管的场景，迟到的 release 不会误删别人的锁。
- **边界**：只承诺同机本地文件系统。NFS 等网络文件系统的独占创建/锁语义不可靠（SQLite 原子提交文档同口径），不在承诺范围。

### 3. 崩溃恢复：journal 两阶段（`store.ts` 包内私有）

一次变异 = 两阶段：journal（意图）→ 条目文件/删除 → index → 删 journal。journal（`.knowledge-journal.json`）原子写，含下一代 generation、writes（id/type 清单）、deletes。下一次持锁者发现 journal 残留即 replay：

- writes：条目文件在场且可解析 → upsert 索引；文件缺失/不可解析 → 从索引剔除（写入没完成）；
- deletes：从索引剔除；
- 补完写 index（generation 取 journal 记录值）并删 journal。

replay 幂等（重写同内容、重删同 id），清 journal 失败无害。**journal 本身损坏（非法 JSON/形状非法/含非法路径分量）= fail-fast 抛出**，带修复指引，不静默跳过。

### 4. index.json v2 持久格式 + generation + 漂移检测

- 新格式 `{ schemaVersion: 2, generation, entries }`；generation 每次索引写单调 +1。
- **旧数组格式读取兼容**（generation 视作 0），任一落盘变异即迁移 v2；历史快照（裸数组）与新快照（v2 拷贝）`getSnapshot` 都收。
- 形状非法（既不是数组也不是 v2 对象）或 generation 非法 → fail-fast。
- `detectDrift()`（只读）：报「索引在册但文件缺失」与「磁盘有条目但索引未收录」两侧漂移。
- `rebuildIndex()` 走同一变异锁；盘驱动枚举不依赖索引内容，**从损坏 index 现场也能重建**（generation 探测对损坏索引降级为 0）——rebuild 是修复入口，不受读路径 fail-fast 阻断。
- 每次条目写仍整体重写 index.json：#107/#134 一次写出口不变，下游 memo 缓存的 stat 失效契约不变。

### 5. 树排除口径与可观测性

- `tree-walker` 新增 `isInternalFile`：写锁/stale 锁残留/journal/`.tmp` 一律不是条目人口；store 顶层扫描与 index-generator 递归扫描自动继承（`isEntryFile` 内收）。**walker 排除与锁内清理是两个口径**（review 回修）：walker 侧任意 `.tmp` 保守排除在条目人口外；锁内清理（`cleanStaleTempFiles`）只删本模块精确形状 `<target>.<pid>-<rand>.tmp`（`atomic-write` 的 `isAtomicTmpFile` 正本），目录里别人的 `*.tmp`（编辑器缓冲等）不得替人删除。
- 写路径可观测不进包根公共面：`FileKnowledgeStore` 构造可选 `onWriteEvent` 钩子（锁等待/stale 恢复/journal 恢复/清理/rebuild），实例 `getWriteStats()` 计数（mutations/lockWaits/lockWaitMs/staleLocksRecovered/journalRecoveries/tempFilesCleaned/rebuilds）。`src/knowledge/index.ts` barrel 与包根导出零新增。

### 6. fail-fast 口径不变（ADR-0040）

index.json 损坏、journal 损坏、`.consumption-stats.json` 损坏一律抛出，不吞成「空库/无数据」。条目 frontmatter 维持 #89 口径：malformed 显式 console.error 上报后跳过（该口径面向「手工清洗现场」可继续消费，与正本 JSON 的 fail-fast 不冲突）。

## 后果

- **正面**：并发多进程写不丢条目（实测 4 进程 × 24 条交叉写，条目零丢失）；崩溃现场（半更新/tmp 残留/stale 锁）可检测、可自动恢复；漂移可查询、可重建。
- **代价**：每次变异多 2 次小文件原子写（journal + 锁）与一次目录清理扫描，均为 O(1)。观测点：锁等待 p95、stale 恢复次数、rebuild 耗时（评估文档 §8.10 指标表）。
- **不做**：不引入 SQLite/独立 generation 文件/延迟重建（违背 memo 失效契约）；不承诺 NFS/多主机；锁不做分布式租约——单机文件锁足够，换存储引擎时锁随文件后端退役（§8.13 退役条件已记）。
