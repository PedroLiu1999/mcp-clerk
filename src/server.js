import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';

import { getDb, getUserTables, getUserViews, getUserObjects, getObjectInfo, getTableInfo, getAllConfigs, getConfig } from './db.js';
import { startVisualizerServer } from './visualizer.js';
import {
  executeDDL,
  purgeOldRecords,
  queryTable,
  insertRecord,
  updateRecord,
  softDeleteRecord,
  recoverRecord,
  updateConfigSetting,
  visualizeQuery,
  saveGraph,
  listGraphs,
  deleteGraph,
  SCHEMA_DESIGN_PATTERNS
} from './clerk.js';

const dbPath = process.env.MCP_DB_PATH || './mcp_clerk_prototype.db';
const db = getDb(dbPath);

const server = new Server(
  {
    name: 'mcp-clerk',
    version: '1.0.0'
  },
  {
    capabilities: {
      tools: {},
      resources: {}
    }
  }
);

// MCP Tool Definitions
const TOOLS = [
  {
    name: 'execute_ddl',
    description: `Execute safe Data Definition Language (DDL) SQL statements (e.g. CREATE TABLE, CREATE VIEW, ALTER TABLE, CREATE INDEX).

📋 AGENT SCHEMA DESIGN INSTRUCTIONS FOR DIFFERENT TASKS:
Before executing DDL to create tables or views, determine the task type and apply these design patterns:
1. Domain Entity ('entity'): For core domain objects (Users, Products, Orders). Use autoincrement primary key, descriptive text/numeric columns, and foreign key relationships.
2. Key-Value / Cache Store ('key-value'): For fast key lookup tables. Use primary key text 'key', text 'value', optional 'expires_at'.
3. Audit / Event Log ('event-log'): For append-only log streams. Use 'event_type' TEXT, 'actor_id' TEXT, 'payload' JSON.
4. Financial Ledger ('ledger'): For double-entry numerical accounting. Use 'account_id' TEXT, 'amount' REAL, 'currency' TEXT, 'entry_type' ('credit'/'debit').
5. Reporting View ('view-reporting'): For simple reporting & metric aggregation. Use 'CREATE VIEW view_name AS SELECT ... WHERE is_deleted = 0'.

🤖 AGENT SAFETY INSTRUCTION & SQL VALIDATION LAYER:
- You MUST NOT generate or execute DROP (DROP TABLE, DROP VIEW, DROP INDEX, DROP TRIGGER) or TRUNCATE queries under any circumstances.
- An automated backend SQL Validation Layer inspects all queries prior to execution. Any query containing DROP or TRUNCATE will fail validation and be rejected.
- Use soft-delete tools (soft_delete_record) to mark records as deleted (is_deleted = 1) instead of dropping tables or truncating data.

⚠️ AUTOMATIC SCHEMA TRANSFORMATIONS:
- Any CREATE TABLE DDL will automatically have metadata & soft-deletion columns (created_at, updated_at, is_deleted, date_deleted) appended by the SQL validation layer if omitted.`,
    inputSchema: {
      type: 'object',
      properties: {
        ddlQuery: {
          type: 'string',
          description: 'DDL SQL query string to execute (e.g., "CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, price REAL)")'
        },
        taskPattern: {
          type: 'string',
          enum: ['entity', 'key-value', 'event-log', 'ledger', 'view-reporting', 'custom'],
          description: 'Optional task design pattern reference (entity, key-value, event-log, ledger, view-reporting, custom)'
        },
        schemaDesignNotes: {
          type: 'string',
          description: 'Optional rationale detailing how the schema design was tailored for the task'
        }
      },
      required: ['ddlQuery']
    }
  },
  {
    name: 'purge_old_records',
    description: `Scheduled maintenance job function: Purges soft-deleted records older than the retention period (in days) configured in the master_config table (default 60 days ago). Automatically checks all user tables and hard-deletes expired records.`,
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_configs',
    description: `Read all system configurations or a specific setting from the master_config table.`,
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Optional specific config key to retrieve (e.g. "retention_days"). If omitted, returns all configs.'
        }
      }
    }
  },
  {
    name: 'set_config',
    description: `Add or update runtime configuration settings in the master_config table (e.g., updating retention_days for scheduled record purging).`,
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Configuration key name'
        },
        value: {
          type: 'string',
          description: 'Configuration value'
        },
        description: {
          type: 'string',
          description: 'Optional description of what this configuration controls'
        }
      },
      required: ['key', 'value']
    }
  },
  {
    name: 'query_table',
    description: `Query records from a table. By default, soft-deleted records (is_deleted = 1) are excluded from query results unless includeDeleted or onlyDeleted is set.`,
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string', description: 'Target table name' },
        whereClause: { type: 'string', description: 'Optional SQL filter clause (e.g., "status = \'active\' AND price > 10")' },
        params: { type: 'array', items: {}, description: 'Parameters for binding into whereClause' },
        limit: { type: 'integer', default: 100, description: 'Max rows to return' },
        offset: { type: 'integer', default: 0, description: 'Offset for pagination' },
        includeDeleted: { type: 'boolean', default: false, description: 'If true, includes soft-deleted records' },
        onlyDeleted: { type: 'boolean', default: false, description: 'If true, returns ONLY soft-deleted records for inspection/recovery' }
      },
      required: ['tableName']
    }
  },
  {
    name: 'insert_record',
    description: `Insert a new row into a table. Automatically sets default fields (is_deleted = 0).`,
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string', description: 'Target table name' },
        recordData: { type: 'object', description: 'Key-value mapping of column values to insert' }
      },
      required: ['tableName', 'recordData']
    }
  },
  {
    name: 'update_record',
    description: `Update non-deleted records in a table matching a filter condition.`,
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string', description: 'Target table name' },
        updates: { type: 'object', description: 'Key-value mapping of column values to update' },
        whereClause: { type: 'string', description: 'SQL filter condition (e.g., "id = ?")' },
        whereParams: { type: 'array', items: {}, description: 'Parameters bound to whereClause' }
      },
      required: ['tableName', 'updates', 'whereClause']
    }
  },
  {
    name: 'soft_delete_record',
    description: `Mark record(s) as soft-deleted (setting is_deleted = 1 and date_deleted = CURRENT_TIMESTAMP). Records are preserved for recovery until the scheduled retention purge runs.`,
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string', description: 'Target table name' },
        whereClause: { type: 'string', description: 'SQL filter condition identifying records to mark deleted (e.g., "id = ?")' },
        whereParams: { type: 'array', items: {}, description: 'Parameters bound to whereClause' }
      },
      required: ['tableName', 'whereClause']
    }
  },
  {
    name: 'recover_record',
    description: `Recover soft-deleted record(s) back to active status (restoring is_deleted = 0 and date_deleted = NULL).`,
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string', description: 'Target table name' },
        whereClause: { type: 'string', description: 'SQL filter condition identifying records to restore' },
        whereParams: { type: 'array', items: {}, description: 'Parameters bound to whereClause' }
      },
      required: ['tableName', 'whereClause']
    }
  },
  {
    name: 'visualize_query',
    description: `Execute a SELECT SQL query and generate an interactive web-viewable graph visualization (network graph or chart).`,
    inputSchema: {
      type: 'object',
      properties: {
        sqlQuery: { type: 'string', description: 'SQL SELECT query string to execute and visualize' },
        title: { type: 'string', description: 'Title of the visualization' },
        chartType: { type: 'string', enum: ['network', 'bar', 'line', 'pie', 'scatter', 'auto'], description: 'Chart visual type (defaults to auto-infer)' },
        config: { type: 'object', description: 'Optional column mapping configuration (sourceColumn, targetColumn, labelColumn, valueColumn)' },
        slug: { type: 'string', description: 'Optional custom slug to save/update visualization under' }
      },
      required: ['sqlQuery']
    }
  },
  {
    name: 'save_graph',
    description: `Save or update a reusable graph definition recipe (SQL query + chart type + configuration).`,
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Unique slug identifier (e.g., "active_users_network")' },
        title: { type: 'string', description: 'Title of graph' },
        sqlQuery: { type: 'string', description: 'SQL query string' },
        chartType: { type: 'string', enum: ['network', 'bar', 'line', 'pie', 'scatter'], description: 'Chart type' },
        config: { type: 'object', description: 'Visual mapping options' }
      },
      required: ['slug', 'title', 'sqlQuery', 'chartType']
    }
  },
  {
    name: 'list_graphs',
    description: `List all active saved graph visualization definitions with live HTTP URLs.`,
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'delete_graph',
    description: `Soft-delete a saved graph definition by slug or ID.`,
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Slug or ID of graph definition to delete' }
      },
      required: ['slug']
    }
  }
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result;
    switch (name) {
      case 'execute_ddl':
        result = executeDDL(db, args.ddlQuery, args);
        break;

      case 'purge_old_records':
        result = purgeOldRecords(db);
        break;

      case 'get_configs':
        if (args?.key) {
          result = { success: true, config: getConfig(db, args.key) };
        } else {
          result = { success: true, configs: getAllConfigs(db) };
        }
        break;

      case 'set_config':
        result = updateConfigSetting(db, args.key, args.value, args.description);
        break;

      case 'query_table':
        result = queryTable(db, args.tableName, args);
        break;

      case 'insert_record':
        result = insertRecord(db, args.tableName, args.recordData);
        break;

      case 'update_record':
        result = updateRecord(db, args.tableName, args.updates, args.whereClause, args.whereParams || []);
        break;

      case 'soft_delete_record':
        result = softDeleteRecord(db, args.tableName, args.whereClause, args.whereParams || []);
        break;

      case 'recover_record':
        result = recoverRecord(db, args.tableName, args.whereClause, args.whereParams || []);
        break;

      case 'visualize_query':
        result = visualizeQuery(db, {
          sqlQuery: args.sqlQuery,
          title: args.title,
          chartType: args.chartType,
          config: args.config,
          slug: args.slug
        });
        break;

      case 'save_graph':
        result = saveGraph(db, {
          slug: args.slug,
          title: args.title,
          sqlQuery: args.sqlQuery,
          chartType: args.chartType,
          config: args.config
        });
        break;

      case 'list_graphs':
        result = listGraphs(db);
        break;

      case 'delete_graph':
        result = deleteGraph(db, args.slug);
        break;

      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    const content = [
      {
        type: 'text',
        text: JSON.stringify(result, null, 2)
      }
    ];

    if (result.htmlContent && result.resourceUri) {
      content.push({
        type: 'resource',
        resource: {
          uri: result.resourceUri,
          mimeType: 'text/html',
          text: result.htmlContent
        }
      });
    }

    return { content };
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: false,
            error: error.message,
            confirmationMessage: `❌ Tool execution failed: ${error.message}`
          }, null, 2)
        }
      ]
    };
  }
});

import { listGraphDefinitions, getGraphDefinition } from './db.js';
import { generateVisualizerHtml } from './visualizer.js';

// MCP Resources
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const objects = getUserObjects(db);
  const graphs = listGraphDefinitions(db);

  const resources = [
    {
      uri: 'db://objects',
      name: 'All Database Objects Summary (Tables & Views)',
      description: 'Lists all database objects (tables and views) in the database with types, schemas, and metrics.',
      mimeType: 'application/json'
    },
    {
      uri: 'db://tables',
      name: 'Database Tables Summary',
      description: 'Lists all user tables in the database with record counts and soft deletion metrics.',
      mimeType: 'application/json'
    },
    {
      uri: 'db://views',
      name: 'Database Reporting Views Summary',
      description: 'Lists all reporting views in the database with their SQL definitions and column schemas.',
      mimeType: 'application/json'
    },
    {
      uri: 'db://config',
      name: 'Master Configurations',
      description: 'Surfaces key-value master configurations stored in master_config table.',
      mimeType: 'application/json'
    },
    {
      uri: 'db://schema-guidelines',
      name: 'Schema Design Guidelines',
      description: 'Design patterns and column recommendations for common database domain tasks (Key-Value, Domain Entity, Event Log, Financial Ledger, Reporting View).',
      mimeType: 'application/json'
    }
  ];

  for (const obj of objects) {
    resources.push({
      uri: `db://schema/${obj.name}`,
      name: `${obj.type === 'view' ? 'View' : 'Table'} Schema: ${obj.name}`,
      description: `Schema definition, columns, and metadata for ${obj.type} "${obj.name}".`,
      mimeType: 'application/json'
    });
  }

  for (const g of graphs) {
    resources.push({
      uri: `ui://viz/${g.slug}`,
      name: `Graph Visualization App: ${g.title}`,
      description: `Interactive ${g.chart_type.toUpperCase()} graph app frame for "${g.title}".`,
      mimeType: 'text/html'
    });
  }

  return { resources };
});

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: [
    {
      uriTemplate: 'db://schema/{objectName}',
      name: 'Database Object Schema Template',
      description: 'Fetch column specifications, data types, foreign keys, and indexes for any database table or view by name.',
      mimeType: 'application/json'
    },
    {
      uriTemplate: 'ui://viz/{slug}',
      name: 'Interactive Graph Visualization App UI Template',
      description: 'Fetch live interactive HTML graph visualization app frame by slug.',
      mimeType: 'text/html'
    }
  ]
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;

  if (uri.startsWith('ui://viz/') || uri.startsWith('db://viz/')) {
    const slug = uri.replace(/^ui:\/\/viz\//, '').replace(/^db:\/\/viz\//, '');
    const graphDef = getGraphDefinition(db, slug);
    if (!graphDef) {
      throw new Error(`Graph visualization app "${slug}" not found.`);
    }

    const rows = db.prepare(graphDef.sql_query).all();
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    const html = generateVisualizerHtml({
      definition: graphDef,
      rows,
      columns
    });

    return {
      contents: [
        {
          uri,
          mimeType: 'text/html',
          text: html
        }
      ]
    };
  }

  if (uri === 'db://objects') {
    const objects = getUserObjects(db);
    const summary = objects.map(o => getObjectInfo(db, o.name));
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2)
        }
      ]
    };
  }

  if (uri === 'db://tables') {
    const tables = getUserTables(db);
    const summary = tables.map(t => getTableInfo(db, t));
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2)
        }
      ]
    };
  }

  if (uri === 'db://views') {
    const views = getUserViews(db);
    const summary = views.map(v => getObjectInfo(db, v.name));
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2)
        }
      ]
    };
  }

  if (uri === 'db://config') {
    const configs = getAllConfigs(db);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(configs, null, 2)
        }
      ]
    };
  }

  if (uri === 'db://schema-guidelines') {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(SCHEMA_DESIGN_PATTERNS, null, 2)
        }
      ]
    };
  }

  if (uri.startsWith('db://schema/')) {
    const objectName = uri.replace('db://schema/', '');
    const info = getObjectInfo(db, objectName);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(info, null, 2)
        }
      ]
    };
  }

  throw new Error(`Resource not found: ${uri}`);
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('MCP Clerk Database Server running on stdio');
}

main().catch((err) => {
  console.error('Fatal error in MCP Clerk:', err);
  process.exit(1);
});
