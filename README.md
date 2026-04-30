# Claude Web

A lightweight web-based terminal interface for interacting with Claude and Codex CLI tools. Provides multi-session management, file browsing, git integration, and mobile-optimized UI — all through your browser.

## Features

- **Multi-session management** — Create, switch, and delete terminal sessions
- **PTY-backed terminal** — Full terminal emulation via xterm.js + WebGL renderer
- **Mobile optimized** — iOS IME input handling, virtual toolbar, touch gestures
- **File browser** — Browse files and view content from the web UI
- **Git integration** — View changed files and diffs inline
- **Resume sessions** — Resume previous Claude sessions from history
- **Quick phrase** — Configurable one-tap message (long-press to edit)
- **File upload** — Upload files directly into sessions
- **Pre-gzip compression** — Static assets are pre-compressed for fast loading
- **WebSocket heartbeat** — Auto-reconnect on connection loss

## Quick Start

```bash
# Install dependencies
npm install

# Start the server
npm start

# Open in browser
open http://localhost:3000
```

## Configuration

All settings live in `config.json`:

```json
{
  "commands": {
    "claude": {
      "path": "claude",
      "args": ["--dangerously-skip-permissions"]
    },
    "codex": {
      "path": "codex",
      "args": ["--dangerously-bypass-approvals-and-sandbox"]
    }
  },
  "defaultCommand": "claude",
  "historyDir": ".claude/projects",
  "port": 3000,
  "maxRecentPaths": 20,
  "defaultPhrase": "continue",
  "terminal": {
    "cols": 120,
    "rows": 40,
    "bufferSize": 50000
  },
  "heartbeat": {
    "interval": 30000,
    "timeout": 45000
  }
}
```

### Configuration Options

| Key | Description | Default |
|-----|-------------|---------|
| `commands` | Map of command names to their paths and arguments | see above |
| `defaultCommand` | Which command to use when creating new sessions | `"claude"` |
| `historyDir` | Relative path from `$HOME` to session history | `".claude/projects"` |
| `port` | HTTP server port | `3000` |
| `maxRecentPaths` | Max number of recent working directories to remember | `20` |
| `defaultPhrase` | Default quick-send phrase for mobile toolbar | `"continue"` |
| `terminal.cols` | Default terminal columns | `120` |
| `terminal.rows` | Default terminal rows | `40` |
| `terminal.bufferSize` | Max buffered output per session (bytes) | `50000` |
| `heartbeat.interval` | Heartbeat ping interval (ms) | `30000` |
| `heartbeat.timeout` | Connection timeout if no pong (ms) | `45000` |

### Environment Variables

Environment variables override `config.json`:

| Variable | Description |
|----------|-------------|
| `PORT` | Server port (overrides `config.port`) |
| `CLAUDE_CMD` | Path to claude binary (overrides `commands.claude.path`) |

## Project Structure

```
claude-web/
├── server.js              # Entry point — wires modules together
├── config.json            # All configurable options
├── src/
│   ├── config.js          # Config loader with env var overrides
│   ├── sessions.js        # PTY session manager (EventEmitter)
│   ├── websocket.js       # WebSocket message routing
│   ├── heartbeat.js       # Connection keepalive
│   ├── static.js          # Pre-gzip static file middleware
│   ├── persistence.js     # Recent paths & quick phrase storage
│   ├── history.js         # Session history scanner
│   ├── filesystem.js      # File listing, reading, uploads
│   └── git.js             # Git status and diff
├── public/
│   ├── index.html         # Main page
│   ├── app.js             # Frontend application
│   ├── style.css          # Styles
│   └── vendor/            # xterm.js and addons
└── uploads/               # Uploaded files (gitignored)
```

## Requirements

- Node.js >= 18
- `claude` or `codex` CLI installed and accessible in PATH (or configure absolute path in `config.json`)

## License

MIT
