import http from 'http';

/**
 * Generates self-contained HTML visualizer page with Vis-Network & Chart.js
 */
export function generateVisualizerHtml({ definition, rows, columns, baseUrl = '' }) {
  const chartType = definition?.chart_type || 'network';
  const title = definition?.title || 'MCP Clerk Graph Visualization';
  const slug = definition?.slug || 'preview';
  const sqlQuery = definition?.sql_query || '';
  const config = typeof definition?.config_json === 'string' 
    ? JSON.parse(definition.config_json || '{}') 
    : (definition?.config_json || {});

  const payloadJson = JSON.stringify({
    definition: { slug, title, chartType, sqlQuery, config },
    columns: columns || [],
    rows: rows || []
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} - MCP Clerk Visualizer</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
  <script src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>
  <style>
    :root {
      --bg-main: #0f172a;
      --bg-card: #1e293b;
      --bg-header: #182234;
      --border-color: #334155;
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
      --accent-blue: #38bdf8;
      --accent-purple: #c084fc;
      --accent-green: #4ade80;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: var(--bg-main);
      color: var(--text-main);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    header {
      background-color: var(--bg-header);
      border-bottom: 1px solid var(--border-color);
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .logo {
      font-weight: 800;
      font-size: 1.1rem;
      background: linear-gradient(135deg, var(--accent-blue), var(--accent-purple));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .badge {
      background: #2563eb22;
      color: var(--accent-blue);
      border: 1px solid #2563eb66;
      padding: 3px 8px;
      border-radius: 12px;
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
    }

    .query-box {
      font-family: monospace;
      font-size: 0.8rem;
      color: var(--text-muted);
      background: var(--bg-card);
      padding: 6px 12px;
      border-radius: 6px;
      max-width: 40%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      border: 1px solid var(--border-color);
    }

    main {
      flex: 1;
      display: flex;
      flex-direction: column;
      position: relative;
      background-color: var(--bg-main);
    }

    #viewport {
      width: 100%;
      height: 100%;
      flex: 1;
    }

    .stats-bar {
      background-color: var(--bg-header);
      border-top: 1px solid var(--border-color);
      padding: 8px 24px;
      font-size: 0.8rem;
      color: var(--text-muted);
      display: flex;
      gap: 20px;
    }

    .stat-item strong {
      color: var(--text-main);
    }

    #vis-container {
      width: 100%;
      height: 100%;
    }

    #chart-container {
      width: 100%;
      height: 100%;
      padding: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span class="logo">⚡ MCP Clerk Visualizer</span>
      <h2 style="font-size: 1rem; font-weight: 600;">${escapeHtml(title)}</h2>
      <span class="badge">${escapeHtml(chartType)}</span>
    </div>
    <div class="query-box" title="${escapeHtml(sqlQuery)}">
      SQL: ${escapeHtml(sqlQuery)}
    </div>
  </header>

  <main>
    <div id="viewport">
      <div id="vis-container" style="display: ${chartType === 'network' ? 'block' : 'none'};"></div>
      <div id="chart-container" style="display: ${chartType !== 'network' ? 'flex' : 'none'};">
        <canvas id="chart-canvas"></canvas>
      </div>
    </div>
  </main>

  <div class="stats-bar">
    <span class="stat-item">Rows fetched: <strong id="stat-rows">${rows?.length || 0}</strong></span>
    <span class="stat-item">Columns: <strong id="stat-cols">${columns?.length || 0}</strong></span>
    <span class="stat-item">Slug: <strong>${escapeHtml(slug)}</strong></span>
  </div>

  <script>
    const VIZ = ${payloadJson};

    window.addEventListener('DOMContentLoaded', () => {
      if (VIZ.definition.chartType === 'network') {
        renderNetwork(VIZ.rows, VIZ.columns, VIZ.definition.config);
      } else {
        renderChart(VIZ.definition.chartType, VIZ.rows, VIZ.columns, VIZ.definition.config);
      }
    });

    function renderNetwork(rows, columns, config) {
      const container = document.getElementById('vis-container');
      const nodesMap = new Map();
      const edges = [];

      const sourceCol = config.sourceColumn || columns[0] || 'source';
      const targetCol = config.targetColumn || columns[1] || 'target';
      const labelCol = config.labelColumn || columns[2] || '';

      rows.forEach((row, idx) => {
        const srcVal = String(row[sourceCol] ?? ('node_' + idx + '_src'));
        const tgtVal = String(row[targetCol] ?? ('node_' + idx + '_tgt'));

        if (!nodesMap.has(srcVal)) {
          nodesMap.set(srcVal, { id: srcVal, label: srcVal, shape: 'dot', color: '#38bdf8', size: 18 });
        }
        if (!nodesMap.has(tgtVal)) {
          nodesMap.set(tgtVal, { id: tgtVal, label: tgtVal, shape: 'dot', color: '#c084fc', size: 18 });
        }

        edges.push({
          from: srcVal,
          to: tgtVal,
          label: labelCol && row[labelCol] ? String(row[labelCol]) : '',
          color: { color: '#475569', highlight: '#38bdf8' },
          arrows: 'to'
        });
      });

      const data = {
        nodes: new vis.DataSet(Array.from(nodesMap.values())),
        edges: new vis.DataSet(edges)
      };

      const options = {
        nodes: {
          font: { color: '#f8fafc', size: 14 }
        },
        physics: {
          stabilization: true,
          barnesHut: { gravitationalConstant: -3000, springLength: 95 }
        }
      };

      new vis.Network(container, data, options);
    }

    function renderChart(type, rows, columns, config) {
      const ctx = document.getElementById('chart-canvas').getContext('2d');
      const labelCol = config.labelColumn || columns[0] || '';
      const valueCol = config.valueColumn || columns[1] || '';

      const labels = rows.map(r => String(r[labelCol] ?? ''));
      const dataValues = rows.map(r => Number(r[valueCol] ?? 0));

      const palette = [
        '#38bdf8', '#c084fc', '#4ade80', '#fbbf24', '#f87171', '#818cf8', '#34d399'
      ];

      new Chart(ctx, {
        type: type,
        data: {
          labels: labels,
          datasets: [{
            label: valueCol || 'Value',
            data: dataValues,
            backgroundColor: palette,
            borderColor: '#1e293b',
            borderWidth: 1
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: '#f8fafc' } }
          },
          scales: type !== 'pie' && type !== 'doughnut' ? {
            x: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' } },
            y: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' } }
          } : {}
        }
      });
    }
  </script>
</body>
</html>`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Starts Visualizer HTTP Server
 */
export function startVisualizerServer(db, port = 3333) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname.startsWith('/viz')) {
      const parts = pathname.split('/').filter(Boolean);
      const slug = parts[1] || 'latest';

      try {
        let graphDef;
        if (slug === 'latest') {
          graphDef = db.prepare('SELECT * FROM graph_definitions WHERE is_deleted = 0 ORDER BY updated_at DESC LIMIT 1').get();
        } else {
          graphDef = db.prepare('SELECT * FROM graph_definitions WHERE (slug = ? OR id = ?) AND is_deleted = 0').get(slug, slug);
        }

        if (!graphDef) {
          res.writeHead(404, { 'Content-Type': 'text/html' });
          res.end(`<h1>404 - Graph Definition "${escapeHtml(slug)}" Not Found</h1>`);
          return;
        }

        // Execute live query
        const rows = db.prepare(graphDef.sql_query).all();
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

        const html = generateVisualizerHtml({
          definition: graphDef,
          rows,
          columns
        });

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html' });
        res.end(`<h1>500 - Visualizer Server Error</h1><p>${escapeHtml(err.message)}</p>`);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('MCP Clerk Visualizer HTTP Server: Use /viz/:slug or /viz/latest');
  });

  return new Promise((resolve, reject) => {
    server.listen(port, () => {
      console.error(`🚀 Visualizer HTTP Server listening at http://localhost:${port}/viz/latest`);
      resolve(server);
    }).on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${port} in use, attempting port ${port + 1}...`);
        server.listen(port + 1, () => {
          console.error(`🚀 Visualizer HTTP Server listening at http://localhost:${port + 1}/viz/latest`);
          resolve(server);
        });
      } else {
        reject(err);
      }
    });
  });
}
