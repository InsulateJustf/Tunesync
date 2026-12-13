<p align="center">
  <img src="./docs/tunesync-lockup.svg" alt="Tunesync" height="64" />
</p>

<p align="center">
  <strong>Local-first, self-hosted cross-platform music &amp; video-music playlist sync hub</strong><br/>
  QQ Music · NetEase Cloud · Spotify · Apple Music · YouTube Music · Bilibili · YouTube · Tidal · Deezer · Qobuz · Navidrome · Jellyfin · Plex
</p>

<p align="center">
  <a href="https://github.com/listill/Tunesync/actions/workflows/ci.yml"><img src="https://github.com/listill/Tunesync/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/listill/Tunesync/actions/workflows/docker.yml"><img src="https://github.com/listill/Tunesync/actions/workflows/docker.yml/badge.svg" alt="Docker GHCR" /></a>
  <a href="https://github.com/listill/Tunesync/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-2563EB?style=flat-square" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-10B981?style=flat-square" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/platforms-13%20integrated-0EA5E9?style=flat-square" alt="13 Platforms" />
  <img src="https://img.shields.io/badge/video%20music-Bilibili%20%26%20YouTube-FB7299?style=flat-square" alt="Video Music: Bilibili & YouTube" />
  <img src="https://img.shields.io/badge/MCP-61%20tools-0284C7?style=flat-square" alt="MCP Server" />
  <img src="https://img.shields.io/badge/encryption-AES--256--GCM-0F172A?style=flat-square" alt="AES-256-GCM" />
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

---

## Overview

Tunesync runs on your own Mac, Linux box, NAS, or Docker host to keep playlists continuously synchronized across **major Chinese & global streaming services, Hi-Res platforms, Bilibili & YouTube, and local music libraries**. All credentials stay encrypted locally with zero subscriptions or track caps.

| Dimension | Tunesync (Self-Hosted) | Typical Cloud Transfer Tools |
| --- | --- | --- |
| **Privacy** | 100% local SQLite + AES-256-GCM encryption | Credentials stored on third-party SaaS servers |
| **Platforms** | 8 streaming + **Bilibili & YouTube** + 3 NAS + local folders | No video-music sync; weak Chinese & NAS support |
| **Sync Modes** | Append-Only, Mirror w/ breaker, true 3-way Bidirectional, `1 → N`, `N → 1` | Mostly one-off or basic one-way sync |
| **Matching** | Studio / Live / MV awareness, official channel priority, bilingual + AI | Basic title matching (frequent covers & low-res rips) |
| **Cost** | Free & Open Source (`AGPL-3.0`), unlimited tracks | Monthly subscription & track caps |

---

## Spotlight: Bilibili & YouTube Video-Music Ecosystem

No extra streaming paywalls, broad catalog coverage, and rich live stages & official MVs. Tunesync syncs your music apps two-way with **Bilibili Favorites / Watch Later** and **YouTube Playlists / Watch Later / Liked Videos**.

| How Video Matching Stays Clean & Accurate | Highlights |
| --- | --- |
| **Official MV/Audio Supremacy & View Weight** | Verified artist & record label channels (`Vevo`, `Topic`, Sony, Warner, Universal, JVR, THE FIRST TAKE) always rank above third-party uploads, reinforced by view-count authority; supports drag-ranked preferred creators and blacklists |
| **Coexisting Priority Order & HD Gates** | Enable and drag-rank `OFFICIAL_MV`, `STUDIO_AUDIO`, and `LIVE_PERFORMANCE` together (default `Official MV > Studio Audio`); 720p+/1080p+ quality gates, duration guards, and single-part preference reject low-res rips and covers |
| **Multi-Signal AI Music Purifier** | Combines YouTube's bottom Music Attribution card, video category/zone, Topic Graph tags, rules, and AI to flag podcasts, vlogs, reactions, and tutorials; auto-exclude during sync or extract pure music to a standalone playlist |
| **Video Music Library Workbench** | Official `<iframe>` embed playback & A/B replacement comparison, dead video alerts with safe add-before-remove swap, creator auto-follow, and Bilibili collections (`/lists`) / multi-P / YouTube chapter extraction |

---

## Spotlight: Daily Discovery, Release Radar & AI Taste Curator

Go beyond syncing existing playlists by turning your cross-platform library into a personalized music discovery engine with zero paid music-graph subscriptions:

| Feature | Highlights |
| --- | --- |
| **Daily Discovery Mix** | Ranks artist affinity from your real library (log-compressed depth, 30-day recency boost, 3-day cooldown, save-feedback weighting, optional Spotify/ListenBrainz recent listening fusion); supports stage taste focus tags, Hits / Balanced / Deep Cuts depth, optional weekly theme rotation, seed playlist scoping, scheduled daily push to QQ Music / Spotify / any writable app, and a searchable local archive |
| **Followed Artists Release Radar** | Tracks new personal studio singles & albums from your pinned and deeply collected artists (strictly rejects OSTs, compilations, Live/Remaster/reissues, and 1-song viral noise); runs persistently in the background with live progress, 1-click playlist push, release notifications, and instant track removal or artist blocking |
| **AI Taste Curator** | Step-by-step curation by language, era, genre (incl. ACG, Game OST, Vocaloid, Instrumental), mood, and version preference powered by your Cloud LLM; runs in the background, verifies real catalog availability across selected platforms, supports "Generate Another Batch", and exports to multiple music apps in one click |

---

## Interface Showcase

> Captured from an isolated demo instance with synthetic data. Supports **Light / Dark themes** and **English / 简体中文** switching.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/dashboard-light.png" alt="Tunesync Overview Dashboard (Light)" />
      <br/><sub><b>Overview Dashboard</b>: Account health, quick sync triggers &amp; live SSE terminal</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/library-grid-dark.png" alt="My Library Grid View (Dark)" />
      <br/><sub><b>My Library</b>: Cross-platform deduplication, multi-view organizing, 30s preview &amp; lyrics</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/rules-light.png" alt="Sync Rules (Light)" />
      <br/><sub><b>Sync Rules</b>: Append / Mirror / Bidirectional / Multi-Source, Live Diff &amp; Dry Run</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/insights-light.png" alt="Library Insights (Light)" />
      <br/><sub><b>Library Insights</b>: ECharts coverage, copyright gaps &amp; ListenBrainz / Last.fm scrobble charts</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/dead-tracks-dark.png" alt="Dead Track Monitor (Dark)" />
      <br/><sub><b>Dead Track Monitor</b>: Detect grayed-out/removed tracks &amp; rescue across platforms</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/transfer-light.png" alt="Playlist Import & Export (Light)" />
      <br/><sub><b>Import &amp; Export</b>: M3U8 / CSV / Apple Music XML / Share links / Discogs</sub>
    </td>
  </tr>
</table>

---

## Supported Platforms

| Category | Platform | Auth Mode | Read / Write / Create | Notes |
| --- | --- | --- | :---: | --- |
| **Chinese Streaming** | **QQ Music** | Public / Cookie | ✅ / ✅ / ✅ | Favorites (`我喜欢`) & full multi-page pagination (10,000+ tracks) |
| **Chinese Streaming** | **NetEase Cloud** | Public / Cookie | ✅ / ✅ / ✅ | Pure `node:crypto` signing; Daily Recommend & Radar archiving |
| **Global Streaming** | **Spotify** | OAuth 2.0 PKCE | ✅ / ✅ / ✅ | 2026 Web API compatible, `snapshot_id` cache & 429 cooldown |
| **Global Streaming** | **Apple Music** | Browser Web Token | ✅ / ✅ / ✅ | No `$99` Developer account needed; batch ISRC lookup |
| **Global Streaming** | **YouTube Music** | Official OAuth 2.0 / Cookie / Public | ✅ / ✅ / ✅ | Auto-refreshing OAuth write + zero-quota search; `LM` & Home mixes |
| **Hi-Res Platforms** | **Tidal / Deezer / Qobuz** | OAuth / Token / Public | ✅ / ✅ / ✅ | Native ISRC matching for lossless catalogs |
| **Video Music** | **Bilibili** | Cookie / cURL | ✅ / ✅ / ✅ | Favorites & Watch Later, label presets, HD gate & WAF resilience |
| **Video Music** | **YouTube Main Site** | Official OAuth 2.0 / Cookie / Public | ✅ / ✅ / ✅ | Sync `WL` / `LL` / custom playlists with official MV priority |
| **Local Media Servers** | **Navidrome / Jellyfin / Plex** | API Token / Login | ✅ / ✅ / ✅ | Zero rate-limit bidirectional sync + missing-track Webhook |
| **Local Directory** | **Direct Music Folder** | Mounted Folder | Scan / Export | Zero-dep FLAC/ALAC/MP3/M4A/WAV tag scanner, `.m3u8` & purchase wishlist |

---

## Feature Matrix

| Area | Capabilities |
| --- | --- |
| **Sync Topologies & Automation** | `APPEND_ONLY` · `MIRROR` (30% anti-wipe circuit breaker) · 3-way snapshot `BIDIRECTIONAL` · `1 → N` fan-out · `N → 1` aggregation · Drag-and-drop rule & account ordering · Dry Run preview · Live SSE terminal |
| **Daily Discovery & Release Radar** | Library-driven Daily Discovery Mix (taste focus, obscurity depth, weekly rotation, playlist scoping & local archive) · Followed Artists Release Radar (personal studio new-release gate, background scan & push) · Cloud LLM AI Taste Curator with multi-platform export |
| **Smart Rules & Ephemeral Archives** | Smart Dynamic Playlists (tags/version/language/decade/duration/stars) · Auto-archiving for ephemeral mixes (NetEase Daily/Radar, Spotify Discover Weekly/Release Radar, Apple Music mixes, YT Music Home, Deezer Flow, QQ Radar) |
| **Local Libraries & Folder Scan** | Direct **Navidrome / Jellyfin / Plex** sync (zero rate limits) · Zero-dep local music folder tag scanner (FLAC/ALAC/MP3/M4A/OGG/Opus/WAV) · Exact and fuzzy duplicate scans within or across folders, with version separation, quality/folder-priority keeper selection, and hardlink-aware space estimates · MusicBee-style read-only tag organization: five path presets, in-place or consolidated moves, conflict preview, sidecars, reversible batch history, and automatic target-folder indexing · Local-path `.m3u8` export & purchase wishlist (Bandcamp / Qobuz / Discogs) |
| **Matching & Pluggable AI** | Coexisting priority version order (Studio / Live / Remaster) · ISRC & MusicBrainz backfill · CJK/English alias alignment (`opencc-js`) · Knockoff & duet guards · Pluggable AI (Disabled / Ollama / OpenAI-compatible with scoped engines) · AI Batch Review Triage with full preview & pagination |
| **Library & Quality Audit** | Tracks / Artists / Albums views · Custom tags & AI auto-tagging · Floating bulk organizer · Multi-source LRC lyrics (LRCLIB / NetEase / QQ) & full-text lyrics search · 30s previews · Duplicate/cover/mismatch audit with **Confirm Match** alias learning |
| **Playlist Health, Polish & Upgrades** | Unified scheduled & background audits: dead/grayed-out track rescue · In-playlist deduplication & sorting (date/artist/title/duration) · Version Upgrade Audit (Compilation → Studio Album, Live → Studio, Remaster/Hi-Res) with safe add-before-remove swap · ECharts coverage & ListenBrainz/Last.fm charts |
| **Transfer & Interop** | `.m3u8` / `.csv` / TXT / **Apple Music `Library.xml`** bidirectional transfer · Public share link parser (incl. Qishui & Bilibili/YT chapters) · **Discogs** vinyl/CD collection import |
| **Alerts & Missing-Track Webhook** | Feishu / DingTalk / Discord / Slack Webhooks · Telegram Bot · Bark (iOS) · **Missing-Track Webhook** (notifies self-hosted library workflows when tracks fail to match) |
| **Security, Household & Ops** | Local AES-256-GCM encryption · Optional **Lightweight Multi-User / Household Spaces** (isolated accounts, rules, library & discovery per member) · Password lock screen & rate limiting · Rolling local + **WebDAV encrypted backups** · NAS Docker `PUID`/`PGID`/`UMASK` · Bilingual UI & Light/Dark themes · 504-proof async jobs |

---

## MCP Server (AI Agent Automation)

Built-in **Model Context Protocol (MCP)** exposing **61 tools, 3 resources, and 3 workflow prompts** for **Antigravity, Claude Desktop, Cursor, and Windsurf**.

| Domain | Count | Representative Tools |
| --- | :---: | --- |
| **Accounts & Playlists** | 8 | `list_accounts`, `add_account`, `update_account_credentials`, `check_account_health`, `list_playlists`, `create_playlist` |
| **Sync, Smart Rules & Archives** | 16 | `create_sync_rule`, `run_sync`, `diff_and_deduplicate_rule`, `create_smart_playlist`, `discover_ephemeral_playlists` |
| **Reviews, Audit & Rescue** | 11 | `batch_approve_reviews`, `scan_dead_tracks`, `replace_or_ignore_dead_track`, `scan_library_audit`, `clean_library_audit_items` |
| **Video Music & AI Purifier** | 10 | `list_video_library_items`, `replace_video_library_item`, `create_creator_subscription`, `parse_video_chapters`, `scan_playlist_music_content`, `extract_pure_music_playlist` |
| **Library, Scrobble, Local & Ops** | 16 | `query_library`, `auto_tag_library_tracks`, `get_scrobble_insights`, `scan_local_music_folder`, `match_playlist_to_local_folder`, `export_playlist`, `trigger_auto_backup` |

<details>
<summary><b>MCP Client Configuration (Streamable HTTP &amp; stdio CLI)</b></summary>

Enable MCP in **Settings → MCP Server** and copy your Bearer token (supports one-click **Read-Only Safety Mode** and never leaks raw credentials):

**Option 1: Built-in Streamable HTTP (Recommended)**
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

**Option 2: Standalone `stdio` CLI Bridge (`packages/mcp`, e.g. Claude Desktop)**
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

## Quick Start

### Option 1: Docker / GHCR Image (Recommended, `amd64` & `arm64`)

```bash
docker run -d \
  --name tunesync \
  --restart unless-stopped \
  -p 3000:3000 \
  -v "$(pwd)/data:/app/data" \
  ghcr.io/listill/tunesync:latest
```

Or with Docker Compose:

```bash
git clone https://github.com/listill/Tunesync.git && cd Tunesync
docker compose pull && docker compose up -d
```

Open `http://127.0.0.1:3000` in your browser.

> **Tips**: To reach host Ollama from Docker, set Base URL to `http://host.docker.internal:11434/v1`; uncomment `HTTP_PROXY` / `HTTPS_PROXY` in [docker-compose.yml](./docker-compose.yml) if needed.

### Option 2: Run from Source (Node.js 22+ & pnpm 9+)

```bash
pnpm install
pnpm dev                   # Development (API :3000 + Web :5173)
pnpm build && pnpm start   # Production single-port server (:3000)
pnpm test                  # Full suite (19 test suites / 169 tests)
```

<details>
<summary><b>Environment Variables &amp; VPS Deployment</b></summary>

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Bind host & port (`0.0.0.0` for Docker / remote access) |
| `PUID` / `PGID` / `UMASK` | *(root)* / `022` | Custom UID/GID & umask in Docker for NAS hosts (e.g. Unraid `99`/`100`/`000`, Synology `1026`/`100`/`022`); `--user` is also supported |
| `DATA_DIR` | `./data` | SQLite database, `.master.key`, and rolling `backups/` directory |
| `TUNESYNC_MASTER_KEY` | *(auto-generated)* | Optional 32-byte hex or passphrase for AES-256-GCM encryption |
| `TUNESYNC_PASSWORD` | *(disabled)* | Optional global access password (enforces lock screen on boot) |
| `SPOTIFY_REDIRECT_URI` / `TIDAL_REDIRECT_URI` | `http://127.0.0.1:3000/...` | OAuth 2.0 callback URLs (set to your HTTPS domain on VPS) |
| `TUNESYNC_MCP_TOKEN` / `TUNESYNC_MCP_READ_ONLY` | *(UI-managed)* / `false` | Optional env-managed MCP Bearer token & read-only lock |
| `HTTP_PROXY` / `HTTPS_PROXY` | *(unset)* | Optional outbound HTTP/HTTPS proxy |

When deploying publicly, place Tunesync behind an HTTPS reverse proxy (Caddy, Nginx, or Cloudflare Tunnel) forwarding `X-Forwarded-Proto: https` and `X-Forwarded-For`.

</details>

---

## Tech Stack & Structure

- **Backend**: TypeScript, Node.js 22+, Fastify, Drizzle ORM, `better-sqlite3`, Zod, `croner`, `opencc-js`
- **Frontend**: React 19, Vite 6, Tailwind CSS v4, ECharts 6, Lucide Icons
- **Workspace**: `packages/shared` (types & Zod schemas), `packages/mcp` (stdio bridge), `apps/server` (13 adapters, sync/AI engines, MCP), `apps/web` (bilingual React UI)

---

## Contributing

Issues and PRs are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Legal & Compliance Disclaimer

- **Unofficial Independent Project**: Tunesync is an independent open-source tool with no affiliation, sponsorship, or endorsement from any music, video, media-server, or metadata provider mentioned above. All trademarks belong to their respective owners.
- **Metadata Only, No Media Redistribution**: Tunesync only synchronizes playlist metadata and plays public 30-second previews or official embeds. It does not download, rip, transcode, host, or redistribute copyrighted audio/video, nor bypass DRM or paywalls.
- **User Responsibility**: All requests and credential storage happen locally on your own hardware; please comply with each platform's Terms of Service and applicable laws.

---

## License

Released under the [**GNU Affero General Public License v3.0 (AGPL-3.0)**](./LICENSE).

<p align="center">
  <sub>© 2026 Tunesync Contributors · <a href="./LICENSE">AGPL-3.0</a></sub>
</p>
