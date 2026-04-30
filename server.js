'use strict';

const path = require('path');
const express = require('express');
const http = require('http');
const WebSocket = require('ws');

const config = require('./src/config');
const { createStaticMiddleware } = require('./src/static');
const SessionManager = require('./src/sessions');
const { setupWebSocket } = require('./src/websocket');
const { startHeartbeat } = require('./src/heartbeat');

// --- Express App ---
const app = express();
const server = http.createServer(app);
const publicDir = path.join(__dirname, 'public');
const uploadsDir = path.join(__dirname, 'uploads');

// Pre-gzip static files
const filesToPrecompress = [
  path.join(publicDir, 'vendor/xterm.js'),
  path.join(publicDir, 'vendor/xterm.css'),
  path.join(publicDir, 'vendor/addon-fit.js'),
  path.join(publicDir, 'vendor/addon-web-links.js'),
  path.join(publicDir, 'vendor/addon-webgl.js'),
  path.join(publicDir, 'app.js'),
  path.join(publicDir, 'style.css'),
  path.join(publicDir, 'index.html'),
];
app.use(createStaticMiddleware(publicDir, filesToPrecompress));
app.use(express.static(publicDir));

// --- WebSocket Server ---
const wss = new WebSocket.Server({
  server,
  perMessageDeflate: {
    zlibDeflateOptions: { level: 1 },
    threshold: 1024,
  },
});

// --- Session Manager ---
const sessions = new SessionManager();

// --- Wire up WebSocket handlers ---
const clientSessions = setupWebSocket(wss, sessions, uploadsDir);

// --- Heartbeat ---
const heartbeatInterval = startHeartbeat(wss, clientSessions);

// --- Graceful Shutdown ---
function shutdown() {
  clearInterval(heartbeatInterval);
  sessions.destroyAll();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// --- Start ---
server.listen(config.port, () => {
  console.log(`Claude Web server running at http://localhost:${config.port}`);
  console.log(`Default command: ${config.commands[config.defaultCommand].path}`);
  console.log('Press Ctrl+C to stop');
});
