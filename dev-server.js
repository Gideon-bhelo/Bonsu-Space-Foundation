const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 5500);
const ROOT = process.cwd();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const clients = new Set();

function safeResolvePath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const normalized = path.normalize(decoded).replace(/^([.][.][/\\])+/, '');
  const target = path.join(ROOT, normalized);
  if (!target.startsWith(ROOT)) return null;
  return target;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function injectLiveReload(html) {
  const snippet = `\n<script>\n(() => {\n  const es = new EventSource('/__dev/events');\n  es.addEventListener('reload', () => window.location.reload());\n})();\n</script>\n`;
  const idx = html.lastIndexOf('</body>');
  if (idx === -1) return html + snippet;
  return html.slice(0, idx) + snippet + html.slice(idx);
}

function broadcastReload() {
  for (const res of clients) {
    try {
      res.write('event: reload\\ndata: now\\n\\n');
    } catch {
      clients.delete(res);
    }
  }
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, `http://${HOST}:${PORT}`);

  if (reqUrl.pathname === '/__dev/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    res.write('event: connected\\ndata: ok\\n\\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  let pathname = reqUrl.pathname;
  if (pathname === '/') pathname = '/index.html';

  const filePath = safeResolvePath(pathname);
  if (!filePath) {
    return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';

    if (ext === '.html') {
      fs.readFile(filePath, 'utf8', (readErr, data) => {
        if (readErr) {
          return send(res, 500, 'Server Error', { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        const withReload = injectLiveReload(data);
        send(res, 200, withReload, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      });
      return;
    }

    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
    fs.createReadStream(filePath).pipe(res);
  });
});

fs.watch(ROOT, { recursive: true }, (eventType, filename) => {
  if (!filename) return;
  if (filename.includes('node_modules') || filename.startsWith('.git')) return;
  broadcastReload();
});

server.listen(PORT, HOST, () => {
  console.log(`Dev server running at http://${HOST}:${PORT}`);
  console.log('Live reload is enabled. Save any file to refresh the browser.');
});
