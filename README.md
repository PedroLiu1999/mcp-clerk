# MCP Clerk: Database Manager Server

[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](https://opensource.org/licenses/ISC)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org)

**MCP Clerk** is a Model Context Protocol (MCP) server designed to safely manage relational databases (SQLite) for AI Agents (e.g. Claude Desktop, Cursor, Gemini, ChatGPT). It provides safe Data Definition Language (DDL) execution, an automated SQL validation layer, automatic metadata column injection (`created_at`, `updated_at`, `is_deleted`, `date_deleted`), dynamic master-config retention purging, full CRUD operations with soft-delete recovery, and real-time MCP resources.

---

## 📑 Table of Contents

- [Key Architecture & Features](#-key-architecture--features)
- [Safety & Validation Layer](#-safety--validation-layer)
- [MCP Tools Reference](#-mcp-tools-reference)
- [MCP Resources Reference](#-mcp-resources-reference)
- [Schema Design Guidelines for Tasks](#-schema-design-guidelines-for-tasks)
- [Getting Started & Operations](#-getting-started--operations)
- [Testing & Verification](#-testing--verification)

---

## 🏛️ Key Architecture & Features

```mermaid
graph TD
    A[AI Client / LLM Agent] -->|JSON-RPC Tools & Resources| B(MCP Clerk Server: src/server.js)
    B --> C[SQL Validation Layer: src/validator.js]
    C -->|Guardrail Validation & Transformations| D[Clerk Logic: src/clerk.js]
    D --> E[Database Layer: src/db.js]
    E --> F[(SQLite Database: mcp_clerk.db)]
```

1. **Clean Separation of Concerns**:
   - **Schema & DDL Management**: Handled via `execute_ddl` with embedded task guidelines and automatic metadata column injection.
   - **Data & Record Management**: `query_table`, `insert_record`, `update_record`, `soft_delete_record`, and `recover_record`.
   - **Master Configuration & Retention Purging**: Managed via `master_config` table and `purge_old_records`.
2. **Mandatory Metadata & Soft Deletion**:
   Every table created via `execute_ddl` is automatically transformed to include:
   - `created_at TEXT DEFAULT CURRENT_TIMESTAMP` (Timestamp of row creation)
   - `updated_at TEXT DEFAULT CURRENT_TIMESTAMP` (Auto-refreshed on updates, soft-deletes, and recoveries)
   - `is_deleted INTEGER DEFAULT 0` (Soft-delete status flag)
   - `date_deleted TEXT DEFAULT NULL` (Timestamp when soft-deletion occurred)
3. **Dynamic Retention Purging**:
   - Soft-deleted records are preserved until a retention cutoff is reached.
   - Maintenance function `purge_old_records` dynamically reads `retention_days` from `master_config` (default 60 days) and cleans up expired records across all tables.

---

## 🛡️ Safety & Validation Layer

The SQL Validation Layer (`src/validator.js`) pre-screens all queries prior to execution:

- ❌ **Forbidden Operations**: Any query containing `DROP TABLE`, `DROP VIEW`, `DROP INDEX`, `DROP TRIGGER`, or `TRUNCATE` is **strictly rejected** with an explicit error response directing the agent to use soft-deletion tools instead.
- ⚙️ **Automatic Transformations**: If a `CREATE TABLE` query omits any of the mandatory metadata columns (`created_at`, `updated_at`, `is_deleted`, `date_deleted`), the validation layer automatically injects them before execution.

---

## 🛠️ MCP Tools Reference

### 1. `execute_ddl`
Executes safe DDL SQL queries (`CREATE TABLE`, `CREATE VIEW`, `ALTER TABLE`, `CREATE INDEX`).

- **Inputs**:
  - `ddlQuery` (string, required): DDL SQL statement.
  - `taskPattern` (string, optional): Task pattern template (`entity`, `key-value`, `event-log`, `ledger`, `view-reporting`, `custom`).
  - `schemaDesignNotes` (string, optional): Notes on schema design rationale.
- **Example Call**:
  ```json
  {
    "name": "execute_ddl",
    "arguments": {
      "ddlQuery": "CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, price REAL)",
      "taskPattern": "entity"
    }
  }
  ```

### 2. `query_table`
Reads records from a database table or reporting view. By default, excludes soft-deleted records (`is_deleted = 0`).

- **Inputs**:
  - `objectName` (string, required): Name of target table or view.
  - `whereClause` (string, optional): SQL filter expression (e.g. `"price > ? AND category = ?"`).
  - `params` (array, optional): Parameters bound to `whereClause`.
  - `limit` (integer, default 100): Page size.
  - `offset` (integer, default 0): Page offset.
  - `includeDeleted` (boolean, default false): Include soft-deleted rows.
  - `onlyDeleted` (boolean, default false): Return only soft-deleted rows.
- **Example Call**:
  ```json
  {
    "name": "query_table",
    "arguments": {
      "tableName": "vw_active_products",
      "whereClause": "price < ?",
      "params": [500]
    }
  }
  ```

### 3. `insert_record`
Inserts a new row into a target table. Automatically sets `is_deleted = 0`.

- **Inputs**: `tableName` (string, required), `recordData` (object, required).

### 4. `update_record`
Updates non-deleted records matching a filter condition. Automatically refreshes `updated_at` timestamp.

- **Inputs**: `tableName` (string, required), `updates` (object, required), `whereClause` (string, required), `whereParams` (array, optional).

### 5. `soft_delete_record`
Marks record(s) as soft-deleted (`is_deleted = 1`, `date_deleted = CURRENT_TIMESTAMP`, `updated_at = CURRENT_TIMESTAMP`).

- **Inputs**: `tableName` (string, required), `whereClause` (string, required), `whereParams` (array, optional).

### 6. `recover_record`
Restores soft-deleted record(s) back to active status (`is_deleted = 0`, `date_deleted = NULL`, `updated_at = CURRENT_TIMESTAMP`).

- **Inputs**: `tableName` (string, required), `whereClause` (string, required), `whereParams` (array, optional).

### 7. `purge_old_records`
Scheduled job function: Reads `retention_days` from `master_config` and hard-deletes soft-deleted records older than the retention threshold across all user tables.

- **Inputs**: None.

### 8. `get_configs` & `set_config`
Inspect or update runtime configuration entries in `master_config` (e.g. changing `retention_days` from 60 to 90).

### 9. `visualize_query`
Executes an ad-hoc SQL SELECT query and renders a live, interactive web visualization (network graph or chart).

- **Inputs**: `sqlQuery` (string, required), `title` (string, optional), `chartType` (`'network'`, `'bar'`, `'line'`, `'pie'`, `'scatter'`, `'auto'`, optional), `config` (object, optional), `slug` (string, optional).
- **Output**: HTTP URL (`http://localhost:3333/viz/:slug`) and MCP resource URI (`db://viz/:slug`).

### 10. `save_graph` & `list_graphs` & `delete_graph`
Save, list, or soft-delete dynamic graph visualization recipes (`GraphDefinition`).

---

## 📡 MCP Resources Reference

The MCP Server exposes real-time resources for AI Agents:

| Resource URI | Description | MIME Type |
| :--- | :--- | :--- |
| **`db://objects`** | Lists all database objects (tables and views) with schemas & row metrics | `application/json` |
| **`db://tables`** | Summary of user tables, total rows, active rows, and soft-deleted rows | `application/json` |
| **`db://views`** | Summary of reporting views, SQL definitions (`CREATE VIEW ...`), and column types | `application/json` |
| **`db://config`** | Key-value configuration entries stored in `master_config` | `application/json` |
| **`db://schema-guidelines`** | Task-based schema design pattern guidelines for AI Agents | `application/json` |
| **`db://schema/{objectName}`** | Detailed column definitions and constraints for any target table or view | `application/json` |

---

## 💡 Schema Design Guidelines for Tasks

MCP Clerk provides standard design patterns for common domain tasks:

1. **Domain Entity (`entity`)**: For core objects (Users, Products, Tasks). Use autoincrement primary keys, descriptive attributes, and foreign key relationships.
2. **Key-Value Store (`key-value`)**: For lookup/caches. Primary key text `key`, text `value`, optional `expires_at`.
3. **Audit / Event Log (`event-log`)**: For append-only audit streams. `event_type` TEXT, `actor_id` TEXT, `payload` JSON.
4. **Financial Ledger (`ledger`)**: For double-entry numerical accounting. `account_id` TEXT, `amount` REAL, `currency` TEXT, `entry_type` ('credit'/'debit').
5. **Reporting View (`view-reporting`)**: For simple reporting & metric aggregation. Use `CREATE VIEW view_name AS SELECT ... WHERE is_deleted = 0`.

---

## 🚀 Getting Started & Operations

### Prerequisites
- Node.js >= 18.0.0
- npm or yarn

### Installation
```bash
git clone https://github.com/PedroLiu1999/mcp-clerk.git
cd mcp-clerk
npm install
```

### Running the MCP Server
Start the stdio MCP server for production:
```bash
npm start
```

### Connecting to AI Clients

#### Claude Desktop / Cursor Settings (`mcpServers`)
Add the server configuration to your MCP settings file:

```json
{
  "mcpServers": {
    "mcp-clerk": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-clerk/src/server.js"],
      "env": {
        "MCP_DB_PATH": "/absolute/path/to/mcp-clerk/mcp_clerk.db"
      }
    }
  }
}
```

#### Visual MCP Inspector
Test tool calls and inspect resources visually in your browser using the official MCP Inspector:
```bash
npx @modelcontextprotocol/inspector node src/server.js
```

---

## 🧪 Testing & Verification

Run the automated test suite to verify SQL validation layer rules, auto-column injection, DDL guardrails, CRUD, soft-deletion, recovery, retention purging, and resource reflection:

```bash
npm test
```

Expected output:
```text
🧪 Running MCP Clerk Prototype Verification Test Suite...

1️⃣ Checking Master Config Initialization...
   ✅ Master config initialized with retention_days = 60

2️⃣ Testing DDL Table Creation & Automatic Metadata Columns (created_at, updated_at, is_deleted, date_deleted)...
   ✅ Table "users" created via executeDDL with auto-injected metadata columns (created_at, updated_at, is_deleted, date_deleted).

3️⃣ Testing SQL Validation Layer & Guardrails (Forbid DROP & TRUNCATE)...
   ✅ "DROP TABLE users;" correctly BLOCKED by SQL Validation Layer.
   ✅ "TRUNCATE TABLE users;" correctly BLOCKED by SQL Validation Layer.
   ✅ Valid DDL "CREATE INDEX" executed successfully.
   ✅ Valid DDL "CREATE VIEW vw_active_users" executed successfully.

4️⃣ Testing Insert, Query, Soft Delete, and Recovery...
   ✅ Inserted 3 test records (alice, bob, charlie).
   ✅ Successfully queried reporting view "vw_active_users".
   🗑️ Soft deleting "bob"...
   ✅ Reporting view "vw_active_users" correctly filtered out soft-deleted bob.
   ♻️ Recovering "bob"...
   ✅ Recovered "bob" successfully.

5️⃣ Testing Config Update & Scheduled Old Record Purging Job...
   🧹 Executing purge_old_records job (retention: 60 days)...
   ✅ 🧹 Purged 1 soft-deleted record(s) older than 60 days across 1 table(s).
   ✅ Purge job verified.

6️⃣ Verifying Database Objects & Views Resource Reflection...
   ✅ Database objects & reporting views resource reflection verified.

🎉 ALL VERIFICATION TESTS PASSED SUCCESSFULLY!
```

---

## 📜 License

ISC License. See [LICENSE](LICENSE) for details.
