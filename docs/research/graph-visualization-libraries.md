# Research Findings: Zero-Build Frontend Graph & Chart Visualization Libraries

**Ticket**: [#2 Research Client-Side Graph Visualization Libraries for Network & Statistical Charts](https://github.com/PedroLiu1999/mcp-clerk/issues/2)  
**Parent Map**: [#1 [Map] Graph Visualization Server & Tools for MCP Clerk](https://github.com/PedroLiu1999/mcp-clerk/issues/1)

---

## 1. Executive Summary

To support zero-build, cloud-compatible, interactive web visualizations in `mcp-clerk`, we evaluated client-side visualization libraries accessible via standard CDN scripts without requiring bundlers (Webpack, Vite) or NPM build steps.

We recommend a **hybrid single-page dashboard HTML template** integrating:
1. **Vis-Network (vis-network.min.js)** for interactive, force-directed network entity-relationship graphs.
2. **Chart.js (chart.umd.js)** for statistical charts (Bar, Line, Pie, Doughnut, Scatter, Radar).

---

## 2. Primary Sources & Library Selection

### A. Network & Relational Entity Graphs: Vis-Network (v9.1+)
- **Primary CDN**: `https://unpkg.com/vis-network/standalone/umd/vis-network.min.js`
- **Alternative CDN**: `https://cdn.jsdelivr.net/npm/vis-network@9.1.9/standalone/umd/vis-network.min.js`
- **Why Vis-Network**:
  - Zero dependencies in standalone UMD distribution.
  - Automatic physics-based force-directed layout engine.
  - Native JSON node/edge schema:
    ```js
    const nodes = new vis.DataSet([{ id: 1, label: "User #1", group: "user" }]);
    const edges = new vis.DataSet([{ from: 1, to: 2, label: "purchased" }]);
    ```
  - Smooth interaction (zoom, pan, node drag, click selection events).

### B. Statistical Data Charts: Chart.js (v4.4+)
- **Primary CDN**: `https://cdn.jsdelivr.net/npm/chart.js`
- **Why Chart.js**:
  - Lightweight Canvas-based rendering with auto-resize.
  - Multi-chart support out of the box (`bar`, `line`, `pie`, `doughnut`, `scatter`, `polarArea`).
  - Dark-mode responsive styling configured via global options (`Chart.defaults.color = '#e2e8f0'`).

---

## 3. Recommended HTML Visualizer Architecture

A single HTML template (`src/templates/visualizer.html`) embedded in Node.js server:

```html
<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8">
  <title>MCP Clerk Visualizer</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
  <script src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>
  <style>
    body { background-color: #0f172a; color: #f8fafc; font-family: system-ui, sans-serif; }
    #container { width: 100vw; height: 100vh; display: flex; flex-direction: column; }
    #graph-viewport { flex: 1; min-height: 500px; }
  </style>
</head>
<body>
  <div id="container">
    <header class="p-4 border-b border-slate-700 flex justify-between align-center">
      <h1 id="title">Visualization</h1>
      <span id="chart-type-badge">Network</span>
    </header>
    <main id="graph-viewport"></main>
  </div>
  <script>
    // Embedded JSON payload injected by MCP Clerk HTTP endpoint:
    window.VIZ_DATA = /* [[PAYLOAD_JSON]] */;
    // Renders Chart.js or Vis.Network based on VIZ_DATA.chart_type
  </script>
</body>
</html>
```

---

## 4. Conclusion & Next Steps

This zero-build setup is completely self-contained, light on resources, loads instantly in any browser, and works both locally (`localhost`) and in remote cloud deployments.

Proceed to **[Ticket #3] Design and Implement Visualizer HTTP Server & Storage Abstraction in MCP Clerk**.
