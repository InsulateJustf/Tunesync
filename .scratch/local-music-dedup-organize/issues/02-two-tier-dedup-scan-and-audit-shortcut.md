# 02: 两层跨目录与目录内去重扫描及曲库审计入口

**What to build:** 用户可以在「本地音乐目录」面板的「跨目录去重」子视图中（也可从「我的曲库 → 曲库审计」一键直达），选择一个或多个本地音乐目录执行两层去重扫描，查看精确重复与模糊重复分组结果。系统先对相同大小的候选曲目按需流式计算并缓存 SHA-256 摘要识别精确重复，再在五个互斥版本桶及版本桶约束的 ISRC 下识别不同格式或码率的模糊重复；用户可在「音质优先」与「目录优先级优先」之间切换默认保留曲目，也可在界面中手动改选每组的保留曲目。对于与保留曲目共享同一底层文件标识的硬链接条目，界面明确标识其硬链接身份、默认不勾选且标示可回收空间为 0 字节，同时不将其计入总可回收空间估算。

**Blocked by:** 01: 本地音乐目录优先级、隔离目录配置与安全截断扫描

**Status:** resolved

验收标准：

- [x] 用户在「跨目录去重」子视图可勾选一个或多个已注册本地音乐目录、切换保留策略（音质优先 / 目录优先级优先）与「扫描前刷新索引」选项，发起去重扫描（支持异步任务模式）；若前置刷新触发截断扫描，结果聚合展示截断标记与告警。
- [x] 第一层精确重复按非零文件大小分桶，仅对同大小且曲目数不少于 2 的候选曲目按需流式计算并持久化 `content_sha256`（计算过程定期让出事件循环），按相同内容摘要聚组，并准确标记跨目录（`CROSS_FOLDER`）或目录内（`INTRA_FOLDER`）。
- [x] 第二层模糊重复由每个精确重复组的 1 首代表曲目与非精确重复曲目共同参与，按互斥版本桶（`MAIN`、`LIVE`、`REMIX`、`INSTRUMENTAL`、`ACOUSTIC`）隔离分组；即使同首歌的 `MAIN` 与 `LIVE` 携带相同脏 ISRC 也不会被合并；不同格式或码率的同版本录音（如 FLAC 与 MP3）按 `(normalizedIsrc, versionBucket)` 或规范化标题/艺人/时长相似度正确归为模糊重复组。
- [x] 缺少核心标签且为通用占位名或未知艺人的曲目不会被纳入模糊重复分组。
- [x] 精确与模糊重复组按所选策略（音质优先或目录优先级优先）给出默认保留曲目，用户可在界面上分标签浏览精确重复与模糊重复并手动切换任意分组的保留曲目。
- [x] 与当前组保留曲目共享同一 `inode` 的硬链接条目被标记为硬链接、默认不勾选隔离、展示 0 字节可回收提示，且绝不计入 `exactReclaimableBytes` 总可回收空间统计。
- [x] 「我的曲库 → 曲库审计」面板提供一键跳转「本地跨目录去重」的快捷按钮，点击后直接切换至本地音乐目录面板的去重子视图。
- [x] 所有新增中英文界面文案与状态提示完整对齐、零硬编码中文，通过国际化一致性测试、类型检查与全量构建。
- [x] 端到端 HTTP 集成测试覆盖多目录精确重复与 SHA-256 缓存、目录优先级选保留曲目、硬链接默认不选与 0 字节空间剔除、FLAC/MP3 模糊重复、同歌不同版本桶携带相同脏 ISRC 不合并以及无核心标签占位曲目跳过，且全部通过。

## Answer

已完成本 ticket 的全部验收项，集成分支为 `integration/local-music-dedup-scan`。主要实现提交为 `0a02ee1`（后端）、`7d525b4` / `4090d4d`（界面与导航），审查修复为 `1212930`、`86b4a37`、`cf1e1c9`。

- 完成按需流式 SHA-256 与持久化缓存、跨目录及目录内精确分组、五个互斥版本桶及版本约束 ISRC、标题/艺人/时长模糊匹配、缺核心标签占位曲目排除、两种默认保留策略与手动改选、异步任务和刷新截断告警聚合。
- 硬链接按 bigint `dev:ino` 识别；用父目录身份和文件名区分物理目录项，处理符号链接及重叠目录的重复索引，并依据真实链接数排除目录外仍有链接的空间。界面与后端估算一致，更换保留曲目后恢复正确默认选择。
- Standards 与 Spec 双轴审查及独立复查已完成，确认的问题均已修复。补充旧索引粗时间戳的摘要重算、流式哈希后精确文件快照校验、两两满足阈值的模糊分组、中文数字及双语标题、字面标题含 Live、超过 1,000 个目录、精确组代表回退和压缩多格式分组回归。
- 最后一次代码修改后，在 Node 22 下执行 `fnm exec --using=22 pnpm --config.ignoreScripts=true build` 和 `fnm exec --using=22 pnpm --config.ignoreScripts=true typecheck`，均通过。构建仍提示主包超过 Vite 默认 500 kB 告警阈值，不影响构建成功。
- 最终定向测试命令：`fnm exec --using=22 pnpm --config.ignoreScripts=true --filter @tunesync/server test src/local-folder-dedup.test.ts src/phase10-local-folder-xml.test.ts src/multi-user.test.ts src/i18n-locales.test.ts src/__tests__/sync.test.ts src/review-triage-and-knockoff.test.ts src/transfer.test.ts src/multi-source.test.ts src/daily-discovery.test.ts src/release-radar.test.ts src/playlist-polish.test.ts src/dead-tracks.test.ts src/phase4-library-insights.test.ts src/phase7-library-organization.test.ts`。14 个文件、135 个测试全部通过，其中去重 HTTP 测试 21 个，无跳过用例。
- 生产构建浏览器验收通过：中英文精确/模糊结果、音质/目录优先级、保留曲目来回切换、硬链接默认不选和 0 B、符号链接与父子目录别名、目录外硬链接零收益、单目录扫描、未选目录时禁用扫描、旧索引告警及刷新恢复、截断刷新告警、审计快捷入口反复跳转、浏览器前进/后退、导入请求延迟期间离开页面后的导航保护。390px 和 1280px 视口无横向溢出，页面脚本错误为 0。

后续 ticket 03 的 ticket 02 前置依赖已解除；本次仅实现 ticket 02，未扩展至 tickets 03–06。
