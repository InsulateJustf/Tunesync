<p align="center">
  <img src="./docs/tunesync-lockup.svg" alt="Tunesync" height="64" />
</p>

<p align="center">
  <strong>本地自托管（Local-first）的跨平台音乐与视频音乐歌单智能同步中心</strong><br/>
  QQ 音乐 · 网易云音乐 · Spotify · Apple Music · YouTube Music · Bilibili · YouTube · Tidal · Deezer · Qobuz · Navidrome · Jellyfin · Plex
</p>

<p align="center">
  <a href="https://github.com/listill/Tunesync/actions/workflows/ci.yml"><img src="https://github.com/listill/Tunesync/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/listill/Tunesync/actions/workflows/docker.yml"><img src="https://github.com/listill/Tunesync/actions/workflows/docker.yml/badge.svg" alt="Docker GHCR" /></a>
  <a href="https://github.com/listill/Tunesync/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-2563EB?style=flat-square" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-10B981?style=flat-square" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/platforms-13%20%E4%B8%AA%E5%B9%B3%E5%8F%B0-0EA5E9?style=flat-square" alt="支持 13 个平台" />
  <img src="https://img.shields.io/badge/%E8%A7%86%E9%A2%91%E9%9F%B3%E4%B9%90-Bilibili%20%26%20YouTube-FB7299?style=flat-square" alt="视频音乐：Bilibili 与 YouTube" />
  <img src="https://img.shields.io/badge/MCP-61%20%E9%A1%B9%E5%B7%A5%E5%85%B7-0284C7?style=flat-square" alt="MCP Server" />
  <img src="https://img.shields.io/badge/encryption-AES--256--GCM-0F172A?style=flat-square" alt="AES-256-GCM" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

---

## 简介

Tunesync 部署在你自己的电脑、NAS 或 Docker 服务器上，持续自动化同步 **国内外主流音乐平台、Hi-Res 无损平台、B 站 / YouTube 视频网站与本地曲库** 的歌单，凭证 100% 本地加密存储，免费开源无曲目限制。

| 对比维度 | Tunesync（本地自托管） | 常见云端搬家工具 |
| --- | --- | --- |
| **隐私安全** | 本地 SQLite + AES-256-GCM 静态加密 | 账号与歌单托管在第三方云端 |
| **平台覆盖** | 8 大流媒体 + **B 站 / YouTube** + 3 大 NAS + 本地文件夹 | 缺乏视频网站同步，国内与 NAS 支持弱 |
| **同步能力** | 单向只增、镜像防清空、真双向、`1 → N`、`N → 1` | 多为单次或基础单向同步 |
| **匹配准确度** | Studio / Live / MV 版本鉴别、官号优先、跨语种对齐 + AI | 仅标题粗匹配，易混入翻唱与低清搬运 |
| **费用限制** | 开源免费（`AGPL-3.0`），无曲数限制 | 按月订阅且限制单次条数 |

---

## 核心亮点：把 B 站 & YouTube 接入音乐同步

免多平台会员墙、版权全、Live 与原版 MV 丰富。Tunesync 支持将音乐 App 歌单与 **B 站收藏夹 / 稍后再看**、**YouTube 播放列表 / 稍后观看 / 赞过的视频** 持续双向同步。

| 怎么保证搜到好听的官版，而不是杂音与非音乐？ | 能力说明 |
| --- | --- |
| **官号原版最高优先 + 播放量加权** | 歌手本人官号 / 唱片公司蓝 V（Vevo / Topic / 索尼 / 华纳 / 环球 / 杰威尔等）原版 MV 与官方音源始终最高优先，结合千万/百万级播放量权重决胜；支持多偏好 UP 主拖拽排序与黑名单屏蔽 |
| **多形态共存排序 + 画质时长门控** | `官方 MV`、`录音室原版`、`Live 现场` 支持多选共存并自由拖拽排优先级（默认 `官方 MV > 录音室`）；内置 720p+/1080p+ 清晰度门控、时长保护与单 P 优先，自动拒收糊画质、翻唱与串烧解说 |
| **多维度 AI 音乐提纯（排除非音乐）** | 综合 YouTube 底部音乐版权卡片、视频分类/分区、Topic/Tag、规则与 AI，批量标记播客、Vlog、乐评 Reaction、教程等非音乐视频；同步可一键自动排除，也可将纯音乐直出独立歌单 |
| **视频音乐库工作台** | 官方 `<iframe>` 站内试播与 A/B 替换对比、失效视频标红安全替换、UP 主/频道新作追更，以及 B 站合集 (`/lists`) / 多 P / YouTube 演唱会章节一键拆解 |

---

## 核心亮点：每日发现、新歌雷达与 AI 灵感歌单

不止步于同步现有歌单，直接基于你的跨平台曲库打造专属音乐发现引擎（无需付费第三方图谱 API）：

| 功能模块 | 能力说明 |
| --- | --- |
| **每日发现与时光机** | 结合曲库收藏深度（对数防霸榜）、近 30 天新收加权、3 天歌手冷却、收藏正反馈及可选 Spotify/ListenBrainz 近期听歌动态生成每日补漏与破圈推荐；支持阶段偏好风向、热门/均衡/小众深度、每日主题轮换、指定参考歌单范围，自动推送至 QQ 音乐 / Spotify 等多平台并永久留档反查 |
| **关注歌手新歌雷达** | 自动追踪曲库中深度收藏与置顶歌手的个人最新录音室单曲与专辑（严格过滤影视原声/合辑、Live、重制/老歌重发版及单曲偶发歌手）；后台持久扫描并展示实时进度，支持定时推送雷达歌单、新歌通知、移除单曲与一键屏蔽歌手 |
| **AI 灵感歌单** | 分步骤点选语种、年代、曲风（含动漫、游戏原声、Vocaloid、纯音乐等）、场景情绪与版本偏好，由云端大模型结合曲库 DNA 在后台持久策划；按偏好平台实库核验并附直达链接，支持「再来一批」与一键批量写入多个音乐 App |

---

## 界面预览

> 以下截图均采自脱敏演示环境，全站支持 **浅色 / 深色主题** 与 **中英双语** 切换。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/dashboard-light.png" alt="Tunesync 总览仪表盘（浅色）" />
      <br/><sub><b>总览仪表盘</b>：账号健康度监控、快捷同步与实时 SSE 日志</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/library-grid-dark.png" alt="我的曲库网格视图（深色）" />
      <br/><sub><b>我的曲库</b>：跨平台去重、多视图整理、30 秒试听与双语歌词</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/rules-light.png" alt="同步规则管理（浅色）" />
      <br/><sub><b>同步规则</b>：单向 / 镜像 / 真双向 / 多源聚合、Diff 与 Dry Run</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/insights-light.png" alt="曲库洞察统计（浅色）" />
      <br/><sub><b>曲库洞察</b>：ECharts 覆盖率、版权缺口与 ListenBrainz / Last.fm 听歌画像</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/dead-tracks-dark.png" alt="下架与变灰巡检（深色）" />
      <br/><sub><b>下架巡检</b>：自动发现变灰 / 无版权曲目并一键跨平台救援</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/transfer-light.png" alt="歌单导入与导出（浅色）" />
      <br/><sub><b>导入与导出</b>：M3U8 / CSV / Apple Music XML / 分享链接 / Discogs</sub>
    </td>
  </tr>
</table>

---

## 支持的平台

| 类别 | 平台 | 接入方式 | 读 / 写 / 建单 | 关键说明 |
| --- | --- | --- | :---: | --- |
| **国内流媒体** | **QQ 音乐** | 公开免登 / Cookie | ✅ / ✅ / ✅ | 支持「我喜欢」与万首级分页拉取 |
| **国内流媒体** | **网易云音乐** | 公开免登 / Cookie | ✅ / ✅ / ✅ | 纯 `node:crypto` 签名，支持日推与雷达归档 |
| **海外流媒体** | **Spotify** | OAuth 2.0 PKCE | ✅ / ✅ / ✅ | 适配 2026 Web API，`snapshot_id` 缓存防限流 |
| **海外流媒体** | **Apple Music** | 浏览器 Web Token | ✅ / ✅ / ✅ | 无需 $99 开发者账号，批量 ISRC 检索 |
| **海外流媒体** | **YouTube Music** | 官方 OAuth 2.0 / Cookie / 公开 | ✅ / ✅ / ✅ | OAuth 自动续期免过期，支持 `LM` 与首页合辑 |
| **Hi-Res 平台** | **Tidal / Deezer / Qobuz** | OAuth / Token / 公开 | ✅ / ✅ / ✅ | 原生 ISRC 精准匹配无损曲库 |
| **视频音乐** | **Bilibili** | Cookie / cURL | ✅ / ✅ / ✅ | 收藏夹与稍后再看、官号预设、画质门控与防风控 |
| **视频音乐** | **YouTube 主站** | 官方 OAuth 2.0 / Cookie / 公开 | ✅ / ✅ / ✅ | 读写 `WL` / `LL` / 自建列表，官号 MV 优先 |
| **本地媒体库** | **Navidrome / Jellyfin / Plex** | API Token / 账密 | ✅ / ✅ / ✅ | 本地零限流双向同步，支持缺曲 Webhook 联动 |
| **本地目录** | **直连音乐文件夹** | 挂载本地目录 | 扫描 / 导出 | 零依赖读取 FLAC/ALAC/MP3/M4A 等标签，输出 `.m3u8` 与待购清单 |

---

## 功能总览

| 模块 | 涵盖特性 |
| --- | --- |
| **同步拓扑与自动化** | `APPEND_ONLY` 只增 · `MIRROR` 镜像（默认 30% 防清空熔断）· 三方快照 `BIDIRECTIONAL` 真双向 · `1 → N` 扇出 · `N → 1` 多源聚合 · 同步规则与平台账号拖拽排序 · Dry Run 试运行预览 · 实时 SSE 日志终端 |
| **每日发现与新歌雷达** | 曲库驱动的每日发现（阶段偏好风向、小众深度、每日主题轮换、参考歌单范围与时光机留档）· 关注歌手新歌雷达（严格个人新专与真新歌门控、后台扫描与推送）· 云端大模型 AI 灵感歌单与多平台一键写入 |
| **动态歌单与时效归档** | 智能动态歌单（按标签/版本/语种/年代/时长/星标派生）· 时效官方歌单自动永久归档（网易云日推/雷达、Spotify Discover Weekly/Release Radar、Apple Music 推荐、YT Music 合辑、Deezer Flow、QQ 雷达） |
| **本地媒体库与目录直连** | 直连 **Navidrome / Jellyfin / Plex**（零限流双向同步）· 零依赖直扫本地音乐文件夹（FLAC/ALAC/MP3/M4A/OGG/Opus/WAV）· 跨目录与目录内精确、模糊去重扫描，区分录音版本，支持音质或目录优先级选保留曲目，空间估算排除硬链接 · MusicBee 风格只读标签整理：五套路径预设、原地或归集移动、冲突预览、伴随文件、整批撤销与目标目录自动索引 · 歌单比对输出本地真实路径 `.m3u8` 与正版待购清单（Bandcamp / Qobuz / Discogs） |
| **智能匹配与可插拔 AI** | 多版本优先级排序（录音室 / Live / 重制版）· ISRC 与 MusicBrainz 增强 · 简繁 (`opencc-js`) 与艺名对齐 · 翻唱山寨与合唱守卫 · 可插拔 AI（本地 Ollama / 云端 OpenAI 兼容共存并独立分配范围）· AI 批量复审（全量明细筛选与分页） |
| **曲库管理与质量审计** | 曲目/歌手/专辑三视图 · 自定义标签与 AI 批量打标 · 悬浮批量整理（加标签/星标/归档/入单）· 多源 LRC 双语歌词（LRCLIB / 网易云 / QQ）与歌词全文搜索 · 30s 试听 · 重复/翻唱/映射偏差审计与「确认无偏差」自学习 |
| **歌单健康与质量巡检** | 统一后台与定时巡检：下架/变灰曲目救援 · 歌单内去重与多维排序（日期/歌手/歌名/时长）· 版本升级巡检（合辑 → 原版专辑、Live → 录音室原版、重制/高解析版，先增后删安全替换）· ECharts 覆盖率与 ListenBrainz/Last.fm 画像 |
| **导入导出与生态** | `.m3u8` / `.csv` / 纯文本 / **Apple Music `Library.xml`** 双向互导 · 主流 App 分享链接免登解析（含汽水音乐与 B 站/YT 章节）· **Discogs** 黑胶/CD 收藏导入 |
| **通知推送与缺曲联动** | 飞书 / 钉钉 / Discord / Slack Webhook · Telegram Bot · Bark (iOS) · **自建曲库缺曲 Webhook 通知**（自动推送未命中曲目便于补库） |
| **安全、家庭空间与运维** | 本地 AES-256-GCM 凭证加密 · 可选**轻量级多用户 / 家庭空间隔离**（成员独立隔离账号、规则、曲库与每日发现）· 访问密码锁屏与防爆破限流 · 本地滚动 + **WebDAV 加密定时备份** · NAS Docker `PUID`/`PGID`/`UMASK` 支持 · 中英双语与浅/深色主题 · 大曲库异步任务防 504 |

---

## MCP 服务端（AI 自动化托管）

原生内置 **Model Context Protocol (MCP)**，开放 **61 项工具、3 项资源与 3 项预设工作流**，支持 **Antigravity、Claude Desktop、Cursor、Windsurf** 用自然语言托管全部核心能力。

| 功能域 | 工具数 | 代表工具 |
| --- | :---: | --- |
| **账号与歌单** | 8 | `list_accounts`、`add_account`、`update_account_credentials`、`check_account_health`、`list_playlists`、`create_playlist` |
| **同步、动态歌单与时效归档** | 16 | `create_sync_rule`、`run_sync`、`diff_and_deduplicate_rule`、`create_smart_playlist`、`discover_ephemeral_playlists` |
| **审核、审计与下架救援** | 11 | `batch_approve_reviews`、`scan_dead_tracks`、`replace_or_ignore_dead_track`、`scan_library_audit`、`clean_library_audit_items` |
| **视频音乐与 AI 音乐提纯** | 10 | `list_video_library_items`、`replace_video_library_item`、`create_creator_subscription`、`parse_video_chapters`、`scan_playlist_music_content`、`extract_pure_music_playlist` |
| **曲库、听歌画像、本地目录与备份** | 16 | `query_library`、`auto_tag_library_tracks`、`get_scrobble_insights`、`scan_local_music_folder`、`match_playlist_to_local_folder`、`export_playlist`、`trigger_auto_backup` |

<details>
<summary><b>展开查看 MCP 客户端接入配置（Streamable HTTP &amp; stdio CLI）</b></summary>

在「**系统设置 → MCP 接入**」开启并复制 Bearer Token（支持一键切换**只读安全模式**，永不回传明文凭证）：

**方式一：内置 Streamable HTTP（推荐）**
```json
{
  "mcpServers": {
    "tunesync": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer ts_mcp_your_token_here"
      }
    }
  }
}
```

**方式二：独立 `stdio` CLI 桥接器（`packages/mcp`，适合 Claude Desktop）**
```json
{
  "mcpServers": {
    "tunesync": {
      "command": "node",
      "args": ["/path/to/Tunesync/packages/mcp/dist/cli.js"],
      "env": {
        "TUNESYNC_URL": "http://127.0.0.1:3000",
        "TUNESYNC_MCP_TOKEN": "ts_mcp_your_token_here"
      }
    }
  }
}
```

</details>

---

## 快速启动

### 方式一：Docker 镜像（推荐，支持 `amd64` / `arm64`）

```bash
docker run -d \
  --name tunesync \
  --restart unless-stopped \
  -p 3000:3000 \
  -v "$(pwd)/data:/app/data" \
  ghcr.io/listill/tunesync:latest
```

或使用 Docker Compose：

```bash
git clone https://github.com/listill/Tunesync.git && cd Tunesync
docker compose pull && docker compose up -d
```

启动后访问 `http://127.0.0.1:3000`。

> **提示**：Docker 内连接宿主机 Ollama 请将 Base URL 设为 `http://host.docker.internal:11434/v1`；需要代理可在 [docker-compose.yml](./docker-compose.yml) 中配置 `HTTP_PROXY` / `HTTPS_PROXY`。

### 方式二：本地源码运行（Node.js 22+ & pnpm 9+）

```bash
pnpm install
pnpm dev      # 开发模式（API :3000 + Web :5173）
pnpm build && pnpm start  # 生产构建并单端口运行 (:3000)
pnpm test     # 运行全量测试（19 个测试套件 / 169 项用例）
```

<details>
<summary><b>展开查看环境变量与公网 VPS 部署说明</b></summary>

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | 监听地址与端口（Docker / 公网设为 `0.0.0.0`） |
| `PUID` / `PGID` / `UMASK` | *(root)* / `022` | Docker 自定义运行 UID/GID 与权限掩码，适配群晖（如 `1026`/`100`/`022`）与 Unraid（如 `99`/`100`/`000` 或 `002`）；同时兼容 `--user` |
| `DATA_DIR` | `./data` | SQLite 数据库、加密主密钥与滚动备份目录 |
| `TUNESYNC_MASTER_KEY` | *(首次自动生成)* | 可选 32 字节 Hex 或口令，用于本地 AES-256-GCM 加密 |
| `TUNESYNC_PASSWORD` | *(默认关闭)* | 可选全局访问密码（配置后强制锁屏验证） |
| `SPOTIFY_REDIRECT_URI` / `TIDAL_REDIRECT_URI` | `http://127.0.0.1:3000/...` | OAuth 2.0 回调地址（公网部署替换为 HTTPS 域名） |
| `TUNESYNC_MCP_TOKEN` / `TUNESYNC_MCP_READ_ONLY` | *(界面管理)* / `false` | 可选通过环境变量接管 MCP 令牌或锁定只读模式 |
| `HTTP_PROXY` / `HTTPS_PROXY` | *(未设置)* | 可选出站网络代理 |

公网部署建议前置 HTTPS 反向代理（Caddy / Nginx / Cloudflare Tunnel）并透传 `X-Forwarded-Proto: https` 与 `X-Forwarded-For`。

</details>

---

## 技术栈与目录结构

- **后端**：TypeScript、Node.js 22+、Fastify、Drizzle ORM、`better-sqlite3`、Zod、`croner`、`opencc-js`
- **前端**：React 19、Vite 6、Tailwind CSS v4、ECharts 6、Lucide Icons
- **工作区**：`packages/shared`（共享类型与校验）、`packages/mcp`（stdio 桥接）、`apps/server`（13 平台适配器 + 同步/AI 引擎 + MCP）、`apps/web`（双语 Web UI）

---

## 参与贡献

欢迎提交 Issue 或 PR，请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md)。

---

## 合规与免责声明

- **非官方独立项目**：Tunesync 为独立开源自托管工具，与文中提及的各音乐、视频、媒体库及元数据平台均无隶属或官方合作关系，相关商标归各自权利人所有。
- **仅同步元数据，不分发版权内容**：本项目仅处理歌单与条目元数据，试听仅使用第三方公开 30 秒片段或官方内嵌播放器，不提供任何版权音视频下载、转码、托管或 DRM 绕过功能。
- **本地合规责任**：所有调用与凭证存储均在用户本地设备完成，请遵守各平台服务条款及当地法律法规。

---

## 开源协议

基于 [**GNU Affero General Public License v3.0 (AGPL-3.0)**](./LICENSE) 开源。

<p align="center">
  <sub>© 2026 Tunesync Contributors · <a href="./LICENSE">AGPL-3.0</a></sub>
</p>
