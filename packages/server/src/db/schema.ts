import { sqliteTable, text, integer, real, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const containers = sqliteTable('containers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull().default('free'), // 'free' | 'grid'
  rows: integer('rows'),
  cols: integer('cols'),
  labelPrefix: text('label_prefix').notNull().default(''),
  isInbox: integer('is_inbox').notNull().default(0),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

export const parts = sqliteTable(
  'parts',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    category: text('category').notNull().default('其他'),
    valueRaw: text('value_raw').notNull().default(''),
    valueNorm: real('value_norm'),
    valueUnit: text('value_unit').notNull().default('NONE'),
    pkgRaw: text('pkg_raw').notNull().default(''),
    pkgNorm: text('pkg_norm').notNull().default(''),
    qty: integer('qty').notNull().default(0),
    minQty: integer('min_qty').notNull().default(5),
    stockMode: text('stock_mode').notNull().default('exact'),
    unitPrice: real('unit_price').notNull().default(0),
    channel: text('channel').notNull().default('拼多多'),
    lcscCode: text('lcsc_code').notNull().default(''),
    datasheetUrl: text('datasheet_url').notNull().default(''),
    containerId: text('container_id').references(() => containers.id, { onDelete: 'set null' }),
    slotCode: text('slot_code').notNull().default(''),
    restockFlag: integer('restock_flag').notNull().default(0),
    inCart: integer('in_cart').notNull().default(0),
    note: text('note').notNull().default(''),
    aliasesJson: text('aliases_json').notNull().default('[]'),
    pinoutJson: text('pinout_json').notNull().default('[]'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_parts_category').on(table.category),
    index('idx_parts_norm_val_pkg').on(table.valueUnit, table.valueNorm, table.pkgNorm),
    index('idx_parts_lcsc').on(table.lcscCode),
    index('idx_parts_container').on(table.containerId, table.slotCode),
  ]
);

export const partAttachments = sqliteTable('part_attachments', {
  id: text('id').primaryKey(),
  partId: text('part_id')
    .notNull()
    .references(() => parts.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().default('photo'), // 'photo' | 'pinout' | 'datasheet'
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  storagePath: text('storage_path').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const stockLogs = sqliteTable('stock_logs', {
  id: text('id').primaryKey(),
  partId: text('part_id')
    .notNull()
    .references(() => parts.id, { onDelete: 'cascade' }),
  delta: integer('delta').notNull(),
  qtyAfter: integer('qty_after').notNull(),
  reason: text('reason').notNull(), // 'manual' | 'restock' | 'bom_deduct' | 'bom_revert'
  refId: text('ref_id').notNull().default(''),
  createdAt: integer('created_at').notNull(),
});

export const bomProjects = sqliteTable('bom_projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  version: text('version').notNull().default('v1.0'),
  note: text('note').notNull().default(''),
  filename: text('filename').notNull(),
  boardQty: integer('board_qty').notNull().default(1),
  status: text('status').notNull().default('preparing'), // 'preparing' | 'building' | 'completed'
  archived: integer('archived').notNull().default(0),
  deductedAt: integer('deducted_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const bomItems = sqliteTable('bom_items', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => bomProjects.id, { onDelete: 'cascade' }),
  designators: text('designators').notNull().default(''),
  bomName: text('bom_name').notNull(),
  bomValue: text('bom_value').notNull().default(''),
  bomPkg: text('bom_pkg').notNull().default(''),
  bomLcsc: text('bom_lcsc').notNull().default(''),
  perBoard: integer('per_board').notNull().default(1),
  issuedQty: integer('issued_qty').notNull().default(0),
  matchedPartId: text('matched_part_id').references(() => parts.id, { onDelete: 'set null' }),
  matchType: text('match_type').notNull().default('missing'),
  matchNote: text('match_note').notNull().default(''),
  candidateIdsJson: text('candidate_ids_json').notNull().default('[]'),
  picked: integer('picked').notNull().default(0),
  inCart: integer('in_cart').notNull().default(0),
});

export const bomMatchMappings = sqliteTable(
  'bom_match_mappings',
  {
    id: text('id').primaryKey(),
    bomFingerprint: text('bom_fingerprint').notNull(),
    partId: text('part_id')
      .notNull()
      .references(() => parts.id, { onDelete: 'cascade' }),
    hitCount: integer('hit_count').notNull().default(1),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('idx_bom_mappings_fp').on(table.bomFingerprint)]
);

export const bomPcbAssets = sqliteTable('bom_pcb_assets', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => bomProjects.id, { onDelete: 'cascade' }),
  boardWidth: real('board_width').notNull().default(0),
  boardHeight: real('board_height').notNull().default(0),
  boardMinX: real('board_min_x').notNull().default(0),
  boardMinY: real('board_min_y').notNull().default(0),
  thickness: real('thickness').notNull().default(1.6),
  solderMask: text('solder_mask').notNull().default('green'),
  topSvgPath: text('top_svg_path').notNull().default(''),
  bottomSvgPath: text('bottom_svg_path').notNull().default(''),
  gerberFilename: text('gerber_filename').notNull().default(''),
  cplFilename: text('cpl_filename').notNull().default(''),
  placementsJson: text('placements_json').notNull().default('[]'),
  model3dPath: text('model3d_path').notNull().default(''),
  model3dMtlPath: text('model3d_mtl_path').notNull().default(''),
  model3dFormat: text('model3d_format').notNull().default(''),
  model3dFilename: text('model3d_filename').notNull().default(''),
  model3dOffsetJson: text('model3d_offset_json').notNull().default('{}'),
  solderedJson: text('soldered_json').notNull().default('[]'),
  updatedAt: integer('updated_at').notNull(),
});

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
