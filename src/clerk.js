import { getDb, getUserTables, getUserViews, getUserObjects, getObjectInfo, getTableInfo, getConfig, setConfig, getAllConfigs } from './db.js';
import { validateAndTransformSQL } from './validator.js';

export const SCHEMA_DESIGN_PATTERNS = {
  'key-value': {
    name: 'Key-Value / Cache Store',
    description: 'Optimal for lookup tables, session state, or fast key-based retrieval.',
    recommendedColumns: [
      'key TEXT PRIMARY KEY',
      'value TEXT NOT NULL',
      'expires_at TEXT'
    ]
  },
  'entity': {
    name: 'Domain Entity (e.g. Users, Products, Orders)',
    description: 'Standard relational domain object with primary key, attributes, and creation timestamp.',
    recommendedColumns: [
      'id INTEGER PRIMARY KEY AUTOINCREMENT',
      'name TEXT NOT NULL',
      'status TEXT DEFAULT \'active\'',
      'created_at TEXT DEFAULT CURRENT_TIMESTAMP'
    ]
  },
  'event-log': {
    name: 'Audit / Event Log',
    description: 'Immutable append-only record tracking system activity, audit trails, or notifications.',
    recommendedColumns: [
      'id INTEGER PRIMARY KEY AUTOINCREMENT',
      'event_type TEXT NOT NULL',
      'actor_id TEXT',
      'payload JSON',
      'created_at TEXT DEFAULT CURRENT_TIMESTAMP'
    ]
  },
  'ledger': {
    name: 'Financial / Double-Entry Ledger',
    description: 'Precision numerical tracking for transactions, balances, or credits.',
    recommendedColumns: [
      'id INTEGER PRIMARY KEY AUTOINCREMENT',
      'account_id TEXT NOT NULL',
      'amount REAL NOT NULL',
      'currency TEXT DEFAULT \'USD\'',
      'entry_type TEXT NOT NULL',
      'created_at TEXT DEFAULT CURRENT_TIMESTAMP'
    ]
  },
  'view-reporting': {
    name: 'Reporting View (Active & Filtered Data Summaries)',
    description: 'Use CREATE VIEW for simple reporting, aggregates, or filtering out soft-deleted records.',
    exampleQuery: 'CREATE VIEW vw_active_products AS SELECT id, title, price, category FROM products WHERE is_deleted = 0;'
  }
};

/**
 * Ensures column list or SQL definition contains standard metadata & soft-deletion columns:
 * - `created_at TEXT DEFAULT CURRENT_TIMESTAMP`
 * - `updated_at TEXT DEFAULT CURRENT_TIMESTAMP`
 * - `is_deleted INTEGER DEFAULT 0`
 * - `date_deleted TEXT DEFAULT NULL`
 */
export function ensureMetadataColumns(columnDefs) {
  const colDefsLower = columnDefs.map(c => c.toLowerCase());
  const result = [...columnDefs];

  const hasCreatedAt = colDefsLower.some(c => /\bcreated_at\b/.test(c));
  const hasUpdatedAt = colDefsLower.some(c => /\bupdated_at\b/.test(c));
  const hasIsDeleted = colDefsLower.some(c => /\bis_deleted\b/.test(c));
  const hasDateDeleted = colDefsLower.some(c => /\bdate_deleted\b/.test(c));

  if (!hasCreatedAt) {
    result.push('created_at TEXT DEFAULT CURRENT_TIMESTAMP');
  }
  if (!hasUpdatedAt) {
    result.push('updated_at TEXT DEFAULT CURRENT_TIMESTAMP');
  }
  if (!hasIsDeleted) {
    result.push('is_deleted INTEGER DEFAULT 0');
  }
  if (!hasDateDeleted) {
    result.push('date_deleted TEXT DEFAULT NULL');
  }

  return result;
}

export const ensureSoftDeleteColumns = ensureMetadataColumns;

export function executeDDL(db, ddlQuery, { taskPattern = null, schemaDesignNotes = null } = {}) {
  const validation = validateAndTransformSQL(ddlQuery);

  if (validation.blocked) {
    return {
      success: false,
      blocked: true,
      error: validation.reason,
      forbiddenOperation: validation.forbiddenOp,
      sqlAttempted: ddlQuery,
      confirmationMessage: validation.reason
    };
  }

  const finalQuery = validation.transformedQuery;
  const metadataEnforced = validation.metadataInjected;

  db.exec(finalQuery);

  const patternInfo = taskPattern && SCHEMA_DESIGN_PATTERNS[taskPattern] ? SCHEMA_DESIGN_PATTERNS[taskPattern].name : (taskPattern || null);

  return {
    success: true,
    action: 'EXECUTE DDL',
    sqlExecuted: finalQuery,
    taskPattern: patternInfo,
    schemaDesignNotes: schemaDesignNotes || null,
    metadataEnforced,
    softDeleteEnforced: metadataEnforced,
    confirmationMessage: `✅ DDL executed successfully.${patternInfo ? ` (Designed for pattern: ${patternInfo}).` : ''}${metadataEnforced ? ' (Metadata columns created_at, updated_at, is_deleted, date_deleted were automatically injected).' : ''}`
  };
}

export function purgeOldRecords(db) {
  const configRow = getConfig(db, 'retention_days');
  const retentionDays = configRow ? parseInt(configRow.value, 10) : 60;

  if (isNaN(retentionDays) || retentionDays < 0) {
    throw new Error(`Invalid retention_days configuration: ${configRow ? configRow.value : 'undefined'}`);
  }

  const tables = getUserTables(db);
  const purgeSummary = [];
  let totalPurged = 0;

  const thresholdStmt = db.prepare(`SELECT datetime('now', '-' || ? || ' days') as threshold`).get(retentionDays);
  const cutoffTimestamp = thresholdStmt ? thresholdStmt.threshold : `${retentionDays} days ago`;

  for (const table of tables) {
    const info = getTableInfo(db, table);
    const hasSoftDeleteCols = info.columns.some(c => c.name === 'is_deleted') && info.columns.some(c => c.name === 'date_deleted');

    if (hasSoftDeleteCols) {
      const purgeSql = `DELETE FROM "${table}" WHERE is_deleted = 1 AND date_deleted <= datetime('now', '-' || ? || ' days')`;
      const result = db.prepare(purgeSql).run(retentionDays);

      if (result.changes > 0) {
        purgeSummary.push({
          tableName: table,
          purgedCount: result.changes
        });
        totalPurged += result.changes;
      }
    }
  }

  return {
    success: true,
    action: 'PURGE_OLD_RECORDS',
    retentionDays,
    cutoffTimestamp,
    totalPurgedRecords: totalPurged,
    perTableSummary: purgeSummary,
    confirmationMessage: totalPurged > 0
      ? `🧹 Purged ${totalPurged} soft-deleted record(s) older than ${retentionDays} days (cutoff: ${cutoffTimestamp}) across ${purgeSummary.length} table(s).`
      : `🧹 Purge job completed. No soft-deleted records were older than the ${retentionDays}-day retention threshold (cutoff: ${cutoffTimestamp}).`
  };
}

export function queryTable(db, objectName, { whereClause = '', params = [], limit = 100, offset = 0, includeDeleted = false, onlyDeleted = false } = {}) {
  const objects = getUserObjects(db).map(o => o.name);
  if (!objects.includes(objectName)) {
    throw new Error(`Database object (table/view) "${objectName}" does not exist in database.`);
  }

  const info = getObjectInfo(db, objectName);
  const hasIsDeleted = info.columns ? info.columns.some(c => c.name === 'is_deleted') : false;

  let filterConditions = [];
  if (whereClause && whereClause.trim()) {
    filterConditions.push(`(${whereClause})`);
  }

  if (hasIsDeleted) {
    if (onlyDeleted) {
      filterConditions.push('is_deleted = 1');
    } else if (!includeDeleted) {
      filterConditions.push('(is_deleted = 0 OR is_deleted IS NULL)');
    }
  }

  const wherePart = filterConditions.length > 0 ? `WHERE ${filterConditions.join(' AND ')}` : '';
  const sql = `SELECT * FROM "${objectName}" ${wherePart} LIMIT ? OFFSET ?`;

  const finalParams = [...params, limit, offset];
  const rows = db.prepare(sql).all(...finalParams);

  return {
    success: true,
    objectName,
    tableName: objectName,
    returnedRows: rows.length,
    includeDeleted,
    onlyDeleted,
    sqlExecuted: sql,
    data: rows,
    confirmationMessage: `🔍 Query on "${objectName}" returned ${rows.length} record(s).`
  };
}

export function insertRecord(db, tableName, recordData) {
  const info = getTableInfo(db, tableName);
  if (!info.tableName) {
    throw new Error(`Table "${tableName}" does not exist.`);
  }

  const dataToInsert = { ...recordData };
  const validColNames = info.columns.map(c => c.name);

  if (validColNames.includes('is_deleted') && dataToInsert.is_deleted === undefined) {
    dataToInsert.is_deleted = 0;
  }

  const keys = Object.keys(dataToInsert).filter(k => validColNames.includes(k));
  if (keys.length === 0) {
    throw new Error(`No valid columns provided for table "${tableName}". Valid columns: ${validColNames.join(', ')}`);
  }

  const placeholders = keys.map(() => '?').join(', ');
  const sql = `INSERT INTO "${tableName}" (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${placeholders})`;
  const values = keys.map(k => dataToInsert[k]);

  const result = db.prepare(sql).run(...values);

  return {
    success: true,
    action: 'INSERT',
    tableName,
    insertedId: result.lastInsertRowid,
    recordData: dataToInsert,
    sqlExecuted: sql,
    confirmationMessage: `➕ Inserted 1 row into "${tableName}" (ID: ${result.lastInsertRowid}).`
  };
}

export function updateRecord(db, tableName, updates, whereClause, whereParams = []) {
  if (!whereClause || !whereClause.trim()) {
    throw new Error('whereClause is required for safety when updating records.');
  }

  const info = getTableInfo(db, tableName);
  const validColNames = info.columns.map(c => c.name);

  const updatesToApply = { ...updates };
  if (validColNames.includes('updated_at') && updatesToApply.updated_at === undefined) {
    updatesToApply.updated_at = new Date().toISOString();
  }

  const keys = Object.keys(updatesToApply).filter(k => validColNames.includes(k));
  if (keys.length === 0) {
    throw new Error('No valid update fields provided.');
  }

  const setPart = keys.map(k => `"${k}" = ?`).join(', ');
  const sql = `UPDATE "${tableName}" SET ${setPart} WHERE ${whereClause}`;
  const values = [...keys.map(k => updatesToApply[k]), ...whereParams];

  const result = db.prepare(sql).run(...values);

  return {
    success: true,
    action: 'UPDATE',
    tableName,
    affectedRows: result.changes,
    sqlExecuted: sql,
    confirmationMessage: `✏️ Updated ${result.changes} record(s) in "${tableName}".`
  };
}

export function softDeleteRecord(db, tableName, whereClause, whereParams = []) {
  if (!whereClause || !whereClause.trim()) {
    throw new Error('whereClause is required for soft-deleting records.');
  }

  const info = getTableInfo(db, tableName);
  const hasUpdatedAt = info.columns.some(c => c.name === 'updated_at');

  const setClause = hasUpdatedAt
    ? 'is_deleted = 1, date_deleted = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP'
    : 'is_deleted = 1, date_deleted = CURRENT_TIMESTAMP';

  const sql = `UPDATE "${tableName}" SET ${setClause} WHERE ${whereClause} AND (is_deleted = 0 OR is_deleted IS NULL)`;
  const result = db.prepare(sql).run(...whereParams);

  return {
    success: true,
    action: 'SOFT_DELETE',
    tableName,
    deletedRows: result.changes,
    sqlExecuted: sql,
    confirmationMessage: `🗑️ Soft-deleted ${result.changes} record(s) in "${tableName}" (marked is_deleted=1 with timestamp).`
  };
}

export function recoverRecord(db, tableName, whereClause, whereParams = []) {
  if (!whereClause || !whereClause.trim()) {
    throw new Error('whereClause is required for recovering soft-deleted records.');
  }

  const info = getTableInfo(db, tableName);
  const hasUpdatedAt = info.columns.some(c => c.name === 'updated_at');

  const setClause = hasUpdatedAt
    ? 'is_deleted = 0, date_deleted = NULL, updated_at = CURRENT_TIMESTAMP'
    : 'is_deleted = 0, date_deleted = NULL';

  const sql = `UPDATE "${tableName}" SET ${setClause} WHERE ${whereClause} AND is_deleted = 1`;
  const result = db.prepare(sql).run(...whereParams);

  return {
    success: true,
    action: 'RECOVER',
    tableName,
    recoveredRows: result.changes,
    sqlExecuted: sql,
    confirmationMessage: `♻️ Recovered ${result.changes} record(s) in "${tableName}" (restored is_deleted=0).`
  };
}

export function updateConfigSetting(db, key, value, description) {
  const result = setConfig(db, key, value, description);
  return {
    success: true,
    action: 'SET_CONFIG',
    key,
    value: String(value),
    changeDetails: result,
    confirmationMessage: `⚙️ Config "${key}" set to "${value}" (${result.action}).`
  };
}
