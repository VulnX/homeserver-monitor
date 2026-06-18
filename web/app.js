/* ===================================================================
   Homeserver Monitor — Dashboard App
   Standalone client-side JSONL visualizer using Chart.js
   =================================================================== */

(() => {
  'use strict';

  // ── State ──────────────────────────────────────────────────────
  let allData = [];
  let filteredData = [];
  let charts = {};
  let currentHours = 24;
  let fileName = '';

  // ── Color palette ──────────────────────────────────────────────
  const C = {
    blue:    '#6366f1', blueA:    'rgba(99,102,241,.15)',
    cyan:    '#22d3ee', cyanA:    'rgba(34,211,238,.15)',
    green:   '#34d399', greenA:   'rgba(52,211,153,.15)',
    yellow:  '#fbbf24', yellowA:  'rgba(251,191,36,.15)',
    orange:  '#f97316', orangeA:  'rgba(249,115,22,.15)',
    red:     '#ef4444', redA:     'rgba(239,68,68,.15)',
    pink:    '#ec4899', pinkA:    'rgba(236,72,153,.15)',
    purple:  '#a78bfa', purpleA:  'rgba(167,139,250,.15)',
    grid:    'rgba(255,255,255,.04)',
    gridTxt: 'rgba(255,255,255,.35)',
  };

  const tempColors = [C.red, C.orange, C.yellow, C.cyan, C.green, C.purple, C.pink, C.blue];

  // ── Chart.js Defaults ──────────────────────────────────────────
  Chart.defaults.color = C.gridTxt;
  Chart.defaults.font.family = "'Inter', sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.pointStyleWidth = 8;
  Chart.defaults.plugins.legend.labels.boxHeight = 6;
  Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(15,23,42,.92)';
  Chart.defaults.plugins.tooltip.borderColor = 'rgba(99,102,241,.3)';
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.titleFont = { weight: '600', size: 12 };
  Chart.defaults.plugins.tooltip.bodyFont = { size: 12 };

  // ── Helpers ────────────────────────────────────────────────────

  function parseTimestamp(ts) {
    return new Date(ts);
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return (bytes / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
  }

  function formatUptime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function formatUptimeShort(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    if (d > 0) return `${d}d ${h}h`;
    return `${h}h`;
  }

  function timeScaleOpts() {
    return {
      type: 'time',
      time: {
        tooltipFormat: 'MMM d, yyyy  HH:mm',
        displayFormats: {
          minute: 'HH:mm',
          hour:   'HH:mm',
          day:    'MMM d',
        },
      },
      grid: { color: C.grid },
      ticks: { maxRotation: 0, autoSkipPadding: 30 },
    };
  }

  function linearScale(label, beginAtZero = false) {
    return {
      grid: { color: C.grid },
      ticks: { callback: v => v + (label ? ` ${label}` : '') },
      beginAtZero,
    };
  }

  function makeDataset(label, data, color, fillColor, opts = {}) {
    return {
      label,
      data,
      borderColor: color,
      backgroundColor: fillColor || color,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      tension: 0.35,
      fill: !!fillColor,
      ...opts,
    };
  }

  // ── File Input ─────────────────────────────────────────────────

  const landing  = document.getElementById('landing');
  const dashboard = document.getElementById('dashboard');
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  dropZone.addEventListener('click', () => fileInput.click());

  dropZone.addEventListener('dragover', e => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });

  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('drag-over');
  });

  dropZone.addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
  });

  document.getElementById('btnReload').addEventListener('click', () => {
    destroyAllCharts();
    allData = [];
    filteredData = [];
    landing.classList.remove('hidden');
    dashboard.classList.add('hidden');
    fileInput.value = '';
  });

  function handleFile(file) {
    fileName = file.name;
    const reader = new FileReader();
    reader.onload = () => {
      parseData(reader.result);
      landing.classList.add('hidden');
      dashboard.classList.remove('hidden');
      applyFilter();
    };
    reader.readAsText(file);
  }

  function parseData(text) {
    allData = [];
    const lines = text.trim().split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj.timestamp) {
          obj._ts = parseTimestamp(obj.timestamp);
          allData.push(obj);
        }
      } catch (_) { /* skip malformed lines */ }
    }
    allData.sort((a, b) => a._ts - b._ts);
  }

  // ── Time Range Filter ──────────────────────────────────────────

  document.querySelectorAll('.range-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelector('.range-btn.active')?.classList.remove('active');
      btn.classList.add('active');
      currentHours = parseInt(btn.dataset.hours, 10);
      applyFilter();
    });
  });

  function applyFilter() {
    if (currentHours === 0 || !allData.length) {
      filteredData = [...allData];
    } else {
      const latest = allData[allData.length - 1]._ts;
      const cutoff = new Date(latest.getTime() - currentHours * 3600 * 1000);
      filteredData = allData.filter(d => d._ts >= cutoff);
    }
    render();
  }

  // ── Render Everything ──────────────────────────────────────────

  function render() {
    if (!filteredData.length) return;
    updateMeta();
    updateSummaryCards();
    destroyAllCharts();
    renderCPUChart();
    renderRAMChart();
    renderRAMGauge();
    renderDiskChart();
    renderDiskGauge();
    renderNetworkChart();
    renderTempsChart();
    renderPowerChart();
    renderUptimeChart();
    renderDiskHealth();
  }

  function destroyAllCharts() {
    Object.values(charts).forEach(c => c.destroy());
    charts = {};
  }

  // ── Meta ────────────────────────────────────────────────────────

  function updateMeta() {
    const latest = filteredData[filteredData.length - 1];
    const earliest = filteredData[0];
    const span = latest._ts - earliest._ts;
    const spanHours = (span / 3600000).toFixed(1);
    document.getElementById('metaInfo').textContent =
      `${filteredData.length} samples · ${spanHours}h span`;
    document.getElementById('footerFile').textContent = fileName;
  }

  // ── Summary Cards ──────────────────────────────────────────────

  function updateSummaryCards() {
    const latest = filteredData[filteredData.length - 1];

    // CPU
    document.getElementById('valCPU').textContent = latest.cpu_util_pct.toFixed(1) + '%';
    document.getElementById('subCPU').textContent =
      `Load: ${latest.load_1min} / ${latest.load_5min} / ${latest.load_15min}`;

    // RAM
    document.getElementById('valRAM').textContent = latest.ram_util_pct.toFixed(1) + '%';
    document.getElementById('subRAM').textContent =
      `${latest.ram_used_gb} / ${latest.ram_total_gb} GB`;

    // Disk
    document.getElementById('valDisk').textContent = latest.disk_util_pct.toFixed(1) + '%';
    document.getElementById('subDisk').textContent =
      `${latest.disk_used_gb} / ${latest.disk_total_gb} GB`;

    // Power
    document.getElementById('valPower').textContent = latest.cpu_power_watts.toFixed(1) + 'W';
    const avgPower = filteredData.reduce((s, d) => s + d.cpu_power_watts, 0) / filteredData.length;
    document.getElementById('subPower').textContent = `Avg: ${avgPower.toFixed(2)}W`;

    // Uptime
    document.getElementById('valUptime').textContent = formatUptime(latest.uptime_seconds);
    document.getElementById('subUptime').textContent =
      `Since ${new Date(latest._ts.getTime() - latest.uptime_seconds * 1000).toLocaleDateString()}`;

    // Network
    document.getElementById('valNetwork').textContent = latest.network_interface || '—';
    document.getElementById('subNetwork').textContent =
      `↓${formatBytes(latest.network_rx_bytes)} ↑${formatBytes(latest.network_tx_bytes)}`;
  }

  // ── CPU & Load Chart ──────────────────────────────────────────

  function renderCPUChart() {
    const ctx = document.getElementById('chartCPU').getContext('2d');
    charts.cpu = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('CPU %', filteredData.map(d => ({ x: d._ts, y: d.cpu_util_pct })),
            C.blue, C.blueA),
          makeDataset('Load 1m', filteredData.map(d => ({ x: d._ts, y: d.load_1min })),
            C.cyan, null),
          makeDataset('Load 5m', filteredData.map(d => ({ x: d._ts, y: d.load_5min })),
            C.green, null),
          makeDataset('Load 15m', filteredData.map(d => ({ x: d._ts, y: d.load_15min })),
            C.purple, null),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('%', true),
        },
      },
    });
  }

  // ── RAM Chart ──────────────────────────────────────────────────

  function renderRAMChart() {
    const ctx = document.getElementById('chartRAM').getContext('2d');
    charts.ram = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('RAM Used (GB)', filteredData.map(d => ({ x: d._ts, y: d.ram_used_gb })),
            C.green, C.greenA),
          makeDataset('RAM Total (GB)', filteredData.map(d => ({ x: d._ts, y: d.ram_total_gb })),
            C.cyan, null, { borderDash: [6, 4] }),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('GB', true),
        },
      },
    });
  }

  // ── RAM Gauge ──────────────────────────────────────────────────

  function renderRAMGauge() {
    const latest = filteredData[filteredData.length - 1];
    const used = latest.ram_used_gb;
    const free = Math.max(0, latest.ram_total_gb - used);
    const ctx = document.getElementById('chartRAMGauge').getContext('2d');
    charts.ramGauge = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: ['Used', 'Free'],
        datasets: [{
          data: [used, free],
          backgroundColor: [C.green, 'rgba(255,255,255,.06)'],
          borderWidth: 0,
          hoverOffset: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: { label: ctx => `${ctx.label}: ${ctx.parsed.toFixed(2)} GB` },
          },
        },
      },
      plugins: [{
        id: 'centerText',
        afterDraw(chart) {
          const { ctx: c, chartArea: { width, height, left, top } } = chart;
          c.save();
          c.fillStyle = '#f1f5f9';
          c.font = "700 1.5rem 'Inter', sans-serif";
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(latest.ram_util_pct.toFixed(1) + '%', left + width / 2, top + height / 2 - 8);
          c.font = "400 0.7rem 'Inter', sans-serif";
          c.fillStyle = '#64748b';
          c.fillText(`${used} / ${latest.ram_total_gb} GB`, left + width / 2, top + height / 2 + 16);
          c.restore();
        },
      }],
    });
  }

  // ── Disk Chart ─────────────────────────────────────────────────

  function renderDiskChart() {
    const ctx = document.getElementById('chartDisk').getContext('2d');
    charts.disk = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('Disk Used (GB)', filteredData.map(d => ({ x: d._ts, y: d.disk_used_gb })),
            C.yellow, C.yellowA),
          makeDataset('Disk Total (GB)', filteredData.map(d => ({ x: d._ts, y: d.disk_total_gb })),
            C.orange, null, { borderDash: [6, 4] }),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('GB', true),
        },
      },
    });
  }

  // ── Disk Gauge ─────────────────────────────────────────────────

  function renderDiskGauge() {
    const latest = filteredData[filteredData.length - 1];
    const used = latest.disk_used_gb;
    const free = Math.max(0, latest.disk_total_gb - used);
    const ctx = document.getElementById('chartDiskGauge').getContext('2d');
    charts.diskGauge = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: ['Used', 'Free'],
        datasets: [{
          data: [used, free],
          backgroundColor: [C.yellow, 'rgba(255,255,255,.06)'],
          borderWidth: 0,
          hoverOffset: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: { label: ctx => `${ctx.label}: ${ctx.parsed.toFixed(2)} GB` },
          },
        },
      },
      plugins: [{
        id: 'centerText',
        afterDraw(chart) {
          const { ctx: c, chartArea: { width, height, left, top } } = chart;
          c.save();
          c.fillStyle = '#f1f5f9';
          c.font = "700 1.5rem 'Inter', sans-serif";
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(latest.disk_util_pct.toFixed(1) + '%', left + width / 2, top + height / 2 - 8);
          c.font = "400 0.7rem 'Inter', sans-serif";
          c.fillStyle = '#64748b';
          c.fillText(`${used} / ${latest.disk_total_gb} GB`, left + width / 2, top + height / 2 + 16);
          c.restore();
        },
      }],
    });
  }

  // ── Network Chart ──────────────────────────────────────────────

  function renderNetworkChart() {
    // Compute per-interval deltas (bytes → MB)
    const rxPoints = [];
    const txPoints = [];
    for (let i = 0; i < filteredData.length; i++) {
      const d = filteredData[i];
      if (i === 0) {
        rxPoints.push({ x: d._ts, y: 0 });
        txPoints.push({ x: d._ts, y: 0 });
      } else {
        const prev = filteredData[i - 1];
        const dt = (d._ts - prev._ts) / 1000; // seconds
        if (dt > 0 && d.network_rx_bytes >= prev.network_rx_bytes) {
          rxPoints.push({ x: d._ts, y: +((d.network_rx_bytes - prev.network_rx_bytes) / 1024 / 1024).toFixed(2) });
          txPoints.push({ x: d._ts, y: +((d.network_tx_bytes - prev.network_tx_bytes) / 1024 / 1024).toFixed(2) });
        } else {
          rxPoints.push({ x: d._ts, y: 0 });
          txPoints.push({ x: d._ts, y: 0 });
        }
      }
    }

    const ctx = document.getElementById('chartNetwork').getContext('2d');
    charts.network = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('RX (MB/interval)', rxPoints, C.cyan, C.cyanA),
          makeDataset('TX (MB/interval)', txPoints, C.pink, C.pinkA),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('MB', true),
        },
      },
    });
  }

  // ── Temperature Chart ──────────────────────────────────────────

  function renderTempsChart() {
    // Collect all unique sensor keys
    const sensorKeys = new Set();
    filteredData.forEach(d => {
      if (d.core_temps_celsius) Object.keys(d.core_temps_celsius).forEach(k => sensorKeys.add(k));
    });

    const datasets = [];
    let cidx = 0;
    for (const key of [...sensorKeys].sort()) {
      const color = tempColors[cidx % tempColors.length];
      datasets.push(makeDataset(
        key.replace(/_/g, ' '),
        filteredData.map(d => ({ x: d._ts, y: d.core_temps_celsius?.[key] ?? null })),
        color, null
      ));
      cidx++;
    }

    const ctx = document.getElementById('chartTemps').getContext('2d');
    charts.temps = new Chart(ctx, {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('°C'),
        },
        plugins: {
          tooltip: {
            callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y}°C` },
          },
        },
      },
    });
  }

  // ── Power Chart ────────────────────────────────────────────────

  function renderPowerChart() {
    const ctx = document.getElementById('chartPower').getContext('2d');
    charts.power = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('CPU Power', filteredData.map(d => ({ x: d._ts, y: d.cpu_power_watts })),
            C.orange, C.orangeA),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('W', true),
        },
      },
    });
  }

  // ── Uptime Chart ───────────────────────────────────────────────

  function renderUptimeChart() {
    const ctx = document.getElementById('chartUptime').getContext('2d');
    charts.uptime = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          makeDataset('Uptime', filteredData.map(d => ({ x: d._ts, y: +(d.uptime_seconds / 3600).toFixed(2) })),
            C.purple, C.purpleA),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: timeScaleOpts(),
          y: linearScale('hrs', true),
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: ctx => `Uptime: ${formatUptime(filteredData[ctx.dataIndex]?.uptime_seconds || 0)}`,
            },
          },
        },
      },
    });
  }

  // ── Disk Health Table ──────────────────────────────────────────

  function renderDiskHealth() {
    const container = document.getElementById('diskHealthContent');

    // Find last entry with nonzero SMART data
    let smartEntry = null;
    for (let i = filteredData.length - 1; i >= 0; i--) {
      const dh = filteredData[i].disk_health;
      if (dh && (dh.temperature_celsius > 0 || dh.power_on_hours > 0)) {
        smartEntry = filteredData[i];
        break;
      }
    }

    if (!smartEntry || !smartEntry.disk_health) {
      container.innerHTML = '<p class="no-data">No SMART data available in current range</p>';
      return;
    }

    const dh = smartEntry.disk_health;
    const drive = smartEntry.disk_drive || '—';
    const ts = smartEntry._ts.toLocaleString();

    function smartStatus(field, val) {
      if (field === 'temperature_celsius') {
        if (val > 55) return 'critical';
        if (val > 45) return 'warning';
        return 'ok';
      }
      if (field === 'reallocated_sector_count' || field === 'current_pending_sector' || field === 'offline_uncorrectable') {
        if (val > 50) return 'critical';
        if (val > 0) return 'warning';
        return 'ok';
      }
      return 'ok';
    }

    const fields = [
      { key: 'temperature_celsius', label: 'Temperature', unit: '°C' },
      { key: 'power_on_hours', label: 'Power-On Hours', unit: 'hrs' },
      { key: 'reallocated_sector_count', label: 'Reallocated Sectors', unit: '' },
      { key: 'reallocated_event_count', label: 'Reallocated Events', unit: '' },
      { key: 'current_pending_sector', label: 'Pending Sectors', unit: '' },
      { key: 'offline_uncorrectable', label: 'Offline Uncorrectable', unit: '' },
    ];

    let html = `
      <div class="smart-drive-info">
        <div><strong>Drive:</strong> <span>${drive}</span></div>
        <div><strong>Sampled:</strong> <span>${ts}</span></div>
      </div>
      <div class="smart-table-wrapper">
        <table class="smart-table">
          <thead>
            <tr><th>Attribute</th><th>Value</th><th>Status</th></tr>
          </thead>
          <tbody>`;

    for (const f of fields) {
      const val = dh[f.key] ?? 0;
      const status = smartStatus(f.key, val);
      const statusLabel = status.charAt(0).toUpperCase() + status.slice(1);
      html += `
            <tr>
              <td>${f.label}</td>
              <td>${val}${f.unit ? ' ' + f.unit : ''}</td>
              <td><span class="status-dot ${status}"></span>${statusLabel}</td>
            </tr>`;
    }

    html += `
          </tbody>
        </table>
      </div>`;

    container.innerHTML = html;
  }

})();
