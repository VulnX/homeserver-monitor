# Homeserver Monitor

> NOTE: Vibe code with Claude Opus 4.6

Lightweight system health monitor for Linux homeservers.

## Components

### Monitor (`cmd/monitor/`)

Go binary that collects system metrics and outputs a single JSON line to stdout. Designed to run as a cron job every 5 minutes.

**Metrics collected:** CPU utilization, load averages, RAM, disk space, network traffic, core temperatures, CPU power draw (Intel RAPL), disk SMART health.

```bash
# Build
go build -o monitor ./cmd/monitor/

# Cron usage (every 5 minutes, append to log)
*/5 * * * * /path/to/monitor >> /var/log/homeserver-monitor.jsonl
```

### Dashboard (`web/`)

Standalone HTML/CSS/JS dashboard — no server required. Open `web/index.html` in a browser and load your `.jsonl` log file.

**Features:**
- Summary cards (CPU, RAM, Disk, Power, Uptime, Network)
- Interactive time-series charts (CPU & load, RAM, disk, network, core temperatures, CPU power, uptime)
- Doughnut gauges for RAM and disk allocation
- Disk SMART health table with status indicators
- Time range filter (1H / 6H / 12H / 24H / 7D / ALL)
- Dark theme, responsive layout

```bash
# Just open in a browser
xdg-open web/index.html

# Or serve locally
python3 -m http.server 8080 --directory web
```

## Project Structure

```
├── cmd/monitor/main.go    # System metrics collector
├── web/
│   ├── index.html         # Dashboard page
│   ├── style.css          # Dark theme styles
│   └── app.js             # Chart.js visualizations
├── sample.jsonl           # Sample data for testing
├── go.mod
└── go.sum
```
