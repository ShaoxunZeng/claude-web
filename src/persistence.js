'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('./config');

const CLAUDE_WEB_DIR = path.join(os.homedir(), '.claude-web');
const RECENT_PATHS_FILE = path.join(CLAUDE_WEB_DIR, 'recent-paths.json');
const PHRASE_FILE = path.join(CLAUDE_WEB_DIR, 'quick-phrase.txt');

let recentPaths = [];
let quickPhrase = config.defaultPhrase || 'continue';

function loadRecentPaths() {
  try {
    const data = fs.readFileSync(RECENT_PATHS_FILE, 'utf-8');
    recentPaths = JSON.parse(data);
    if (!Array.isArray(recentPaths)) recentPaths = [];
  } catch (e) {
    recentPaths = [];
  }
}

function saveRecentPaths() {
  try {
    fs.mkdirSync(CLAUDE_WEB_DIR, { recursive: true });
    fs.writeFileSync(RECENT_PATHS_FILE, JSON.stringify(recentPaths, null, 2));
  } catch (e) {
    console.error('Failed to save recent paths:', e.message);
  }
}

function addRecentPath(p) {
  if (!p || p === os.homedir() || p === '/tmp') return;
  recentPaths = recentPaths.filter(x => x !== p);
  recentPaths.unshift(p);
  if (recentPaths.length > config.maxRecentPaths) {
    recentPaths = recentPaths.slice(0, config.maxRecentPaths);
  }
  saveRecentPaths();
}

function getRecentPaths() {
  return recentPaths;
}

function loadPhrase() {
  try {
    quickPhrase = fs.readFileSync(PHRASE_FILE, 'utf-8').trim() || config.defaultPhrase;
  } catch (e) {
    quickPhrase = config.defaultPhrase;
  }
}

function savePhrase(text) {
  try {
    fs.mkdirSync(CLAUDE_WEB_DIR, { recursive: true });
    fs.writeFileSync(PHRASE_FILE, text);
    quickPhrase = text;
  } catch (e) {}
}

function getPhrase() {
  return quickPhrase;
}

// Initialize on load
loadRecentPaths();
loadPhrase();

module.exports = {
  addRecentPath,
  getRecentPaths,
  getPhrase,
  savePhrase,
};
