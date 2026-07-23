import Database from 'better-sqlite3';
import path from 'path';

let dbInstance = null;

export function getDb(dbPath = './mcp_clerk_prototype.db') {
  if (!dbInstance) {
    dbInstance = new Database(dbPath);
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('foreign_keys = ON');
    initMasterConfig(dbInstance);
  }
  return dbInstance;
}

function initMasterConfig(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS master_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT,
      updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
    );
  `);

  const seedDefaults = [
    {
      key: 'retention_days',
      value: '60',
      description: 'Retention period in days for soft-deleted records before hard purge'
    },
    {
      key: 'schema_version',
      value: '1.0.0',
      description: 'MCP Clerk DB Schema Version'
    },
    {
      key: 'auto_purge_enabled',
      value: 'true',
      description: 'Whether automated background purge of expired soft-deleted records is active'
    }
  ];

  const insertStmt = db.prepare(`
    INSERT INTO master_config (key, value, description, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO NOTHING
  `);

  for (const item of seedDefaults) {
    insertStmt.run(item.key, item.value, item.description);
  }
}

export function getUserTables(db) {
  const rows = db.prepare(`
    SELECT name FROM sqlite_master 
    WHERE type='table' 
      AND name NOT LIKE 'sqlite_%' 
      AND name != 'master_config'
    ORDER BY name ASC
  `).all();
  return rows.map(r => r.name);
}

export function getUserViews(db) {
  const rows = db.prepare(`
    SELECT name, sql FROM sqlite_master 
    WHERE type='view' 
      AND name NOT LIKE 'sqlite_%'
    ORDER BY name ASC
  `).all();
  return rows;
}

export function getUserObjects(db) {
  const rows = db.prepare(`
    SELECT name, type, sql FROM sqlite_master 
    WHERE type IN ('table', 'view') 
      AND name NOT LIKE 'sqlite_%' 
      AND name != 'master_config'
    ORDER BY type ASC, name ASC
  `).all();
  return rows;
}

export function getObjectInfo(db, objectName) {
  const meta = db.prepare(`SELECT type, sql FROM sqlite_master WHERE name = ?`).get(objectName);
  if (!meta) {
    throw new Error(`Database object "${objectName}" not found.`);
  }

  const columns = db.prepare(`PRAGMA table_info("${objectName}")`).all();
  const countRow = db.prepare(`SELECT COUNT(*) as total FROM "${objectName}"`).get();
  
  if (meta.type === 'view') {
    return {
      objectName,
      type: 'view',
      sqlDefinition: meta.sql,
      columns,
      totalRecords: countRow ? countRow.total : 0
    };
  }

  const foreignKeys = db.prepare(`PRAGMA foreign_key_list("${objectName}")`).all();
  const indexes = db.prepare(`PRAGMA index_list("${objectName}")`).all();
  
  let deletedCount = 0;
  const hasIsDeleted = columns.some(c => c.name === 'is_deleted');
  if (hasIsDeleted) {
    const delRow = db.prepare(`SELECT COUNT(*) as cnt FROM "${objectName}" WHERE is_deleted = 1`).get();
    deletedCount = delRow ? delRow.cnt : 0;
  }

  return {
    objectName,
    tableName: objectName,
    type: 'table',
    columns,
    foreignKeys,
    indexes,
    totalRecords: countRow ? countRow.total : 0,
    deletedRecords: deletedCount,
    activeRecords: (countRow ? countRow.total : 0) - deletedCount
  };
}

export function getTableInfo(db, tableName) {
  return getObjectInfo(db, tableName);
}

export function getConfig(db, key) {
  const row = db.prepare('SELECT key, value, description, updated_at FROM master_config WHERE key = ?').get(key);
  return row || null;
}

export function getAllConfigs(db) {
  return db.prepare('SELECT key, value, description, updated_at FROM master_config ORDER BY key ASC').all();
}

export function setConfig(db, key, value, description = null) {
  const existing = getConfig(db, key);
  if (existing) {
    db.prepare(`
      UPDATE master_config 
      SET value = ?, description = COALESCE(?, description), updated_at = CURRENT_TIMESTAMP 
      WHERE key = ?
    `).run(String(value), description, key);
    return { action: 'updated', previous: existing.value, current: String(value) };
  } else {
    db.prepare(`
      INSERT INTO master_config (key, value, description, updated_at) 
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    `).run(key, String(value), description || 'Custom user config');
    return { action: 'created', previous: null, current: String(value) };
  }
}
