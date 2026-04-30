'use strict';

const path = require('path');
const WebSocket = require('ws');
const SessionManager = require('./sessions');
const persistence = require('./persistence');
const history = require('./history');
const filesystem = require('./filesystem');
const git = require('./git');

/**
 * Set up WebSocket message handling.
 * @param {WebSocket.Server} wss
 * @param {SessionManager} sessions
 * @param {string} uploadsDir - Path to uploads directory
 */
function setupWebSocket(wss, sessions, uploadsDir) {
  const clientSessions = new Map();

  // Forward session events to subscribed clients
  sessions.on('data', (sessionId, data) => {
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN && clientSessions.get(client) === sessionId) {
        client.send(JSON.stringify({ type: 'output', data }));
      }
    });
  });

  sessions.on('exit', (sessionId, exitCode, signal) => {
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN && clientSessions.get(client) === sessionId) {
        client.send(JSON.stringify({ type: 'session_ended', sessionId, exitCode, signal }));
      }
    });
  });

  // Message handlers
  const handlers = {
    input(ws, msg) {
      const sessionId = clientSessions.get(ws);
      if (sessionId) sessions.write(sessionId, msg.data);
    },

    resize(ws, msg) {
      const sessionId = clientSessions.get(ws);
      if (sessionId) sessions.resize(sessionId, msg.cols, msg.rows);
    },

    create_session(ws, msg) {
      const newSession = sessions.create({
        name: msg.name,
        cwd: msg.cwd,
        cmd: msg.cmd,
        resumeSessionId: msg.resumeSessionId,
      });
      if (!newSession) {
        ws.send(JSON.stringify({ type: 'error', message: 'Failed to create session. Check that the command is installed.' }));
        return;
      }
      clientSessions.set(ws, newSession.id);

      const listMsg = JSON.stringify({ type: 'session_list', sessions: sessions.list() });
      wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) client.send(listMsg);
      });
      ws.send(JSON.stringify({ type: 'session_switched', sessionId: newSession.id, buffer: '' }));
    },

    switch_session(ws, msg) {
      if (sessions.has(msg.id)) {
        clientSessions.set(ws, msg.id);
        ws.send(JSON.stringify({
          type: 'session_switched',
          sessionId: msg.id,
          buffer: sessions.getBuffer(msg.id),
        }));
      } else {
        ws.send(JSON.stringify({ type: 'error', message: `Session ${msg.id} not found` }));
      }
    },

    list_sessions(ws) {
      ws.send(JSON.stringify({
        type: 'session_list',
        sessions: sessions.list(),
        activeSessionId: clientSessions.get(ws),
      }));
    },

    delete_session(ws, msg) {
      if (sessions.destroy(msg.id)) {
        if (clientSessions.get(ws) === msg.id) {
          let next = sessions.first() || sessions.create({ name: 'Default' });
          if (next) {
            clientSessions.set(ws, next.id);
            ws.send(JSON.stringify({
              type: 'session_switched',
              sessionId: next.id,
              buffer: sessions.getBuffer(next.id),
            }));
          } else {
            clientSessions.delete(ws);
            ws.send(JSON.stringify({ type: 'error', message: 'No sessions available. Create a new one.' }));
          }
        }
        const listMsg = JSON.stringify({ type: 'session_list', sessions: sessions.list() });
        wss.clients.forEach((client) => {
          if (client.readyState === WebSocket.OPEN) client.send(listMsg);
        });
      }
    },

    get_recent_paths(ws) {
      ws.send(JSON.stringify({ type: 'recent_paths', paths: persistence.getRecentPaths() }));
    },

    get_history_sessions(ws) {
      ws.send(JSON.stringify({ type: 'history_sessions', sessions: history.getHistorySessions() }));
    },

    get_phrase(ws) {
      ws.send(JSON.stringify({ type: 'phrase', text: persistence.getPhrase() }));
    },

    set_phrase(ws, msg) {
      if (msg.text && typeof msg.text === 'string') {
        persistence.savePhrase(msg.text.trim());
        const phraseMsg = JSON.stringify({ type: 'phrase', text: persistence.getPhrase() });
        wss.clients.forEach((client) => {
          if (client.readyState === WebSocket.OPEN) client.send(phraseMsg);
        });
      }
    },

    list_files(ws, msg) {
      const dirPath = msg.path || process.env.HOME || '/';
      const result = filesystem.listFiles(dirPath);
      ws.send(JSON.stringify({ type: 'file_list', ...result }));
    },

    read_file(ws, msg) {
      const result = filesystem.readFile(msg.path || '');
      ws.send(JSON.stringify({ type: 'file_content', ...result }));
    },

    git_status(ws) {
      const sessionId = clientSessions.get(ws);
      const cwd = sessions.getCwd(sessionId) || process.cwd();
      const result = git.getStatus(cwd);
      ws.send(JSON.stringify({ type: 'git_status', ...result }));
    },

    git_diff(ws, msg) {
      const sessionId = clientSessions.get(ws);
      const cwd = sessions.getCwd(sessionId) || process.cwd();
      const result = git.getDiff(cwd, msg.file || '');
      ws.send(JSON.stringify({ type: 'git_diff', ...result }));
    },

    upload_file(ws, msg) {
      const result = filesystem.uploadFile(msg.name, msg.data, uploadsDir);
      ws.send(JSON.stringify({ type: 'upload_done', ...result }));
    },

    ping(ws) {
      ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
    },
  };

  // Connection handler
  wss.on('connection', (ws) => {
    console.log('Client connected');

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    // Assign to existing or new session
    let currentSession;
    if (sessions.size === 0) {
      currentSession = sessions.create({ name: 'Default' });
    } else {
      currentSession = sessions.first();
    }

    if (currentSession) {
      clientSessions.set(ws, currentSession.id);

      // Send initial state
      ws.send(JSON.stringify({
        type: 'session_list',
        sessions: sessions.list(),
        activeSessionId: currentSession.id,
      }));

      const buffer = sessions.getBuffer(currentSession.id);
      if (buffer) {
        ws.send(JSON.stringify({ type: 'output', data: buffer }));
      }
    } else {
      // Command not found - notify client
      ws.send(JSON.stringify({
        type: 'session_list',
        sessions: [],
        activeSessionId: null,
      }));
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Failed to create session. Check that the configured command is installed and in PATH.',
      }));
    }

    // Message dispatch
    ws.on('message', (message) => {
      let msg;
      try { msg = JSON.parse(message); } catch (e) { return; }

      const handler = handlers[msg.type];
      if (handler) {
        handler(ws, msg);
      } else {
        console.warn('Unknown message type:', msg.type);
      }
    });

    ws.on('close', () => {
      clientSessions.delete(ws);
      console.log('Client disconnected');
    });
  });

  return clientSessions;
}

module.exports = { setupWebSocket };
