/**
 * Safar & Saloon - Zero-Dependency Static & Audio Range Streaming Server
 * Serves application assets, provides health check endpoints (`/api/health`, `/health`),
 * enforces directory-traversal protection, and supports RFC 7233 byte-range audio requests.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

/** Server listening port (defaults to 3000 when PORT env var is unset) */
const PORT = parseInt(process.env.PORT, 10) || 3000;
const ROOT = __dirname;

/** Supported static asset MIME content types */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};

/**
 * Parse a single HTTP `Range: bytes=...` header according to RFC 7233.
 * Supports `bytes=start-end`, open-ended `bytes=start-`, and suffix `bytes=-length`.
 * @param {string} rangeHeader Raw Range header value.
 * @param {number} totalSize Total asset byte length.
 * @returns {{ start: number, end: number } | null} Validated inclusive byte bounds or null.
 */
function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=') || totalSize <= 0) return null;
  const spec = rangeHeader.slice(6).trim();
  if (!spec || spec.includes(',')) return null;

  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return null;

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  // Suffix-byte-range-spec: bytes=-<suffix-length>
  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) return null;
    const suffixLen = parseInt(endStr, 10);
    if (suffixLen <= 0) return null;
    return {
      start: Math.max(0, totalSize - suffixLen),
      end: totalSize - 1
    };
  }

  if (!/^\d+$/.test(startStr)) return null;
  const start = parseInt(startStr, 10);
  const end = endStr === '' ? totalSize - 1 : (/^\d+$/.test(endStr) ? parseInt(endStr, 10) : NaN);

  if (isNaN(start) || isNaN(end) || start < 0 || start >= totalSize || end >= totalSize || start > end) {
    return null;
  }

  return { start, end };
}

const server = http.createServer((req, res) => {
  // Method validation
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {
      'Content-Type': 'application/json',
      'Allow': 'GET, HEAD',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  // Normalize URL
  let parsedUrl = req.url.split('?')[0];

  // Health check endpoint
  if (parsedUrl === '/api/health' || parsedUrl === '/health') {
    const payload = JSON.stringify({
      status: 'ok',
      service: 'safar-and-saloon',
      version: '1.0.0',
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });

    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff'
    });

    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(payload);
    }
    return;
  }

  // Prevent directory traversal and null-byte injection
  if (req.url.includes('..') || req.url.includes('%2e') || req.url.includes('%2E') || req.url.includes('%00') || req.url.includes('\0')) {
    const forbiddenPayload = '403 Forbidden';
    res.writeHead(403, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(forbiddenPayload),
      'Access-Control-Allow-Origin': '*'
    });
    res.end(forbiddenPayload);
    return;
  }

  // Default root path to index.html
  if (parsedUrl === '/' || parsedUrl === '') {
    parsedUrl = '/index.html';
  }

  // Resolve relative path safely inside ROOT to block traversal attempts
  const relativePath = path.normalize(parsedUrl).replace(/^[\\\/]+/, '');
  const filePath = path.join(ROOT, relativePath);

  if (!filePath.startsWith(ROOT)) {
    const forbiddenPayload = '403 Forbidden';
    res.writeHead(403, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(forbiddenPayload),
      'Access-Control-Allow-Origin': '*'
    });
    res.end(forbiddenPayload);
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const notFoundPayload = '404 Not Found';
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(notFoundPayload),
        'Access-Control-Allow-Origin': '*'
      });
      res.end(notFoundPayload);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const totalSize = stats.size;
    const rangeHeader = req.headers.range;

    // Handle HTTP Range Requests (RFC 7233) for Audio/Video seeking
    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const range = parseByteRange(rangeHeader, totalSize);

      if (!range) {
        res.writeHead(416, {
          'Content-Range': `bytes */${totalSize}`,
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end('416 Range Not Satisfiable');
        return;
      }

      const { start, end } = range;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Content-Type-Options': 'nosniff'
      });

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
        }
        res.end();
      });
      res.on('close', () => {
        stream.destroy();
      });
      stream.pipe(res);
      return;
    }

    // Standard 200 OK Response
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': totalSize,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'X-Content-Type-Options': 'nosniff'
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
      }
      res.end();
    });
    res.on('close', () => {
      stream.destroy();
    });
    stream.pipe(res);
  });
});

/**
 * Start HTTP server only when executed directly (skipped during unit test imports)
 */
if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Safar & Saloon is live at: http://localhost:${PORT}`);
  });

  // Graceful shutdown handlers for container/process signals
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
  });

  process.on('SIGINT', () => {
    server.close(() => process.exit(0));
  });
}

module.exports = server;
