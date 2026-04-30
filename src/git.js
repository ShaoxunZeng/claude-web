'use strict';

const { execSync } = require('child_process');

/**
 * Get git status (changed files) for a working directory.
 * @param {string} cwd - Working directory
 * @returns {{ cwd: string, files: Array<{status: string, name: string}>, error?: string }}
 */
function getStatus(cwd) {
  try {
    const output = execSync('git status --porcelain', { cwd, timeout: 5000 }).toString();
    const files = [];
    const lines = output.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.length < 4) continue;
      let status = line.substring(0, 2).replace(/ /g, '');
      const fileName = line.substring(3);
      if (!status) status = 'M';
      files.push({ status, name: fileName });
    }

    return { cwd, files };
  } catch (err) {
    return { cwd, files: [], error: err.message };
  }
}

/**
 * Get git diff for a specific file.
 * @param {string} cwd - Working directory
 * @param {string} file - Relative file path
 * @returns {{ file: string, diff: string, error?: string }}
 */
function getDiff(cwd, file) {
  const safeFile = file.replace(/'/g, "'\\''");

  try {
    let diff = '';

    try {
      diff = execSync("git diff HEAD -- '" + safeFile + "'", { cwd, timeout: 5000 }).toString();
    } catch (e) {}

    if (!diff) {
      try {
        diff = execSync("git diff -- '" + safeFile + "'", { cwd, timeout: 5000 }).toString();
      } catch (e) {}
    }

    if (!diff) {
      try {
        diff = execSync("cat '" + safeFile + "'", { cwd, timeout: 5000 }).toString();
        diff = '+++ new file: ' + file + '\n' + diff;
      } catch (e) {
        diff = '(no diff available)';
      }
    }

    // Truncate large diffs
    if (diff.length > 100 * 1024) {
      diff = diff.substring(0, 100 * 1024) + '\n... (truncated)';
    }

    return { file, diff };
  } catch (err) {
    return { file, diff: '', error: err.message };
  }
}

module.exports = { getStatus, getDiff };
