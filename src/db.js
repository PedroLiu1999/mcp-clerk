import Database from 'better-sqlite3';
import path from 'path';

let dbInstance = null;

export function getDb(dbPath = './mcp_clerk_prototype.db') {
  if (!dbInstance) {
    dbInstance = new Database(dbPath);
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('foreign_keys = ON');
    initMasterConfig(dbInstance);
    initGraphDefinitions(dbInstance);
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

function initGraphDefinitions(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS graph_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      chart_type TEXT NOT NULL,
      sql_query TEXT NOT NULL,
      config_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
      updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
      is_deleted INTEGER DEFAULT 0,
      date_deleted TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS sample_network (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      relationship TEXT
    );
  `);

  const sampleCount = db.prepare('SELECT COUNT(*) as cnt FROM sample_network').get().cnt;
  if (sampleCount === 0) {
    const insertSample = db.prepare('INSERT INTO sample_network (source, target, relationship) VALUES (?, ?, ?)');
    insertSample.run('Alice (Admin)', 'Bob (Engineer)', 'manages');
    insertSample.run('Bob (Engineer)', 'Charlie (QA)', 'collaborates');
    insertSample.run('Charlie (QA)', 'David (DevOps)', 'reports_to');
    insertSample.run('David (DevOps)', 'Alice (Admin)', 'syncs_with');
  }

  const seedGraphs = [
    {
      slug: 'sample-network-graph',
      title: 'Sample Entity Relationship Network',
      chart_type: 'network',
      sql_query: 'SELECT source, target, relationship FROM sample_network',
      config_json: '{}'
    },
    {
      slug: 'sample-master-config-chart',
      title: 'Master Config Key Length Metrics',
      chart_type: 'bar',
      sql_query: 'SELECT key, LENGTH(value) as value_length FROM master_config',
      config_json: '{}'
    }
  ];

  const insertGraph = db.prepare(`
    INSERT INTO graph_definitions (slug, title, chart_type, sql_query, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(slug) DO NOTHING
  `);

  for (const g of seedGraphs) {
    insertGraph.run(g.slug, g.title, g.chart_type, g.sql_query, g.config_json);
  }
}

export function saveGraphDefinition(db, { slug, title, chartType, sqlQuery, configJson = '{}' }) {
  const finalSlug = slug || `viz_${Date.now()}`;
  const finalConfig = typeof configJson === 'object' ? JSON.stringify(configJson) : configJson;

  const stmt = db.prepare(`
    INSERT INTO graph_definitions (slug, title, chart_type, sql_query, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      chart_type = excluded.chart_type,
      sql_query = excluded.sql_query,
      config_json = excluded.config_json,
      is_deleted = 0,
      date_deleted = NULL,
      updated_at = CURRENT_TIMESTAMP
  `);
  stmt.run(finalSlug, title, chartType, sqlQuery, finalConfig);
  return getGraphDefinition(db, finalSlug);
}

export function getGraphDefinition(db, slugOrId) {
  const row = db.prepare(`
    SELECT * FROM graph_definitions 
    WHERE (slug = ? OR id = ?) AND is_deleted = 0
  `).get(slugOrId, slugOrId);
  return row || null;
}

export function listGraphDefinitions(db) {
  return db.prepare(`
    SELECT id, slug, title, chart_type, sql_query, config_json, created_at, updated_at 
    FROM graph_definitions 
    WHERE is_deleted = 0 
    ORDER BY updated_at DESC
  `).all();
}

export function deleteGraphDefinition(db, slugOrId) {
  const info = db.prepare(`
    UPDATE graph_definitions 
    SET is_deleted = 1, date_deleted = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP 
    WHERE (slug = ? OR id = ?) AND is_deleted = 0
  `).run(slugOrId, slugOrId);
  return { success: info.changes > 0 };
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
