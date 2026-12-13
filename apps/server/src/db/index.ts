import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type TunesyncDb = BetterSQLite3Database<typeof schema>;

export interface DbContext {
  db: TunesyncDb;
  sqlite: Database.Database;
  dataDir: string;
}

const INIT_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  password_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  platform TEXT NOT NULL,
  display_name TEXT NOT NULL,
  storefront TEXT,
  auth_mode TEXT NOT NULL DEFAULT 'default',
  credentials_encrypted TEXT NOT NULL,
  health_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  health_message TEXT,
  last_checked_at INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  source_account_id TEXT NOT NULL REFERENCES platform_accounts(id) ON DELETE CASCADE,
  source_playlist_id TEXT NOT NULL,
  source_playlist_name TEXT,
  extra_sources_json TEXT,
  target_account_id TEXT NOT NULL REFERENCES platform_accounts(id) ON DELETE CASCADE,
  target_playlist_id TEXT NOT NULL,
  target_playlist_name TEXT,
  sync_mode TEXT NOT NULL DEFAULT 'APPEND_ONLY',
  version_policy TEXT NOT NULL DEFAULT 'PREFER_STUDIO',
  version_priorities_json TEXT,
  strict_version_only INTEGER NOT NULL DEFAULT 0,
  review_on_version_fallback INTEGER NOT NULL DEFAULT 0,
  poll_interval_minutes INTEGER NOT NULL DEFAULT 30,
  enabled INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  skip_instrumental INTEGER NOT NULL DEFAULT 0,
  skip_remix INTEGER NOT NULL DEFAULT 0,
  exclude_keywords TEXT,
  delete_circuit_ratio INTEGER NOT NULL DEFAULT 30,
  not_found_retry_days INTEGER NOT NULL DEFAULT 7,
  video_options_json TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS track_catalog_cache (
  cache_key TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  track_id TEXT NOT NULL,
  title TEXT NOT NULL,
  localized_titles_json TEXT,
  subtitle TEXT,
  artists_json TEXT NOT NULL,
  album TEXT,
  release_date TEXT,
  duration_ms INTEGER,
  isrc TEXT,
  preview_url TEXT,
  cover_url TEXT,
  external_url TEXT,
  version_type TEXT NOT NULL DEFAULT 'UNKNOWN',
  classifier_source TEXT NOT NULL DEFAULT 'RULE',
  version_confidence REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_track_mappings (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES sync_rules(id) ON DELETE CASCADE,
  source_track_key TEXT NOT NULL,
  target_track_key TEXT,
  direction TEXT NOT NULL DEFAULT 'FORWARD',
  status TEXT NOT NULL,
  match_score REAL NOT NULL DEFAULT 0,
  match_reason TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER,
  last_synced_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_mappings_rule_source
  ON sync_track_mappings(rule_id, source_track_key);

CREATE TABLE IF NOT EXISTS playlist_snapshots (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES sync_rules(id) ON DELETE CASCADE,
  side TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  track_ids_json TEXT NOT NULL,
  captured_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_playlist_snapshots_rule_side
  ON playlist_snapshots(rule_id, side);

CREATE TABLE IF NOT EXISTS review_queue (
  id TEXT PRIMARY KEY,
  mapping_id TEXT NOT NULL REFERENCES sync_track_mappings(id) ON DELETE CASCADE,
  candidates_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES sync_rules(id) ON DELETE CASCADE,
  dry_run INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  added_count INTEGER NOT NULL DEFAULT 0,
  removed_count INTEGER NOT NULL DEFAULT 0,
  degraded_count INTEGER NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  not_found_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_encrypted TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dead_track_findings (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES platform_accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  playlist_id TEXT NOT NULL,
  playlist_name TEXT NOT NULL,
  track_id TEXT NOT NULL,
  track_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN',
  first_detected_at INTEGER NOT NULL,
  last_detected_at INTEGER NOT NULL,
  resolved_at INTEGER,
  replacement_track_json TEXT,
  replacement_account_id TEXT,
  replacement_playlist_id TEXT,
  replacement_playlist_name TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_dead_tracks_unique
  ON dead_track_findings(account_id, playlist_id, track_id);

CREATE TABLE IF NOT EXISTS lyrics_cache (
  cache_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  instrumental INTEGER NOT NULL DEFAULT 0,
  synced_lyrics TEXT,
  plain_lyrics TEXT,
  translated_lyrics TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS library_track_annotations (
  cache_key TEXT PRIMARY KEY,
  tags_json TEXT NOT NULL DEFAULT '[]',
  starred INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS smart_playlist_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  filters_json TEXT NOT NULL,
  target_account_id TEXT NOT NULL REFERENCES platform_accounts(id) ON DELETE CASCADE,
  target_playlist_id TEXT NOT NULL,
  target_playlist_name TEXT,
  sync_mode TEXT NOT NULL DEFAULT 'APPEND_ONLY',
  version_policy TEXT NOT NULL DEFAULT 'PREFER_STUDIO',
  video_options_json TEXT,
  poll_interval_minutes INTEGER NOT NULL DEFAULT 360,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  last_matched_count INTEGER NOT NULL DEFAULT 0,
  last_added_count INTEGER NOT NULL DEFAULT 0,
  last_removed_count INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_music_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  priority_order INTEGER NOT NULL DEFAULT 0,
  track_count INTEGER NOT NULL DEFAULT 0,
  lossless_count INTEGER NOT NULL DEFAULT 0,
  total_size_bytes INTEGER NOT NULL DEFAULT 0,
  last_scanned_at INTEGER,
  last_scan_duration_ms INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_music_tracks (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES local_music_folders(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL,
  lossless INTEGER NOT NULL DEFAULT 0,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  modified_at_ms INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  artists_json TEXT NOT NULL,
  album TEXT,
  year TEXT,
  duration_ms INTEGER,
  isrc TEXT,
  sample_rate_hz INTEGER,
  bit_depth INTEGER,
  bitrate_kbps INTEGER,
  content_sha256 TEXT,
  album_artist TEXT,
  track_number INTEGER,
  disc_number INTEGER,
  has_embedded_tags INTEGER NOT NULL DEFAULT 0,
  tag_schema_version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_local_music_tracks_folder_relpath
  ON local_music_tracks(folder_id, relative_path);

CREATE TABLE IF NOT EXISTS local_file_op_batches (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  transfer_mode TEXT NOT NULL DEFAULT 'MOVE',
  status TEXT NOT NULL,
  target_root_path TEXT,
  options_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  total_items INTEGER NOT NULL DEFAULT 0,
  moved_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  restored_count INTEGER NOT NULL DEFAULT 0,
  purged_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_local_file_op_batches_created_at
  ON local_file_op_batches(created_at DESC);

CREATE TABLE IF NOT EXISTS local_file_op_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES local_file_op_batches(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES local_music_folders(id) ON DELETE SET NULL,
  folder_name TEXT NOT NULL,
  source_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  keeper_path TEXT,
  file_size_bytes INTEGER NOT NULL,
  modified_at_ms REAL NOT NULL,
  content_sha256 TEXT,
  inode_key TEXT,
  target_inode_key TEXT,
  sidecars_json TEXT NOT NULL DEFAULT '[]',
  temporary_files_json TEXT NOT NULL DEFAULT '[]',
  source_track_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_file_op_items_batch_id
  ON local_file_op_items(batch_id);

CREATE TABLE IF NOT EXISTS media_music_classifications (
  track_key TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  track_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.7,
  category TEXT NOT NULL DEFAULT 'other',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'RULE',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS video_playlist_cache (
  cache_key TEXT PRIMARY KEY,
  videos_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_discovery_configs (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  schedule_time TEXT NOT NULL DEFAULT '07:30',
  track_count INTEGER NOT NULL DEFAULT 25,
  max_per_artist INTEGER NOT NULL DEFAULT 2,
  cooldown_days INTEGER NOT NULL DEFAULT 30,
  explore_ratio INTEGER NOT NULL DEFAULT 25,
  min_artist_tracks INTEGER NOT NULL DEFAULT 2,
  use_ai_explore INTEGER NOT NULL DEFAULT 1,
  prefer_studio_only INTEGER NOT NULL DEFAULT 1,
  focus_tags_json TEXT NOT NULL DEFAULT '[]',
  focus_prompt TEXT NOT NULL DEFAULT '',
  obscurity_level TEXT NOT NULL DEFAULT 'balanced',
  weekly_rotation INTEGER NOT NULL DEFAULT 0,
  source_rule_ids_json TEXT NOT NULL DEFAULT '[]',
  targets_json TEXT NOT NULL DEFAULT '[]',
  pinned_artists_json TEXT NOT NULL DEFAULT '[]',
  blocked_artists_json TEXT NOT NULL DEFAULT '[]',
  blocked_tracks_json TEXT NOT NULL DEFAULT '[]',
  last_run_date TEXT,
  last_run_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_discovery_runs (
  id TEXT PRIMARY KEY,
  run_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUCCESS',
  track_count INTEGER NOT NULL DEFAULT 0,
  familiar_artist_count INTEGER NOT NULL DEFAULT 0,
  explore_artist_count INTEGER NOT NULL DEFAULT 0,
  ai_used INTEGER NOT NULL DEFAULT 0,
  theme_label TEXT,
  pushed_targets_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_discovery_runs_date
  ON daily_discovery_runs(run_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS daily_discovery_tracks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES daily_discovery_runs(id) ON DELETE CASCADE,
  run_date TEXT NOT NULL,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  artists_json TEXT NOT NULL,
  album TEXT,
  duration_ms INTEGER,
  isrc TEXT,
  cover_url TEXT,
  preview_url TEXT,
  source_kind TEXT NOT NULL,
  seed_artist TEXT NOT NULL,
  reason TEXT NOT NULL,
  platform_links_json TEXT NOT NULL DEFAULT '{}',
  saved_to_playlists_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_discovery_tracks_run
  ON daily_discovery_tracks(run_id, position);

CREATE INDEX IF NOT EXISTS idx_daily_discovery_tracks_date
  ON daily_discovery_tracks(run_date DESC);

CREATE TABLE IF NOT EXISTS artist_discovery_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_curated_playlists (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'READY',
  progress_message TEXT,
  error_message TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  taste_analysis TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  filters_json TEXT NOT NULL DEFAULT '{}',
  requested_count INTEGER NOT NULL DEFAULT 20,
  verified_count INTEGER NOT NULL DEFAULT 0,
  dropped_unverified_count INTEGER NOT NULL DEFAULT 0,
  dropped_candidates_json TEXT NOT NULL DEFAULT '[]',
  tracks_json TEXT NOT NULL DEFAULT '[]',
  exported_targets_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_curated_playlists_created
  ON ai_curated_playlists(created_at DESC);

CREATE TABLE IF NOT EXISTS release_radar_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  progress_message TEXT,
  error_message TEXT,
  scanned_at INTEGER NOT NULL,
  window_days INTEGER NOT NULL DEFAULT 30,
  scanned_artists INTEGER NOT NULL DEFAULT 0,
  release_count INTEGER NOT NULL DEFAULT 0,
  track_count INTEGER NOT NULL DEFAULT 0,
  tracks_json TEXT NOT NULL DEFAULT '[]',
  pushed_targets_json TEXT NOT NULL DEFAULT '[]',
  notified INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS playlist_upgrade_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  trigger TEXT NOT NULL DEFAULT 'MANUAL',
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  progress_message TEXT,
  error_message TEXT,
  account_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_name TEXT NOT NULL,
  playlist_id TEXT NOT NULL,
  playlist_name TEXT NOT NULL,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  total_tracks INTEGER NOT NULL DEFAULT 0,
  finding_count INTEGER NOT NULL DEFAULT 0,
  findings_json TEXT NOT NULL DEFAULT '[]',
  scanned_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_playlist_upgrade_runs_user_time
  ON playlist_upgrade_runs(user_id, scanned_at DESC);

CREATE INDEX IF NOT EXISTS idx_release_radar_runs_scanned
  ON release_radar_runs(scanned_at DESC);
`;

export function createDb(dataDir: string, dbFileName = 'tunesync.db'): DbContext {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = dbFileName === ':memory:' ? ':memory:' : path.join(dataDir, dbFileName);
  const sqlite = new Database(dbPath);
  sqlite.exec(INIT_SQL);

  // Idempotent schema migrations for existing SQLite databases
  const folderColumns = new Set(
    (sqlite.prepare('PRAGMA table_info(local_music_folders)').all() as Array<{ name: string }>).map((column) => column.name),
  );
  if (!folderColumns.has('priority_order')) {
    sqlite.exec('ALTER TABLE local_music_folders ADD COLUMN priority_order INTEGER NOT NULL DEFAULT 0');
  }
  const localTrackColumns = new Set(
    (sqlite.prepare('PRAGMA table_info(local_music_tracks)').all() as Array<{ name: string }>).map((column) => column.name),
  );
  const localTrackMigrations = [
    ['content_sha256', 'TEXT'],
    ['album_artist', 'TEXT'],
    ['track_number', 'INTEGER'],
    ['disc_number', 'INTEGER'],
    ['has_embedded_tags', 'INTEGER NOT NULL DEFAULT 0'],
    ['tag_schema_version', 'INTEGER NOT NULL DEFAULT 0'],
  ] as const;
  for (const [name, definition] of localTrackMigrations) {
    if (!localTrackColumns.has(name)) {
      sqlite.exec(`ALTER TABLE local_music_tracks ADD COLUMN ${name} ${definition}`);
    }
  }
  const localFileOpItemColumns = new Set(
    (sqlite.prepare('PRAGMA table_info(local_file_op_items)').all() as Array<{ name: string }>).map((column) => column.name),
  );
  if (!localFileOpItemColumns.has('temporary_files_json')) {
    sqlite.exec("ALTER TABLE local_file_op_items ADD COLUMN temporary_files_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!localFileOpItemColumns.has('source_track_ids_json')) {
    sqlite.exec("ALTER TABLE local_file_op_items ADD COLUMN source_track_ids_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!localFileOpItemColumns.has('target_inode_key')) {
    sqlite.exec('ALTER TABLE local_file_op_items ADD COLUMN target_inode_key TEXT');
  }
  const runColumns = sqlite.prepare('PRAGMA table_info(sync_runs)').all() as Array<{ name: string }>;
  if (!runColumns.some((c) => c.name === 'removed_count')) {
    sqlite.exec('ALTER TABLE sync_runs ADD COLUMN removed_count INTEGER NOT NULL DEFAULT 0');
  }
  const mappingColumns = sqlite
    .prepare('PRAGMA table_info(sync_track_mappings)')
    .all() as Array<{ name: string }>;
  if (!mappingColumns.some((c) => c.name === 'direction')) {
    sqlite.exec(
      "ALTER TABLE sync_track_mappings ADD COLUMN direction TEXT NOT NULL DEFAULT 'FORWARD'",
    );
  }
  const ruleColumns = sqlite
    .prepare('PRAGMA table_info(sync_rules)')
    .all() as Array<{ name: string }>;
  const curatedCols = sqlite
    .prepare('PRAGMA table_info(ai_curated_playlists)')
    .all() as Array<{ name: string }>;
  if (curatedCols.length > 0) {
    const curatedColNames = new Set(curatedCols.map((c) => c.name));
    if (!curatedColNames.has('dropped_candidates_json')) {
      sqlite.exec(
        "ALTER TABLE ai_curated_playlists ADD COLUMN dropped_candidates_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!curatedColNames.has('status')) {
      sqlite.exec(
        "ALTER TABLE ai_curated_playlists ADD COLUMN status TEXT NOT NULL DEFAULT 'READY'",
      );
    }
    if (!curatedColNames.has('progress_message')) {
      sqlite.exec('ALTER TABLE ai_curated_playlists ADD COLUMN progress_message TEXT');
    }
    if (!curatedColNames.has('error_message')) {
      sqlite.exec('ALTER TABLE ai_curated_playlists ADD COLUMN error_message TEXT');
    }
  }
  const ddCfgCols = sqlite
    .prepare('PRAGMA table_info(daily_discovery_configs)')
    .all() as Array<{ name: string }>;
  if (ddCfgCols.length > 0) {
    const ddCfgColNames = new Set(ddCfgCols.map((c) => c.name));
    if (!ddCfgColNames.has('focus_tags_json')) {
      sqlite.exec(
        "ALTER TABLE daily_discovery_configs ADD COLUMN focus_tags_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!ddCfgColNames.has('focus_prompt')) {
      sqlite.exec(
        "ALTER TABLE daily_discovery_configs ADD COLUMN focus_prompt TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!ddCfgColNames.has('obscurity_level')) {
      sqlite.exec(
        "ALTER TABLE daily_discovery_configs ADD COLUMN obscurity_level TEXT NOT NULL DEFAULT 'balanced'",
      );
    }
    if (!ddCfgColNames.has('weekly_rotation')) {
      sqlite.exec(
        'ALTER TABLE daily_discovery_configs ADD COLUMN weekly_rotation INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!ddCfgColNames.has('source_rule_ids_json')) {
      sqlite.exec(
        "ALTER TABLE daily_discovery_configs ADD COLUMN source_rule_ids_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
  }
  const ddRunCols = sqlite
    .prepare('PRAGMA table_info(daily_discovery_runs)')
    .all() as Array<{ name: string }>;
  if (ddRunCols.length > 0 && !ddRunCols.some((c) => c.name === 'theme_label')) {
    sqlite.exec('ALTER TABLE daily_discovery_runs ADD COLUMN theme_label TEXT');
  }
  const ruleColNames = new Set(ruleColumns.map((c) => c.name));
  if (!ruleColNames.has('notes')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN notes TEXT');
  }
  if (!ruleColNames.has('skip_instrumental')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN skip_instrumental INTEGER NOT NULL DEFAULT 0');
  }
  if (!ruleColNames.has('skip_remix')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN skip_remix INTEGER NOT NULL DEFAULT 0');
  }
  if (!ruleColNames.has('skip_non_music')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN skip_non_music INTEGER NOT NULL DEFAULT 0');
  }
  if (!ruleColNames.has('exclude_keywords')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN exclude_keywords TEXT');
  }
  if (!ruleColNames.has('delete_circuit_ratio')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN delete_circuit_ratio INTEGER NOT NULL DEFAULT 30');
  }
  if (!ruleColNames.has('not_found_retry_days')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN not_found_retry_days INTEGER NOT NULL DEFAULT 7');
  }
  if (!ruleColNames.has('extra_sources_json')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN extra_sources_json TEXT');
  }
  if (!ruleColNames.has('video_options_json')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN video_options_json TEXT');
  }
  if (!ruleColNames.has('version_priorities_json')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN version_priorities_json TEXT');
  }
  if (!ruleColNames.has('strict_version_only')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN strict_version_only INTEGER NOT NULL DEFAULT 0');
  }
  if (!ruleColNames.has('review_on_version_fallback')) {
    sqlite.exec(
      'ALTER TABLE sync_rules ADD COLUMN review_on_version_fallback INTEGER NOT NULL DEFAULT 0',
    );
  }
  if (!ruleColNames.has('sort_order')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    const existingRuleIds = sqlite
      .prepare('SELECT id FROM sync_rules ORDER BY created_at DESC')
      .all() as Array<{ id: string }>;
    const updateSort = sqlite.prepare('UPDATE sync_rules SET sort_order = ? WHERE id = ?');
    existingRuleIds.forEach((row, idx) => {
      updateSort.run(idx, row.id);
    });
  }

  // Idempotent multi-user isolation column migrations (all existing rows belong to 'default' admin space)
  const accCols = sqlite.prepare('PRAGMA table_info(platform_accounts)').all() as Array<{ name: string }>;
  if (accCols.length > 0 && !accCols.some((c) => c.name === 'sort_order')) {
    sqlite.exec('ALTER TABLE platform_accounts ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    const existingAccIds = sqlite
      .prepare('SELECT id FROM platform_accounts ORDER BY created_at DESC')
      .all() as Array<{ id: string }>;
    const updateAccSort = sqlite.prepare('UPDATE platform_accounts SET sort_order = ? WHERE id = ?');
    existingAccIds.forEach((row, idx) => {
      updateAccSort.run(idx, row.id);
    });
  }

  const userScopedTables = [
    'platform_accounts',
    'sync_rules',
    'smart_playlist_rules',
    'local_music_folders',
    'daily_discovery_runs',
    'ai_curated_playlists',
    'release_radar_runs',
    'playlist_upgrade_runs',
  ];
  for (const table of userScopedTables) {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (cols.length > 0 && !cols.some((c) => c.name === 'user_id')) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'`);
    }
    sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_user_id ON ${table}(user_id)`);
  }

  const radarCols = sqlite
    .prepare('PRAGMA table_info(release_radar_runs)')
    .all() as Array<{ name: string }>;
  if (radarCols.length > 0) {
    const radarColNames = new Set(radarCols.map((c) => c.name));
    if (!radarColNames.has('status')) {
      sqlite.exec("ALTER TABLE release_radar_runs ADD COLUMN status TEXT NOT NULL DEFAULT 'COMPLETED'");
    }
    if (!radarColNames.has('progress_message')) {
      sqlite.exec('ALTER TABLE release_radar_runs ADD COLUMN progress_message TEXT');
    }
    if (!radarColNames.has('error_message')) {
      sqlite.exec('ALTER TABLE release_radar_runs ADD COLUMN error_message TEXT');
    }
  }

  const db = drizzle(sqlite, { schema });
  return { db, sqlite, dataDir };
}

export interface RulePlaylistPair {
  accountId: string;
  playlistId: string;
}

function collectExtraSourcePairs(raw: string | null | undefined): RulePlaylistPair[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const pairs: RulePlaylistPair[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        const accountId = (item as { accountId?: unknown }).accountId;
        const playlistId = (item as { playlistId?: unknown }).playlistId;
        if (typeof accountId === 'string' && accountId.trim() && typeof playlistId === 'string' && playlistId.trim()) {
          pairs.push({ accountId: accountId.trim(), playlistId: playlistId.trim() });
        }
      }
    }
    return pairs;
  } catch {
    return [];
  }
}

/**
 * Deletes `dead_track_findings` rows belonging to playlists from a deleted rule,
 * ONLY when no remaining `sync_rules` or `smart_playlist_rules` still reference
 * that `(accountId, playlistId)` pair. Leaves findings for other playlists untouched.
 */
export function pruneDeadTrackFindingsForUnreferencedPlaylists(
  ctx: DbContext,
  candidatePairs: RulePlaylistPair[],
): number {
  if (candidatePairs.length === 0) return 0;

  const activeSet = new Set<string>();
  const remainingRules = ctx.sqlite
    .prepare(
      `SELECT source_account_id, source_playlist_id, target_account_id, target_playlist_id, extra_sources_json
       FROM sync_rules`,
    )
    .all() as Array<{
    source_account_id: string;
    source_playlist_id: string;
    target_account_id: string;
    target_playlist_id: string;
    extra_sources_json: string | null;
  }>;

  for (const r of remainingRules) {
    activeSet.add(`${r.source_account_id}::${r.source_playlist_id}`);
    activeSet.add(`${r.target_account_id}::${r.target_playlist_id}`);
    for (const extra of collectExtraSourcePairs(r.extra_sources_json)) {
      activeSet.add(`${extra.accountId}::${extra.playlistId}`);
    }
  }

  const remainingSmartRules = ctx.sqlite
    .prepare(`SELECT target_account_id, target_playlist_id FROM smart_playlist_rules`)
    .all() as Array<{ target_account_id: string; target_playlist_id: string }>;
  for (const sr of remainingSmartRules) {
    activeSet.add(`${sr.target_account_id}::${sr.target_playlist_id}`);
  }

  const delStmt = ctx.sqlite.prepare(
    `DELETE FROM dead_track_findings WHERE account_id = ? AND playlist_id = ?`,
  );
  const seen = new Set<string>();
  let totalDeleted = 0;
  for (const pair of candidatePairs) {
    const key = `${pair.accountId}::${pair.playlistId}`;
    if (seen.has(key) || activeSet.has(key)) continue;
    seen.add(key);
    totalDeleted += delStmt.run(pair.accountId, pair.playlistId).changes;
  }
  return totalDeleted;
}

/**
 * Deletes `track_catalog_cache` entries that are no longer referenced by any active
 * `sync_track_mappings` row or open `dead_track_findings` row. Preserves `library_track_annotations`
 * and `lyrics_cache` so user stars/tags and lyrics remain intact if a rule is recreated later.
 */
export function pruneOrphanedTrackCatalogCache(ctx: DbContext): number {
  const result = ctx.sqlite
    .prepare(
      `DELETE FROM track_catalog_cache
       WHERE NOT EXISTS (
         SELECT 1 FROM sync_track_mappings m
         WHERE m.source_track_key = track_catalog_cache.cache_key
            OR m.target_track_key = track_catalog_cache.cache_key
       )
       AND NOT EXISTS (
         SELECT 1 FROM dead_track_findings d
         WHERE d.status = 'OPEN'
           AND (d.platform || ':' || d.track_id) = track_catalog_cache.cache_key
       )`,
    )
    .run();
  return result.changes;
}

export * from './schema.js';
export * from './crypto.js';
