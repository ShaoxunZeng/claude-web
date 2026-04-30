'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

const DEFAULTS = {
  commands: {
    claude: { path: 'claude', args: ['--dangerously-skip-permissions'] },
    codex: { path: 'codex', args: ['--dangerously-bypass-approvals-and-sandbox'] },
  },
  defaultCommand: 'claude',
  historyDir: '.claude/projects',
  port: 3000,
  maxRecentPaths: 20,
  defaultPhrase: 'continue',
  terminal: { cols: 120, rows: 40, bufferSize: 50000 },
  heartbeat: { interval: 30000, timeout: 45000 },
};

function loadConfig() {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  } catch (e) {
    console.warn('Could not load config.json, using defaults:', e.message);
  }

  // Deep merge defaults with file config
  const config = Object.assign({}, DEFAULTS, fileConfig);
  config.commands = Object.assign({}, DEFAULTS.commands, fileConfig.commands);
  config.terminal = Object.assign({}, DEFAULTS.terminal, fileConfig.terminal);
  config.heartbeat = Object.assign({}, DEFAULTS.heartbeat, fileConfig.heartbeat);

  // Environment variable overrides
  if (process.env.PORT) config.port = parseInt(process.env.PORT, 10);
  if (process.env.CLAUDE_CMD) {
    config.commands.claude.path = process.env.CLAUDE_CMD;
  }

  // Resolve historyDir to absolute path
  config.historyDirAbsolute = path.join(os.homedir(), config.historyDir);

  return config;
}

const config = loadConfig();
config.reload = loadConfig;
module.exports = Object.freeze(config);
