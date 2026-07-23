import readline from 'readline';
import { getDb, getUserTables, getUserViews, getUserObjects, getObjectInfo, getTableInfo, getAllConfigs, getConfig } from './db.js';
import {
  executeDDL,
  purgeOldRecords,
  queryTable,
  insertRecord,
  updateRecord,
  softDeleteRecord,
  recoverRecord,
  updateConfigSetting,
  SCHEMA_DESIGN_PATTERNS
} from './clerk.js';

const DB_PATH = './mcp_clerk_prototype.db';
const db = getDb(DB_PATH);

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function prompt(query) {
  return new Promise((resolve) => rl.question(query, resolve));
}

function renderBanner() {
  console.clear();
  console.log('========================================================================');
  console.log('                 🏛️  MCP CLERK DATABASE MANAGER PROTOTYPE                 ');
  console.log('========================================================================');
  console.log('  Rules & Policy Enforced:');
  console.log('   • Soft Delete Enforcement: auto-injects is_deleted & date_deleted');
  console.log('   • DDL Safety Guardrails: DROP TABLE and TRUNCATE strictly forbidden');
  console.log('   • View Creation Support: CREATE VIEW enabled for simple reporting');
  console.log('   • Master Config Retention Purge: scheduled job cleans up old records');
  console.log('========================================================================\n');
}

function displayCurrentState() {
  console.log('📊 CURRENT DATABASE STATE & RESOURCES:');
  console.log('------------------------------------------------------------------------');

  // Master Configs
  const configs = getAllConfigs(db);
  console.log('⚙️ Master Configuration (master_config):');
  configs.forEach(c => {
    console.log(`   • ${c.key.padEnd(20)} = ${c.value.padEnd(10)} (${c.description || ''})`);
  });

  // User Database Objects (Tables & Views)
  const objects = getUserObjects(db);
  console.log('\n🗄️ Database Objects (db://objects):');
  if (objects.length === 0) {
    console.log('   (No user tables or views created yet. Use option 2 to create objects via DDL)');
  } else {
    objects.forEach(obj => {
      const info = getObjectInfo(db, obj.name);
      if (info.type === 'view') {
        console.log(`   • View: "${info.objectName}" (db://views)`);
        console.log(`     - Columns: [${info.columns.map(c => `${c.name}:${c.type}`).join(', ')}]`);
        console.log(`     - Total View Records: ${info.totalRecords}`);
        console.log(`     - SQL Definition: ${info.sqlDefinition}`);
      } else {
        console.log(`   • Table: "${info.objectName}" (db://tables)`);
        console.log(`     - Columns: [${info.columns.map(c => `${c.name}:${c.type}`).join(', ')}]`);
        console.log(`     - Total Records: ${info.totalRecords} | Active: ${info.activeRecords} | Soft-Deleted: ${info.deletedRecords}`);
      }
    });
  }
  console.log('------------------------------------------------------------------------\n');
}

async function menuSeedDemo() {
  console.log('\n🚀 Running Full Demo Setup via executeDDL...');
  
  // 1. Create Products Table via DDL
  executeDDL(db, 'CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, category TEXT NOT NULL, price REAL NOT NULL, stock INTEGER DEFAULT 0)');

  // 2. Insert Records
  insertRecord(db, 'products', { title: 'MacBook Pro 16"', category: 'Electronics', price: 2499.00, stock: 15 });
  insertRecord(db, 'products', { title: 'Wireless Mouse', category: 'Electronics', price: 29.99, stock: 100 });
  insertRecord(db, 'products', { title: 'Ergonomic Desk Chair', category: 'Furniture', price: 349.50, stock: 8 });
  insertRecord(db, 'products', { title: 'Vintage Lamp', category: 'Furniture', price: 85.00, stock: 2 });

  // 3. Soft Delete Vintage Lamp
  softDeleteRecord(db, 'products', 'title = ?', ['Vintage Lamp']);

  // 4. Soft Delete an old product and backdate date_deleted to 75 days ago (older than 60 days)
  insertRecord(db, 'products', { title: 'Discontinued Cable', category: 'Electronics', price: 5.00, stock: 0 });
  softDeleteRecord(db, 'products', 'title = ?', ['Discontinued Cable']);
  db.prepare("UPDATE products SET date_deleted = datetime('now', '-75 days') WHERE title = 'Discontinued Cable'").run();

  // 5. Create Reporting View for active products
  executeDDL(db, 'CREATE VIEW IF NOT EXISTS vw_active_products AS SELECT id, title, category, price, stock FROM products WHERE is_deleted = 0');

  console.log('✅ Demo database seeded via executeDDL with table, active items, soft-deleted items, and a reporting view (vw_active_products)!');
  await prompt('\nPress ENTER to return to menu...');
}

async function menuExecuteDDL() {
  console.log('\n🔨 EXECUTE DDL QUERY & SCHEMA MANAGEMENT');
  console.log('------------------------------------------------------------------------');
  console.log('💡 Schema Design Guidelines for Tasks:');
  Object.entries(SCHEMA_DESIGN_PATTERNS).forEach(([key, pat]) => {
    console.log(`  • [${key.padEnd(14)}] ${pat.name}`);
    if (pat.recommendedColumns) {
      console.log(`    Recommended Columns: ${pat.recommendedColumns.join(', ')}`);
    } else if (pat.exampleQuery) {
      console.log(`    Example Query:       ${pat.exampleQuery}`);
    }
  });
  console.log('\n⚠️ Rules: DROP TABLE, DROP INDEX, and TRUNCATE are strictly forbidden.');
  console.log('   CREATE TABLE automatically auto-injects created_at, updated_at, is_deleted, date_deleted.');
  console.log('------------------------------------------------------------------------\n');

  const query = (await prompt('Enter DDL Query (or press ENTER to cancel): ')).trim();
  if (!query) return;

  try {
    const result = executeDDL(db, query);
    if (result.blocked) {
      console.log(`\n${result.confirmationMessage}`);
      console.log(`Reason: ${result.error}`);
    } else {
      console.log(`\n${result.confirmationMessage}`);
      console.log(`Executed SQL: ${result.sqlExecuted}`);
    }
  } catch (err) {
    console.log(`❌ DDL Error: ${err.message}`);
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuQueryTable() {
  const tables = getUserTables(db);
  if (tables.length === 0) {
    console.log('\nNo tables exist.');
    await prompt('Press ENTER to continue...');
    return;
  }

  console.log(`\nAvailable tables: ${tables.join(', ')}`);
  const tableName = (await prompt('Enter table to query: ')).trim();
  const filterType = (await prompt('Query filter mode (1 = Active Records Only, 2 = Include Soft-Deleted, 3 = Soft-Deleted Only) [default 1]: ')).trim();

  let includeDeleted = false;
  let onlyDeleted = false;

  if (filterType === '2') includeDeleted = true;
  if (filterType === '3') onlyDeleted = true;

  try {
    const res = queryTable(db, tableName, { includeDeleted, onlyDeleted });
    console.log(`\n${res.confirmationMessage}`);
    console.table(res.data);
  } catch (err) {
    console.log(`❌ Query Error: ${err.message}`);
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuSoftDelete() {
  const tables = getUserTables(db);
  if (tables.length === 0) {
    console.log('\nNo tables exist.');
    await prompt('Press ENTER to continue...');
    return;
  }

  console.log(`\nAvailable tables: ${tables.join(', ')}`);
  const tableName = (await prompt('Enter table name: ')).trim();
  const whereClause = (await prompt('Enter WHERE condition identifying record(s) to soft-delete (e.g. "id = 1" or "title = \'Item\'"): ')).trim();

  try {
    const res = softDeleteRecord(db, tableName, whereClause);
    console.log(`\n${res.confirmationMessage}`);
  } catch (err) {
    console.log(`❌ Soft Delete Error: ${err.message}`);
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuRecoverRecord() {
  const tables = getUserTables(db);
  if (tables.length === 0) {
    console.log('\nNo tables exist.');
    await prompt('Press ENTER to continue...');
    return;
  }

  console.log(`\nAvailable tables: ${tables.join(', ')}`);
  const tableName = (await prompt('Enter table name: ')).trim();
  const whereClause = (await prompt('Enter WHERE condition identifying record(s) to recover (e.g. "id = 1"): ')).trim();

  try {
    const res = recoverRecord(db, tableName, whereClause);
    console.log(`\n${res.confirmationMessage}`);
  } catch (err) {
    console.log(`❌ Recovery Error: ${err.message}`);
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuMasterConfig() {
  console.log('\n⚙️ MASTER CONFIGURATION MANAGEMENT');
  const configs = getAllConfigs(db);
  console.table(configs);

  const action = (await prompt('Action (1 = Set Config, 2 = Back): ')).trim();
  if (action === '1') {
    const key = (await prompt('Config Key (e.g., "retention_days"): ')).trim();
    const val = (await prompt('Config Value (e.g., "60" or "90"): ')).trim();
    const desc = (await prompt('Description (optional): ')).trim();

    try {
      const res = updateConfigSetting(db, key, val, desc);
      console.log(`\n${res.confirmationMessage}`);
    } catch (err) {
      console.log(`❌ Config Error: ${err.message}`);
    }
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuPurgeRecords() {
  console.log('\n🧹 EXECUTING SCHEDULED PURGE JOB');
  const retention = getConfig(db, 'retention_days');
  console.log(`Reading master_config setting: retention_days = ${retention ? retention.value : 60} days.`);

  try {
    const res = purgeOldRecords(db);
    console.log(`\n${res.confirmationMessage}`);
    if (res.perTableSummary.length > 0) {
      console.table(res.perTableSummary);
    }
  } catch (err) {
    console.log(`❌ Purge Job Error: ${err.message}`);
  }
  await prompt('\nPress ENTER to continue...');
}

async function menuAgentSimulator() {
  console.clear();
  console.log('========================================================================');
  console.log('               🤖 AGENT PERSPECTIVE & TOOL DISCOVERY VIEW               ');
  console.log('========================================================================\n');

  console.log('1️⃣ TOOLS & INSTRUCTIONS SURFACED TO THE AGENT (ListTools):');
  console.log('------------------------------------------------------------------------');
  console.log('• Tool: "execute_ddl"');
  console.log('  Description: Execute safe DDL (CREATE TABLE, CREATE VIEW, ALTER TABLE, CREATE INDEX).');
  console.log('  Agent Instructions: You MUST NOT execute DROP or TRUNCATE. An automated SQL Validation Layer pre-screens queries.');
  console.log('  Schema Transformations: Auto-injects created_at, updated_at, is_deleted, date_deleted.');

  console.log('\n• Tool: "query_table"');
  console.log('  Description: Read records from tables/views. Filters out is_deleted=1 by default.');

  console.log('\n• Tool: "soft_delete_record" & "recover_record"');
  console.log('  Description: Mark is_deleted=1 or restore is_deleted=0 with timestamp tracking.');

  console.log('\n• Tool: "purge_old_records"');
  console.log('  Description: Scheduled job hard-deleting soft-deleted records older than master_config retention_days.');

  console.log('\n2️⃣ MCP RESOURCES SURFACED TO THE AGENT (ListResources):');
  console.log('------------------------------------------------------------------------');
  const objects = getUserObjects(db);
  console.log('• db://objects -> Summary of all database objects (tables & views)');
  console.log('• db://tables -> Summary of all tables & soft deletion metrics');
  console.log('• db://views  -> Summary of all reporting views & SQL definitions');
  console.log('• db://config -> Live key-value master configurations');
  console.log('• db://schema-guidelines -> Schema design guidelines for tasks');
  objects.forEach(o => console.log(`• db://schema/${o.name} -> Schema definition for ${o.type} "${o.name}"`));

  console.log('\n------------------------------------------------------------------------');
  const runSim = (await prompt('Run live simulated Agent interaction trace? (y/n) [default y]: ')).trim().toLowerCase();

  if (runSim !== 'n') {
    console.log('\n🤖 SIMULATING AGENT INTERACTION TRACE:');
    console.log('------------------------------------------------------------------------');

    console.log('1. [Agent Reads Resource] -> db://schema-guidelines');
    console.log('   Response: Loaded Key-Value, Entity, Event-Log, Ledger, View-Reporting patterns.\n');

    console.log('2. [Agent Calls Tool] -> execute_ddl({"ddlQuery": "CREATE TABLE IF NOT EXISTS sim_agent_tasks (task_name TEXT NOT NULL, priority INTEGER)"})');
    const ddlRes = executeDDL(db, 'CREATE TABLE IF NOT EXISTS sim_agent_tasks (task_name TEXT NOT NULL, priority INTEGER)');
    console.log(`   Response: ${JSON.stringify(ddlRes, null, 2)}\n`);

    console.log('3. [Agent Calls Tool] -> insert_record({"tableName": "sim_agent_tasks", "recordData": {"task_name": "Review DB Schema", "priority": 1}})');
    const insRes = insertRecord(db, 'sim_agent_tasks', { task_name: 'Review DB Schema', priority: 1 });
    console.log(`   Response: ${JSON.stringify(insRes, null, 2)}\n`);

    console.log('4. [Agent Calls Tool] -> query_table({"tableName": "sim_agent_tasks"})');
    const queryRes = queryTable(db, 'sim_agent_tasks');
    console.log(`   Response: Returned ${queryRes.returnedRows} row(s):\n`, JSON.stringify(queryRes.data, null, 2));

    console.log('\n------------------------------------------------------------------------');
    console.log('✅ Agent simulation complete! Notice how the Agent receives structured JSON results & confirmation messages.');
  }

  await prompt('\nPress ENTER to return to menu...');
}

async function main() {
  while (true) {
    renderBanner();
    displayCurrentState();

    console.log('MAIN MENU:');
    console.log('  [1] Seed Demo Data & Walkthrough');
    console.log('  [2] Execute DDL / Create Table (With Schema Design Guidelines)');
    console.log('  [3] Query Table Records (Active / Soft-Deleted)');
    console.log('  [4] Soft Delete Record');
    console.log('  [5] Recover Soft-Deleted Record');
    console.log('  [6] Master Config Settings (retention_days, etc.)');
    console.log('  [7] Run Scheduled Purge Job (>60 Days Soft-Deleted)');
    console.log('  [8] 🤖 Inspect Agent Perspective & Live Simulation');
    console.log('  [0] Exit Prototype\n');

    const choice = (await prompt('Select option: ')).trim();

    switch (choice) {
      case '1':
        await menuSeedDemo();
        break;
      case '2':
        await menuExecuteDDL();
        break;
      case '3':
        await menuQueryTable();
        break;
      case '4':
        await menuSoftDelete();
        break;
      case '5':
        await menuRecoverRecord();
        break;
      case '6':
        await menuMasterConfig();
        break;
      case '7':
        await menuPurgeRecords();
        break;
      case '8':
        await menuAgentSimulator();
        break;
      case '0':
        console.log('\nExiting MCP Clerk Prototype. Goodbye!');
        db.close();
        rl.close();
        process.exit(0);
      default:
        console.log('\nInvalid choice.');
        await prompt('Press ENTER to continue...');
    }
  }
}

main();
