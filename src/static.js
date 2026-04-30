'use strict';

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
};

/**
 * Create a pre-gzip static file serving middleware.
 * @param {string} publicDir - Path to public directory
 * @param {string[]} filesToPrecompress - Relative paths to pre-compress
 * @returns {Function} Express middleware
 */
function createStaticMiddleware(publicDir, filesToPrecompress) {
  const gzipCache = new Map();

  // Pre-compress specified files
  filesToPrecompress.forEach(f => {
    const filePath = path.resolve(f);
    try {
      const content = fs.readFileSync(filePath);
      const gzipped = zlib.gzipSync(content, { level: 9 });
      gzipCache.set(filePath, { raw: content, gzipped });
    } catch (e) {}
  });

  return function serveStatic(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    const filePath = path.join(publicDir, req.path === '/' ? 'index.html' : req.path);
    const cached = gzipCache.get(filePath);
    if (!cached) return next();

    const ext = path.extname(filePath);
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const acceptEncoding = req.headers['accept-encoding'] || '';
    const isVendor = req.path.startsWith('/vendor/');

    res.setHeader('Cache-Control', isVendor ? 'public, max-age=2592000, immutable' : 'public, max-age=120');
    res.setHeader('Content-Type', contentType);

    if (acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', cached.gzipped.length);
      res.setHeader('Vary', 'Accept-Encoding');
      res.end(cached.gzipped);
    } else {
      res.setHeader('Content-Length', cached.raw.length);
      res.end(cached.raw);
    }
  };
}

module.exports = { createStaticMiddleware };
