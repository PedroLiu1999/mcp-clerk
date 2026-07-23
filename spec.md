# Specification: MCP Clerk Database Manager

## Problem Statement

AI Agents and developers managing relational databases require a safe, structured, and policy-compliant interface for managing database schemas, master configurations, data operations, and record lifecycle retention. Without guardrails, AI agents may run destructive DDL statements (e.g. `DROP TABLE`, `TRUNCATE`), fail to track record updates or creation timestamps, or permanently delete data without soft-deletion and recovery capabilities.

## Solution

**MCP Clerk** is a Model Context Protocol (MCP) server that acts as a database clerk for SQLite. It provides safe DDL execution with an automated SQL validation layer, automatic soft-delete and metadata column enforcement (`created_at`, `updated_at`, `is_deleted`, `date_deleted`), dynamic retention purging based on master configuration settings, full CRUD operations with record recovery, and real-time MCP resources reflecting database objects and schema design guidelines.

## User Stories

1. As an AI Agent, I want to execute safe DDL queries (`CREATE TABLE`, `CREATE VIEW`, `CREATE INDEX`) via `execute_ddl`, so that I can create database schemas and reporting views without risking accidental data loss.
2. As a Database Administrator, I want all created tables to automatically include `created_at`, `updated_at`, `is_deleted`, and `date_deleted` columns, so that record lineage, modifications, and soft-deletion states are guaranteed across the database.
3. As a System Administrator, I want destructive commands like `DROP TABLE` and `TRUNCATE` to be blocked by a backend validation layer, so that critical database tables and views cannot be accidentally erased.
4. As an AI Agent, I want access to task-based schema design guidelines (Entity, Key-Value, Audit Log, Ledger, Reporting View), so that I can design optimal database structures for different domain tasks.
5. As an Application User, I want to soft-delete records (`is_deleted = 1`) and recover them (`is_deleted = 0`) at any time before retention expiration, so that accidental deletions can be restored.
6. As a System Administrator, I want a background job function (`purge_old_records`) that dynamically reads `retention_days` from a `master_config` table (default 60 days), so that old soft-deleted records past the retention cutoff are automatically cleaned up.
7. As an AI Agent, I want to read master configuration settings (`get_configs`) and update configuration values (`set_config`), so that runtime database policies (such as retention windows) can be dynamically adjusted.
8. As a Developer, I want to query active data (`query_table`), with option flags to inspect soft-deleted records (`includeDeleted` or `onlyDeleted`), so that I can inspect data health and deletion history.
9. As an AI Agent, I want to create reporting views (`CREATE VIEW view_name AS SELECT ... WHERE is_deleted = 0`) to summarize active data and aggregates for simple reporting tasks.
10. As an AI Client, I want MCP resources (`db://objects`, `db://tables`, `db://views`, `db://config`, `db://schema-guidelines`, `db://schema/{objectName}`), so that I can discover and inspect database structures in real time.

## Implementation Decisions

### Modules & Architecture
- **MCP Server Stdio Transport**: Standard Stdio server using `@modelcontextprotocol/sdk` exposing tools and resources.
- **SQL Validation Layer**: Independent validation module (`validateAndTransformSQL`) pre-screening all incoming SQL queries before execution.
- **Clerk Business Logic Module**: Core database management routines implementing DDL execution, schema transformations, CRUD operations, record soft-deletion, restoration, and scheduled purging.
- **Database Persistence & Introspection Layer**: Built on SQLite (`better-sqlite3`), managing connections, schema reflection, and auto-initialization of the `master_config` table.

### Schema Enforcement & Auto-Transformation
Any `CREATE TABLE` query processed by the SQL Validation Layer is automatically transformed to append the following metadata columns if omitted:
- `created_at TEXT DEFAULT CURRENT_TIMESTAMP`
- `updated_at TEXT DEFAULT CURRENT_TIMESTAMP`
- `is_deleted INTEGER DEFAULT 0`
- `date_deleted TEXT DEFAULT NULL`

*Note from Prototype*: The prototype verified that column injection occurs seamlessly right before the closing parenthesis of `CREATE TABLE` statements (including `CREATE TABLE IF NOT EXISTS`).

### DDL Safety Guardrail Policy
Queries matching `DROP TABLE`, `DROP VIEW`, `DROP INDEX`, `DROP TRIGGER`, `TRUNCATE`, or generic `DROP` statements fail validation and return a structured rejection response:
```json
{
  "valid": false,
  "blocked": true,
  "forbiddenOp": "DROP TABLE",
  "reason": "❌ SQL Validation Failed: DROP TABLE operations are strictly forbidden by MCP Clerk security policy. Use soft-delete tools (soft_delete_record) to mark records as deleted (is_deleted = 1)."
}
```

### Dynamic Retention Purging
The maintenance function `purge_old_records` dynamically queries the `master_config` table for `retention_days` (default 60 days), calculates the cutoff timestamp (`datetime('now', '-' || retention_days || ' days')`), and executes:
```sql
DELETE FROM "{table}" WHERE is_deleted = 1 AND date_deleted <= datetime('now', '-' || retention_days || ' days')
```

### API Contracts (MCP Tools)
- **`execute_ddl`**: Accepts `ddlQuery` (required), `taskPattern` (optional: `entity`, `key-value`, `event-log`, `ledger`, `view-reporting`, `custom`), and `schemaDesignNotes` (optional).
- **`query_table`**: Accepts `objectName` (table or view), `whereClause`, `params`, `limit`, `offset`, `includeDeleted`, `onlyDeleted`.
- **`insert_record`**: Accepts `tableName`, `recordData`.
- **`update_record`**: Accepts `tableName`, `updates`, `whereClause`, `whereParams`. Auto-refreshes `updated_at`.
- **`soft_delete_record`**: Accepts `tableName`, `whereClause`, `whereParams`. Sets `is_deleted = 1`, `date_deleted = CURRENT_TIMESTAMP`, `updated_at = CURRENT_TIMESTAMP`.
- **`recover_record`**: Accepts `tableName`, `whereClause`, `whereParams`. Sets `is_deleted = 0`, `date_deleted = NULL`, `updated_at = CURRENT_TIMESTAMP`.
- **`purge_old_records`**: Executes retention cleanup job based on `master_config`.
- **`get_configs` / `set_config`**: Reads and updates key-value entries in `master_config`.

### API Contracts (MCP Resources)
- **`db://objects`**: JSON array of all database tables and views with types, schemas, definitions, and row metrics.
- **`db://tables`**: JSON array of user tables with record counts, active row counts, and soft-deleted row metrics.
- **`db://views`**: JSON array of reporting views with SQL definitions (`CREATE VIEW ...`) and column schemas.
- **`db://config`**: Master configuration key-value settings.
- **`db://schema-guidelines`**: Task-based schema design pattern guidelines.
- **`db://schema/{objectName}`**: Column data types, constraints, and metadata for a specific table or view.

## Testing Decisions

### Seam Strategy
- **Primary Testing Seam**: Test the execution engine at the highest seam—invoking the clerk handlers (`executeDDL`, `queryTable`, `softDeleteRecord`, `recoverRecord`, `purgeOldRecords`) against an isolated SQLite test database instance (`mcp_clerk_test.db`).
- **Validation Seam**: Unit test `validateAndTransformSQL` independently to verify forbidden `DROP`/`TRUNCATE` detection and `CREATE TABLE` column injection without database overhead.

### Test Coverage Rules
- Test external behavior and contracts rather than internal loop states.
- Verify DDL safety guardrails reject `DROP TABLE` and `TRUNCATE`.
- Verify `create_table` DDL auto-injects all 4 metadata columns (`created_at`, `updated_at`, `is_deleted`, `date_deleted`).
- Verify `query_table` filters out soft-deleted records by default and supports querying both tables and reporting views (`CREATE VIEW`).
- Verify `recover_record` restores soft-deleted rows.
- Verify `purge_old_records` purges soft-deleted rows older than `retention_days` (default 60 days).

## Out of Scope

- Multi-tenant database clustering or remote network database drivers beyond SQLite.
- Hard deletion tools for regular data management (only `purge_old_records` performs hard deletion for expired soft-deleted records).
- Altering or dropping SQLite system tables (`sqlite_master`, `sqlite_sequence`).

## Further Notes

- The prototype included an interactive CLI runner (`npm start`) featuring an **Agent Perspective & Simulation Mode** allowing developers to inspect tool descriptions, system instructions, resource payloads, and live LLM interaction traces.
- Can be visually inspected using the official MCP Inspector: `npx @modelcontextprotocol/inspector node src/server.js`.
