import assert from 'assert';
import fs from 'fs';
import { getDb, getUserTables, getUserViews, getUserObjects, getObjectInfo, getTableInfo, getConfig, setConfig, getAllConfigs } from './db.js';
import {
  executeDDL,
  purgeOldRecords,
  queryTable,
  insertRecord,
  updateRecord,
  softDeleteRecord,
  recoverRecord,
  updateConfigSetting
} from './clerk.js';

const TEST_DB_PATH = './mcp_clerk_test.db';

if (fs.existsSync(TEST_DB_PATH)) {
  fs.unlinkSync(TEST_DB_PATH);
}

console.log('🧪 Running MCP Clerk Prototype Verification Test Suite...\n');

const db = getDb(TEST_DB_PATH);

// 1. Verify Master Config Table Initialization
console.log('1️⃣ Checking Master Config Initialization...');
const configs = getAllConfigs(db);
assert(configs.length >= 3, 'Master config should contain default seed settings');
const retentionConfig = getConfig(db, 'retention_days');
assert.strictEqual(retentionConfig.value, '60', 'Default retention_days should be 60');
console.log('   ✅ Master config initialized with retention_days = 60');

// 2. Verify DDL Table Creation & Automatic Metadata Column Injection
console.log('\n2️⃣ Testing DDL Table Creation & Automatic Metadata Columns (created_at, updated_at, is_deleted, date_deleted)...');
const userTableRes = executeDDL(db, 'CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT UNIQUE);');

assert.strictEqual(userTableRes.success, true);
assert(userTableRes.confirmationMessage.includes('created_at, updated_at, is_deleted, date_deleted'), 'Confirmation message should mention metadata columns');

const userInfo = getTableInfo(db, 'users');
const colNames = userInfo.columns.map(c => c.name);
assert(colNames.includes('created_at'), 'Table "users" must have "created_at" column');
assert(colNames.includes('updated_at'), 'Table "users" must have "updated_at" column');
assert(colNames.includes('is_deleted'), 'Table "users" must have "is_deleted" column');
assert(colNames.includes('date_deleted'), 'Table "users" must have "date_deleted" column');
console.log('   ✅ Table "users" created via executeDDL with auto-injected metadata columns (created_at, updated_at, is_deleted, date_deleted).');

import { validateAndTransformSQL } from './validator.js';

// 3. Verify Safe DDL Execution & SQL Validation Layer Guardrails
console.log('\n3️⃣ Testing SQL Validation Layer & Guardrails (Forbid DROP & TRUNCATE)...');

const valDrop = validateAndTransformSQL('DROP TABLE users;');
assert.strictEqual(valDrop.blocked, true);
assert.strictEqual(valDrop.forbiddenOp, 'DROP TABLE');

const dropAttempt = executeDDL(db, 'DROP TABLE users;');
assert.strictEqual(dropAttempt.blocked, true, 'DROP TABLE must be blocked');
assert(dropAttempt.error.includes('strictly forbidden'), 'Error message must cite forbidden security policy');
console.log('   ✅ "DROP TABLE users;" correctly BLOCKED by SQL Validation Layer.');

const valTruncate = validateAndTransformSQL('TRUNCATE TABLE users;');
assert.strictEqual(valTruncate.blocked, true);

const truncateAttempt = executeDDL(db, 'TRUNCATE TABLE users;');
assert.strictEqual(truncateAttempt.blocked, true, 'TRUNCATE must be blocked');
console.log('   ✅ "TRUNCATE TABLE users;" correctly BLOCKED by SQL Validation Layer.');

// Test valid DDL & View Creation
const validDdl = executeDDL(db, 'CREATE INDEX idx_users_username ON users(username);');
assert.strictEqual(validDdl.success, true);
console.log('   ✅ Valid DDL "CREATE INDEX" executed successfully.');

const createViewDdl = executeDDL(db, 'CREATE VIEW vw_active_users AS SELECT id, username, email FROM users WHERE is_deleted = 0;');
assert.strictEqual(createViewDdl.success, true);
console.log('   ✅ Valid DDL "CREATE VIEW vw_active_users" executed successfully.');

// 4. Data Insertion, Soft Deletion, and Recovery
console.log('\n4️⃣ Testing Insert, Query, Soft Delete, and Recovery...');

// Insert test records
const ins1 = insertRecord(db, 'users', { username: 'alice', email: 'alice@example.com' });
const ins2 = insertRecord(db, 'users', { username: 'bob', email: 'bob@example.com' });
const ins3 = insertRecord(db, 'users', { username: 'charlie', email: 'charlie@example.com' });

assert.strictEqual(ins1.success, true);
assert.strictEqual(ins2.success, true);
assert.strictEqual(ins3.success, true);
console.log('   ✅ Inserted 3 test records (alice, bob, charlie).');

// Standard query (active records)
const activeUsers = queryTable(db, 'users');
assert.strictEqual(activeUsers.returnedRows, 3, 'Should return all 3 active records');

// Query Reporting View
const viewRows = queryTable(db, 'vw_active_users');
assert.strictEqual(viewRows.returnedRows, 3, 'Reporting view vw_active_users should return 3 rows');
console.log('   ✅ Successfully queried reporting view "vw_active_users".');

// Soft Delete bob
console.log('   🗑️ Soft deleting "bob"...');
const delBob = softDeleteRecord(db, 'users', 'username = ?', ['bob']);
assert.strictEqual(delBob.deletedRows, 1);

// Query reporting view again (should only return 2 active records automatically)
const viewRowsAfterDel = queryTable(db, 'vw_active_users');
assert.strictEqual(viewRowsAfterDel.returnedRows, 2, 'Reporting view should automatically filter out deleted bob');
console.log('   ✅ Reporting view "vw_active_users" correctly filtered out soft-deleted bob.');

// Recover bob
console.log('   ♻️ Recovering "bob"...');
const recBob = recoverRecord(db, 'users', 'username = ?', ['bob']);
assert.strictEqual(recBob.recoveredRows, 1);

const activeUsersAfterRec = queryTable(db, 'users');
assert.strictEqual(activeUsersAfterRec.returnedRows, 3, 'Bob recovered; active user count back to 3');
console.log('   ✅ Recovered "bob" successfully.');

// 5. Dynamic Config Update & Expired Record Purge Job
console.log('\n5️⃣ Testing Config Update & Scheduled Old Record Purging Job...');

// Soft delete charlie and simulate an old date_deleted (e.g. 70 days ago)
softDeleteRecord(db, 'users', 'username = ?', ['charlie']);
db.prepare("UPDATE users SET date_deleted = datetime('now', '-70 days') WHERE username = 'charlie'").run();

// Set retention config to 60 days
updateConfigSetting(db, 'retention_days', '60', 'Retention period for soft-deleted records');
const retention = getConfig(db, 'retention_days');
assert.strictEqual(retention.value, '60');

console.log('   🧹 Executing purge_old_records job (retention: 60 days)...');
const purgeRes = purgeOldRecords(db);
assert.strictEqual(purgeRes.totalPurgedRecords, 1, 'Should purge charlie (deleted 70 days ago)');
console.log(`   ✅ ${purgeRes.confirmationMessage}`);

// Verify charlie is permanently deleted while alice and bob remain
const finalAll = queryTable(db, 'users', { includeDeleted: true });
assert.strictEqual(finalAll.returnedRows, 2, 'Charlie permanently purged; 2 records remain in total');
console.log('   ✅ Purge job verified.');

// 6. Test Objects & Views Resources Data
console.log('\n6️⃣ Verifying Database Objects & Views Resource Reflection...');
const objectsList = getUserObjects(db);
assert(objectsList.some(o => o.name === 'users' && o.type === 'table'), 'getUserObjects must list "users" table');
assert(objectsList.some(o => o.name === 'vw_active_users' && o.type === 'view'), 'getUserObjects must list "vw_active_users" view');

const viewSchema = getObjectInfo(db, 'vw_active_users');
assert.strictEqual(viewSchema.type, 'view');
assert.strictEqual(viewSchema.totalRecords, 2);
console.log('   ✅ Database objects & reporting views resource reflection verified.');

// 7. Test Graph Definitions & MCP App HTML Generator
console.log('\n7️⃣ Verifying Graph Definitions Storage & MCP App HTML Generator...');
import { saveGraphDefinition, getGraphDefinition, listGraphDefinitions } from './db.js';
import { generateVisualizerHtml } from './visualizer.js';

const graphDef = saveGraphDefinition(db, {
  slug: 'test-graph',
  title: 'Test Active Users Graph',
  chartType: 'bar',
  sqlQuery: 'SELECT username, id FROM users WHERE is_deleted = 0'
});

assert.strictEqual(graphDef.slug, 'test-graph');
assert.strictEqual(graphDef.chart_type, 'bar');

const fetchedDef = getGraphDefinition(db, 'test-graph');
assert.strictEqual(fetchedDef.title, 'Test Active Users Graph');

const allGraphs = listGraphDefinitions(db);
assert(allGraphs.length >= 1, 'Should list at least 1 saved graph definition');

const htmlText = generateVisualizerHtml({
  definition: graphDef,
  rows: [{ username: 'alice', id: 1 }],
  columns: ['username', 'id']
});
assert(htmlText.includes('Test Active Users Graph'), 'HTML visualizer app should include graph title');
assert(htmlText.includes('vis-network'), 'HTML visualizer app should include vis-network CDN');
assert(htmlText.includes('chart.js'), 'HTML visualizer app should include chart.js CDN');
console.log('   ✅ Graph Definitions & MCP App HTML Generator verified.');

// 8. Test MCP Visualizer Tools (visualizeQuery, saveGraph, listGraphs, deleteGraph)
console.log('\n8️⃣ Testing MCP Visualizer Tools & UI App Resources...');
import { visualizeQuery, saveGraph, listGraphs, deleteGraph } from './clerk.js';

// Test visualizeQuery auto-infer bar chart
const vizRes = visualizeQuery(db, {
  sqlQuery: 'SELECT username, id FROM users WHERE is_deleted = 0',
  title: 'User IDs Bar Chart',
  slug: 'user-ids-bar'
});
assert.strictEqual(vizRes.success, true);
assert.strictEqual(vizRes.chartType, 'bar');
assert.strictEqual(vizRes.resourceUri, 'ui://viz/user-ids-bar');
assert(vizRes.htmlContent.includes('User IDs Bar Chart'), 'Response must contain embedded HTML app content');
console.log('   ✅ visualizeQuery correctly auto-inferred "bar" chart type and returned App Resource (ui://viz/user-ids-bar).');

// Test saveGraph explicit network graph
const saveRes = saveGraph(db, {
  slug: 'user-network-graph',
  title: 'User Network Diagram',
  sqlQuery: 'SELECT username AS source, email AS target FROM users WHERE is_deleted = 0',
  chartType: 'network'
});
assert.strictEqual(saveRes.success, true);
assert.strictEqual(saveRes.graph.chart_type, 'network');
assert.strictEqual(saveRes.resourceUri, 'ui://viz/user-network-graph');
assert(saveRes.htmlContent.includes('User Network Diagram'), 'Response must contain embedded HTML app content');
console.log('   ✅ saveGraph saved network graph app definition successfully.');

// Test listGraphs
const listRes = listGraphs(db);
assert.strictEqual(listRes.success, true);
assert(listRes.totalGraphs >= 2, 'Should list at least 2 active graph definitions');
console.log('   ✅ listGraphs listed active saved graph app resources.');

// Test deleteGraph
const delRes = deleteGraph(db, 'user-ids-bar');
assert.strictEqual(delRes.success, true);
const listAfterDel = listGraphs(db);
assert.strictEqual(listAfterDel.totalGraphs, listRes.totalGraphs - 1, 'Should exclude soft-deleted graph');
console.log('   ✅ deleteGraph soft-deleted graph definition.');

console.log('\n🎉 ALL VERIFICATION TESTS PASSED SUCCESSFULLY!\n');
db.close();
if (fs.existsSync(TEST_DB_PATH)) {
  fs.unlinkSync(TEST_DB_PATH);
}
