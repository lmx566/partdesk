import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export interface DbContext {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  dataDir: string;
  uploadsDir: string;
  dbPath: string;
}

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS containers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'free',
  rows INTEGER,
  cols INTEGER,
  label_prefix TEXT NOT NULL DEFAULT '',
  is_inbox INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS parts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',
  value_raw TEXT NOT NULL DEFAULT '',
  value_norm REAL,
  value_unit TEXT NOT NULL DEFAULT 'NONE',
  pkg_raw TEXT NOT NULL DEFAULT '',
  pkg_norm TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 0,
  min_qty INTEGER NOT NULL DEFAULT 5,
  stock_mode TEXT NOT NULL DEFAULT 'exact',
  unit_price REAL NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT '拼多多',
  lcsc_code TEXT NOT NULL DEFAULT '',
  datasheet_url TEXT NOT NULL DEFAULT '',
  container_id TEXT REFERENCES containers(id) ON DELETE SET NULL,
  slot_code TEXT NOT NULL DEFAULT '',
  restock_flag INTEGER NOT NULL DEFAULT 0,
  in_cart INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  pinout_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_parts_category ON parts(category);
CREATE INDEX IF NOT EXISTS idx_parts_norm_val_pkg ON parts(value_unit, value_norm, pkg_norm);
CREATE INDEX IF NOT EXISTS idx_parts_lcsc ON parts(lcsc_code);
CREATE INDEX IF NOT EXISTS idx_parts_container ON parts(container_id, slot_code);

CREATE TABLE IF NOT EXISTS part_attachments (
  id TEXT PRIMARY KEY,
  part_id TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'photo',
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_logs (
  id TEXT PRIMARY KEY,
  part_id TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  qty_after INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT 'v1.0',
  note TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  board_qty INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'preparing',
  archived INTEGER NOT NULL DEFAULT 0,
  deducted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES bom_projects(id) ON DELETE CASCADE,
  designators TEXT NOT NULL DEFAULT '',
  bom_name TEXT NOT NULL,
  bom_value TEXT NOT NULL DEFAULT '',
  bom_pkg TEXT NOT NULL DEFAULT '',
  bom_lcsc TEXT NOT NULL DEFAULT '',
  per_board INTEGER NOT NULL DEFAULT 1,
  issued_qty INTEGER NOT NULL DEFAULT 0,
  matched_part_id TEXT REFERENCES parts(id) ON DELETE SET NULL,
  match_type TEXT NOT NULL DEFAULT 'missing',
  match_note TEXT NOT NULL DEFAULT '',
  candidate_ids_json TEXT NOT NULL DEFAULT '[]',
  picked INTEGER NOT NULL DEFAULT 0,
  in_cart INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bom_match_mappings (
  id TEXT PRIMARY KEY,
  bom_fingerprint TEXT NOT NULL UNIQUE,
  part_id TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_pcb_assets (
  project_id TEXT PRIMARY KEY REFERENCES bom_projects(id) ON DELETE CASCADE,
  board_width REAL NOT NULL DEFAULT 0,
  board_height REAL NOT NULL DEFAULT 0,
  board_min_x REAL NOT NULL DEFAULT 0,
  board_min_y REAL NOT NULL DEFAULT 0,
  thickness REAL NOT NULL DEFAULT 1.6,
  solder_mask TEXT NOT NULL DEFAULT 'green',
  top_svg_path TEXT NOT NULL DEFAULT '',
  bottom_svg_path TEXT NOT NULL DEFAULT '',
  gerber_filename TEXT NOT NULL DEFAULT '',
  cpl_filename TEXT NOT NULL DEFAULT '',
  placements_json TEXT NOT NULL DEFAULT '[]',
  model3d_path TEXT NOT NULL DEFAULT '',
  model3d_mtl_path TEXT NOT NULL DEFAULT '',
  model3d_format TEXT NOT NULL DEFAULT '',
  model3d_filename TEXT NOT NULL DEFAULT '',
  model3d_offset_json TEXT NOT NULL DEFAULT '{}',
  soldered_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL DEFAULT '',
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'mcp',
  last_used_at INTEGER,
  last_used_ip TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
`;

export function createDatabase(dataDirInput?: string): DbContext {
  const dataDir = path.resolve(dataDirInput || process.env.DATA_DIR || path.join(process.cwd(), '../../data'));
  const uploadsDir = path.join(dataDir, 'uploads');
  const dbPath = path.join(dataDir, 'partdesk.db');

  fs.mkdirSync(uploadsDir, { recursive: true });

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(INIT_SQL);

  // Incremental migration for existing DBs: add datasheet_url & move legacy note links
  const cols = sqlite.prepare('PRAGMA table_info(parts)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'datasheet_url')) {
    sqlite.exec(`ALTER TABLE parts ADD COLUMN datasheet_url TEXT NOT NULL DEFAULT ''`);
  }
  if (!cols.some((c) => c.name === 'in_cart')) {
    sqlite.exec(`ALTER TABLE parts ADD COLUMN in_cart INTEGER NOT NULL DEFAULT 0`);
  }

  // Clean up any legacy "规格书: ..." lines mistakenly stored in note
  const legacyRows = sqlite
    .prepare(`SELECT id, note, datasheet_url FROM parts WHERE note LIKE '%规格书:%'`)
    .all() as Array<{ id: string; note: string; datasheet_url: string }>;
  const updateLegacy = sqlite.prepare(`UPDATE parts SET note = ?, datasheet_url = ? WHERE id = ?`);
  for (const r of legacyRows) {
    const m = r.note.match(/规格书:\s*(\S+)/);
    if (!m) continue;
    let url = m[1].trim();
    if (url.startsWith('/')) url = `https://atta.szlcsc.com${url}`;
    else if (url.startsWith('//')) url = `https:${url}`;
    const cleanedNote = r.note
      .replace(/(?:^|\n)规格书:\s*\S+/g, '')
      .trim();
    updateLegacy.run(cleanedNote, r.datasheet_url || url, r.id);
  }

  // Incremental migration for M7 multi-BOM projects & per-item issue progress
  const bomProjCols = sqlite.prepare('PRAGMA table_info(bom_projects)').all() as Array<{ name: string }>;
  if (!bomProjCols.some((c) => c.name === 'version')) {
    sqlite.exec(`ALTER TABLE bom_projects ADD COLUMN version TEXT NOT NULL DEFAULT 'v1.0'`);
  }
  if (!bomProjCols.some((c) => c.name === 'note')) {
    sqlite.exec(`ALTER TABLE bom_projects ADD COLUMN note TEXT NOT NULL DEFAULT ''`);
  }
  if (!bomProjCols.some((c) => c.name === 'archived')) {
    sqlite.exec(`ALTER TABLE bom_projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`);
  }

  const bomItemCols = sqlite.prepare('PRAGMA table_info(bom_items)').all() as Array<{ name: string }>;
  if (!bomItemCols.some((c) => c.name === 'issued_qty')) {
    sqlite.exec(`ALTER TABLE bom_items ADD COLUMN issued_qty INTEGER NOT NULL DEFAULT 0`);
  }
  if (!bomItemCols.some((c) => c.name === 'in_cart')) {
    sqlite.exec(`ALTER TABLE bom_items ADD COLUMN in_cart INTEGER NOT NULL DEFAULT 0`);
  }

  // Migrate legacy status values: draft -> preparing, deducted -> completed (backfill issued_qty)
  sqlite.exec(`UPDATE bom_projects SET status = 'preparing' WHERE status = 'draft'`);
  const legacyDeducted = sqlite
    .prepare(`SELECT id, board_qty FROM bom_projects WHERE status = 'deducted'`)
    .all() as Array<{ id: string; board_qty: number }>;
  for (const proj of legacyDeducted) {
    sqlite
      .prepare(
        `UPDATE bom_items SET issued_qty = per_board * ? WHERE project_id = ? AND matched_part_id IS NOT NULL AND issued_qty = 0`
      )
      .run(proj.board_qty, proj.id);
    sqlite.prepare(`UPDATE bom_projects SET status = 'completed' WHERE id = ?`).run(proj.id);
  }

  const db = drizzle(sqlite, { schema });

  // Seed default inbox container if none exist
  const countRow = sqlite.prepare('SELECT COUNT(*) as c FROM containers').get() as { c: number };
  if (countRow.c === 0) {
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO containers (id, name, type, rows, cols, label_prefix, is_inbox, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('ctn_inbox', '1号快递盒', 'free', null, null, '', 1, 0, now);
  }

  return { sqlite, db, dataDir, uploadsDir, dbPath };
}
