/**
 * SQL Validation Layer for MCP Clerk
 * Performs query inspection, guardrail validation, and schema transformation.
 */

export class SQLValidationError extends Error {
  constructor(message, query) {
    super(message);
    this.name = 'SQLValidationError';
    this.query = query;
  }
}

/**
 * Validates and transforms SQL queries against security guardrails and schema policies.
 * 
 * Rules enforced:
 * 1. FORBIDDEN: DROP TABLE, DROP VIEW, DROP INDEX, TRUNCATE.
 * 2. AUTO-TRANSFORM: Injects created_at, updated_at, is_deleted, date_deleted into CREATE TABLE DDL if omitted.
 */
export function validateAndTransformSQL(sqlQuery) {
  if (!sqlQuery || typeof sqlQuery !== 'string' || !sqlQuery.trim()) {
    throw new SQLValidationError('SQL query must be a non-empty string.', sqlQuery);
  }

  const queryTrimmed = sqlQuery.trim();

  // 1. Strict Guardrail Check: Reject DROP and TRUNCATE statements
  const forbiddenPatterns = [
    { pattern: /\bDROP\s+TABLE\b/i, name: 'DROP TABLE' },
    { pattern: /\bDROP\s+VIEW\b/i, name: 'DROP VIEW' },
    { pattern: /\bDROP\s+INDEX\b/i, name: 'DROP INDEX' },
    { pattern: /\bDROP\s+TRIGGER\b/i, name: 'DROP TRIGGER' },
    { pattern: /\bTRUNCATE\b/i, name: 'TRUNCATE' },
    { pattern: /\bDROP\b/i, name: 'DROP' }
  ];

  for (const item of forbiddenPatterns) {
    if (item.pattern.test(queryTrimmed)) {
      return {
        valid: false,
        blocked: true,
        forbiddenOp: item.name,
        reason: `❌ SQL Validation Failed: ${item.name} operations are strictly forbidden by MCP Clerk security policy to prevent permanent data loss. Use soft-delete tools (soft_delete_record) to mark records as deleted (is_deleted = 1).`,
        transformedQuery: queryTrimmed,
        metadataInjected: false
      };
    }
  }

  // 2. Auto-injection of metadata columns for CREATE TABLE statements
  let transformedQuery = queryTrimmed;
  let metadataInjected = false;

  if (/\bCREATE\s+TABLE\b/i.test(queryTrimmed)) {
    const hasCreatedAt = /\bcreated_at\b/i.test(queryTrimmed);
    const hasUpdatedAt = /\bupdated_at\b/i.test(queryTrimmed);
    const hasIsDeleted = /\bis_deleted\b/i.test(queryTrimmed);
    const hasDateDeleted = /\bdate_deleted\b/i.test(queryTrimmed);

    if (!hasCreatedAt || !hasUpdatedAt || !hasIsDeleted || !hasDateDeleted) {
      const lastParenIndex = queryTrimmed.lastIndexOf(')');
      if (lastParenIndex !== -1) {
        const extraCols = [];
        if (!hasCreatedAt) extraCols.push('created_at TEXT DEFAULT CURRENT_TIMESTAMP');
        if (!hasUpdatedAt) extraCols.push('updated_at TEXT DEFAULT CURRENT_TIMESTAMP');
        if (!hasIsDeleted) extraCols.push('is_deleted INTEGER DEFAULT 0');
        if (!hasDateDeleted) extraCols.push('date_deleted TEXT DEFAULT NULL');

        transformedQuery = queryTrimmed.slice(0, lastParenIndex) + ', ' + extraCols.join(', ') + queryTrimmed.slice(lastParenIndex);
        metadataInjected = true;
      }
    }
  }

  return {
    valid: true,
    blocked: false,
    forbiddenOp: null,
    reason: null,
    transformedQuery,
    metadataInjected
  };
}
