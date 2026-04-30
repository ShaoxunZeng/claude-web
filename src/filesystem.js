'use strict';

const path = require('path');
const fs = require('fs');

/**
 * List files in a directory.
 * @param {string} dirPath - Absolute path to directory
 * @returns {{ path: string, entries: Array, error?: string }}
 */
function listFiles(dirPath) {
  try {
    dirPath = path.resolve(dirPath);
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const result = [];

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.name.startsWith('.')) continue; // skip hidden files
      const entryPath = path.join(dirPath, e.name);
      let size = 0;
      if (e.isFile()) {
        try { size = fs.statSync(entryPath).size; } catch (err) {}
      }
      result.push({
        name: e.name,
        type: e.isDirectory() ? 'dir' : 'file',
        size,
      });
    }

    // Sort: dirs first, then files, alphabetically
    result.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { path: dirPath, entries: result };
  } catch (err) {
    return { path: dirPath, entries: [], error: err.message };
  }
}

/**
 * Read file content (up to 100KB).
 * @param {string} filePath - Absolute path to file
 * @returns {{ path: string, content: string, size: number, truncated: boolean, error?: string }}
 */
function readFile(filePath) {
  try {
    filePath = path.resolve(filePath);
    const stat = fs.statSync(filePath);
    const maxSize = 100 * 1024; // 100KB
    const truncated = stat.size > maxSize;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(stat.size, maxSize));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);

    return {
      path: filePath,
      content: buf.toString('utf-8'),
      size: stat.size,
      truncated,
    };
  } catch (err) {
    return { path: filePath, content: '', error: err.message };
  }
}

/**
 * Save an uploaded file (base64-encoded).
 * @param {string} name - Original filename
 * @param {string} base64Data - Base64-encoded file content
 * @param {string} uploadsDir - Directory to save uploads to
 * @returns {{ path: string, name: string, error?: string }}
 */
function uploadFile(name, base64Data, uploadsDir) {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch (e) {}

  // Sanitize filename
  let safeName = (name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  const timestamp = Date.now();
  const savedName = timestamp + '-' + safeName;
  const filePath = path.join(uploadsDir, savedName);

  try {
    const data = Buffer.from(base64Data, 'base64');
    fs.writeFileSync(filePath, data);
    return { path: path.resolve(filePath), name: savedName };
  } catch (e) {
    return { path: '', name: '', error: e.message };
  }
}

module.exports = { listFiles, readFile, uploadFile };
