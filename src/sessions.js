'use strict';

const { EventEmitter } = require('events');
const pty = require('node-pty');
const { v4: uuidv4 } = require('uuid');
const config = require('./config');
const persistence = require('./persistence');

class SessionManager extends EventEmitter {
  constructor() {
    super();
    this._sessions = new Map();
  }

  /**
   * Create a new PTY session.
   * @param {object} opts
   * @param {string} [opts.name] - Session display name
   * @param {string} [opts.cwd] - Working directory
   * @param {string} [opts.cmd] - Command key (e.g. 'claude', 'codex')
   * @param {string} [opts.resumeSessionId] - Session ID to resume
   * @returns {object|null} session object or null on failure
   */
  create({ name, cwd, cmd, resumeSessionId } = {}) {
    const id = uuidv4();
    const cols = config.terminal.cols;
    const rows = config.terminal.rows;
    const workingDir = cwd || process.env.HOME || '/tmp';

    // Resolve command from config
    const cmdKey = cmd && config.commands[cmd] ? cmd : config.defaultCommand;
    const cmdConfig = config.commands[cmdKey];
    const command = cmdConfig.path;

    // Build args
    let spawnArgs = cmdConfig.args ? cmdConfig.args.slice() : [];
    if (cmdKey === 'claude' && resumeSessionId) {
      spawnArgs.push('--resume', resumeSessionId);
    }

    // Build the full command string to execute inside the user's shell
    // This ensures aliases, nvm, PATH etc. are all available
    const escapedArgs = spawnArgs.map(a => `'${a.replace(/'/g, "'\\''")}'`);
    const fullCmd = [command, ...escapedArgs].join(' ');

    // Spawn the user's login shell with -i -l -c to get full environment
    const userShell = process.env.SHELL || '/bin/zsh';

    let ptyProcess;
    try {
      ptyProcess = pty.spawn(userShell, ['-i', '-l', '-c', fullCmd], {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: workingDir,
        env: {
          ...process.env,
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
        },
      });
    } catch (err) {
      console.error(`Failed to spawn session:`, err.message);
      return null;
    }

    const session = {
      id,
      pty: ptyProcess,
      name: name || `Session ${this._sessions.size + 1}`,
      cmd: command,
      cwd: workingDir,
      createdAt: new Date().toISOString(),
      buffer: '',
    };

    ptyProcess.onData((data) => {
      session.buffer += data;
      if (session.buffer.length > config.terminal.bufferSize) {
        session.buffer = session.buffer.slice(-config.terminal.bufferSize);
      }
      this.emit('data', id, data);
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      this.emit('exit', id, exitCode, signal);
      this._sessions.delete(id);
    });

    // Save path to recent list
    persistence.addRecentPath(workingDir);

    this._sessions.set(id, session);
    return this._getPublicSession(session);
  }

  /**
   * Destroy a session by killing its PTY.
   */
  destroy(id) {
    const session = this._sessions.get(id);
    if (session) {
      session.pty.kill();
      this._sessions.delete(id);
      return true;
    }
    return false;
  }

  /**
   * Write data to a session's PTY.
   */
  write(id, data) {
    const session = this._sessions.get(id);
    if (session && session.pty) {
      session.pty.write(data);
    }
  }

  /**
   * Resize a session's PTY.
   */
  resize(id, cols, rows) {
    const session = this._sessions.get(id);
    if (session && session.pty && cols && rows) {
      session.pty.resize(cols, rows);
    }
  }

  /**
   * Get session by ID (internal, includes buffer).
   */
  get(id) {
    return this._sessions.get(id) || null;
  }

  /**
   * Get buffer content for a session.
   */
  getBuffer(id) {
    const session = this._sessions.get(id);
    return session ? session.buffer : '';
  }

  /**
   * Get working directory for a session.
   */
  getCwd(id) {
    const session = this._sessions.get(id);
    return session ? session.cwd : null;
  }

  /**
   * List all active sessions (public info only).
   */
  list() {
    return Array.from(this._sessions.values()).map(s => this._getPublicSession(s));
  }

  /**
   * Check if any sessions exist.
   */
  get size() {
    return this._sessions.size;
  }

  /**
   * Check if a session exists.
   */
  has(id) {
    return this._sessions.has(id);
  }

  /**
   * Get any session (first one).
   */
  first() {
    if (this._sessions.size === 0) return null;
    const session = this._sessions.values().next().value;
    return this._getPublicSession(session);
  }

  /**
   * Kill all sessions (for graceful shutdown).
   */
  destroyAll() {
    this._sessions.forEach(s => s.pty.kill());
    this._sessions.clear();
  }

  _getPublicSession(session) {
    return {
      id: session.id,
      name: session.name,
      cmd: session.cmd,
      cwd: session.cwd,
      createdAt: session.createdAt,
    };
  }
}

module.exports = SessionManager;
