'use strict';

const WebSocket = require('ws');
const config = require('./config');

/**
 * Start heartbeat monitoring on a WebSocket server.
 * Terminates connections that don't respond to pings.
 * @param {WebSocket.Server} wss - WebSocket server
 * @param {Map} clientSessions - Map from ws → session ID
 * @returns {NodeJS.Timer} interval handle (for cleanup)
 */
function startHeartbeat(wss, clientSessions) {
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        clientSessions.delete(ws);
        return ws.terminate();
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, config.heartbeat.interval);

  wss.on('close', () => clearInterval(interval));

  return interval;
}

module.exports = { startHeartbeat };
