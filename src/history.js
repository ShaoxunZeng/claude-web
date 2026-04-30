'use strict';

const path = require('path');
const fs = require('fs');
const config = require('./config');

/**
 * Scan history sessions from the configured history directory.
 * Returns the most recent 30 sessions sorted by modification time.
 */
function getHistorySessions() {
  const historyDir = config.historyDirAbsolute;
  const results = [];

  try {
    const projectDirs = fs.readdirSync(historyDir);
    for (let i = 0; i < projectDirs.length; i++) {
      const projName = projectDirs[i];
      const projPath = path.join(historyDir, projName);

      let stat;
      try { stat = fs.statSync(projPath); } catch (e) { continue; }
      if (!stat.isDirectory()) continue;

      let entries;
      try { entries = fs.readdirSync(projPath); } catch (e) { continue; }

      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j];
        if (!entry.endsWith('.jsonl')) continue;
        const sessionId = entry.replace('.jsonl', '');
        if (!/^[0-9a-f]{8}-/.test(sessionId)) continue;

        const jsonlPath = path.join(projPath, entry);
        let fileStat;
        try { fileStat = fs.statSync(jsonlPath); } catch (e) { continue; }

        // Read first lines to get cwd and first user message
        let summary = '';
        let cwd = '';
        try {
          const fd = fs.openSync(jsonlPath, 'r');
          const buf = Buffer.alloc(8192);
          fs.readSync(fd, buf, 0, 8192, 0);
          fs.closeSync(fd);
          const lines = buf.toString('utf-8').split('\n');
          for (let k = 0; k < lines.length && k < 8; k++) {
            if (!lines[k].trim()) continue;
            try {
              const line = JSON.parse(lines[k]);
              if (line.cwd && !cwd) cwd = line.cwd;
              if (line.type === 'user' && line.message && line.message.content && !summary) {
                const content = typeof line.message.content === 'string'
                  ? line.message.content
                  : JSON.stringify(line.message.content);
                summary = content.slice(0, 80);
              }
            } catch (e) {}
          }
        } catch (e) {}

        results.push({
          sessionId,
          projectPath: cwd || projName.replace(/^-/, '/').replace(/-/g, '/'),
          modifiedAt: fileStat.mtimeMs,
          summary,
        });
      }
    }
  } catch (e) {
    // History dir may not exist
  }

  results.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return results.slice(0, 30);
}

module.exports = { getHistorySessions };
