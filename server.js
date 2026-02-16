const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const querystring = require('querystring');

const ROOT = process.cwd();

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(ROOT, '.env'));

const IS_PROD = process.env.NODE_ENV === 'production';
const HOST = process.env.HOST || (IS_PROD ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(IS_PROD ? (process.env.PORT || 3000) : (process.env.PORT || 5501));
const DATA_DIR = path.join(ROOT, 'data');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;

const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const NOTIFY_TO_EMAIL = process.env.NOTIFY_TO_EMAIL || '';
const NOTIFY_FROM_EMAIL = process.env.NOTIFY_FROM_EMAIL || 'BONSU SPACE FOUNDATION <onboarding@resend.dev>';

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
const rateLimitStore = new Map();
const API_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key'
};

function ensureDataStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(MESSAGES_FILE)) fs.writeFileSync(MESSAGES_FILE, '[]', 'utf8');
}

function readMessages() {
  ensureDataStore();
  try {
    const raw = fs.readFileSync(MESSAGES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeMessages(messages) {
  ensureDataStore();
  fs.writeFileSync(MESSAGES_FILE, JSON.stringify(messages, null, 2), 'utf8');
}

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

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '';
}

function checkAndTrackRateLimit(ip) {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const history = rateLimitStore.get(ip) || [];
  const recent = history.filter((t) => t > windowStart);
  if (recent.length >= RATE_LIMIT_MAX) {
    rateLimitStore.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateLimitStore.set(ip, recent);
  return false;
}

function isHtmlRequest(req) {
  return (req.headers.accept || '').includes('text/html');
}

function getAdminKey(reqUrl, req) {
  return reqUrl.searchParams.get('key') || req.headers['x-admin-key'] || '';
}

function requireAdminAuth(reqUrl, req, res) {
  if (!ADMIN_KEY) {
    send(res, 503, JSON.stringify({ ok: false, error: 'ADMIN_KEY is not configured on server' }), {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_CORS_HEADERS
    });
    return false;
  }
  const key = getAdminKey(reqUrl, req);
  if (key !== ADMIN_KEY) {
    send(res, 401, JSON.stringify({ ok: false, error: 'unauthorized' }), {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_CORS_HEADERS
    });
    return false;
  }
  return true;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(messages) {
  const headers = ['id', 'createdAt', 'name', 'email', 'interest', 'message', 'ip', 'userAgent'];
  const lines = [headers.join(',')];
  for (const msg of messages) {
    const row = headers.map((h) => escapeCsvCell(msg[h]));
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

function parseMessageId(pathname) {
  const match = pathname.match(/^\/api\/messages\/(\d+)$/);
  if (!match) return null;
  return Number(match[1]);
}

function parseMessageAction(pathname) {
  const match = pathname.match(/^\/api\/messages\/(\d+)\/(read|delete)$/);
  if (!match) return null;
  return { id: Number(match[1]), action: match[2] };
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const contentType = (req.headers['content-type'] || '').toLowerCase();

      if (contentType.includes('application/json')) {
        try {
          resolve(JSON.parse(raw || '{}'));
        } catch {
          reject(new Error('Invalid JSON'));
        }
        return;
      }

      if (contentType.includes('application/x-www-form-urlencoded')) {
        resolve(querystring.parse(raw));
        return;
      }

      resolve({});
    });

    req.on('error', reject);
  });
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

function validateMessage(input) {
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim();
  const interest = String(input.interest || '').trim();
  const message = String(input.message || '').trim();
  const redirect = String(input.redirect || '/thank-you.html').trim() || '/thank-you.html';

  if (!name || !email || !message) {
    return { ok: false, error: 'name, email, and message are required' };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'invalid email format' };
  }

  return {
    ok: true,
    value: {
      name,
      email,
      interest,
      message,
      redirect
    }
  };
}

function normalizeImportedMessages(payload) {
  const source = Array.isArray(payload) ? payload : (Array.isArray(payload?.messages) ? payload.messages : []);
  const now = Date.now();
  const out = [];
  const usedIds = new Set();

  for (let i = 0; i < source.length; i += 1) {
    const raw = source[i] || {};
    const name = String(raw.name || '').trim();
    const email = String(raw.email || '').trim();
    const message = String(raw.message || '').trim();
    if (!name || !email || !message) continue;

    let idNum = Number(raw.id);
    if (!Number.isFinite(idNum) || idNum <= 0 || usedIds.has(idNum)) {
      idNum = now + i;
      while (usedIds.has(idNum)) idNum += 1;
    }
    usedIds.add(idNum);

    let createdAt = String(raw.createdAt || '').trim();
    if (!createdAt || Number.isNaN(Date.parse(createdAt))) {
      createdAt = new Date().toISOString();
    }

    out.push({
      id: idNum,
      createdAt,
      updatedAt: raw.updatedAt ? String(raw.updatedAt) : undefined,
      read: !!raw.read,
      name,
      email,
      interest: String(raw.interest || '').trim(),
      message,
      ip: String(raw.ip || '').trim(),
      userAgent: String(raw.userAgent || '').trim(),
      redirect: String(raw.redirect || '/thank-you.html').trim() || '/thank-you.html'
    });
  }

  out.sort((a, b) => Number(a.id) - Number(b.id));
  return out;
}

async function sendNewMessageNotification(entry) {
  if (!RESEND_API_KEY || !NOTIFY_TO_EMAIL) {
    return { ok: false, skipped: true };
  }

  const subject = `New Contact Message: ${entry.name}`;
  const text = [
    'New contact form submission received.',
    '',
    `Name: ${entry.name}`,
    `Email: ${entry.email}`,
    `Interest: ${entry.interest || '-'}`,
    `Message: ${entry.message}`,
    '',
    `Created: ${entry.createdAt}`,
    `IP: ${entry.ip}`
  ].join('\n');

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: NOTIFY_FROM_EMAIL,
      to: [NOTIFY_TO_EMAIL],
      subject,
      text
    })
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Resend API failed: ${resp.status} ${errText}`);
  }

  return { ok: true };
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${HOST}:${PORT}`);

  if (reqUrl.pathname.startsWith('/api/') && req.method === 'OPTIONS') {
    return send(res, 204, '', API_CORS_HEADERS);
  }

  if (reqUrl.pathname === '/api/health' && req.method === 'GET') {
    return send(res, 200, JSON.stringify({ ok: true, port: PORT, host: HOST }), {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_CORS_HEADERS
    });
  }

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

  if (reqUrl.pathname === '/api/contact' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const ip = getClientIp(req);
      const acceptsHtml = isHtmlRequest(req);

      if (checkAndTrackRateLimit(ip)) {
        if (acceptsHtml) {
          res.writeHead(303, { Location: '/contact.html?error=rate_limit' });
          res.end();
          return;
        }
        return send(res, 429, JSON.stringify({ ok: false, error: 'rate limit exceeded, try again later' }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      if (String(body.company || '').trim() !== '') {
        if (acceptsHtml) {
          const redirect = String(body.redirect || '/thank-you.html').trim() || '/thank-you.html';
          res.writeHead(303, { Location: redirect });
          res.end();
          return;
        }
        return send(res, 200, JSON.stringify({ ok: true, accepted: true }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      const check = validateMessage(body);
      if (!check.ok) {
        return send(res, 400, JSON.stringify({ ok: false, error: check.error }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      const messages = readMessages();
      const entry = {
        id: Date.now(),
        createdAt: new Date().toISOString(),
        read: false,
        ip,
        userAgent: req.headers['user-agent'] || '',
        ...check.value
      };
      messages.push(entry);
      writeMessages(messages);

      sendNewMessageNotification(entry).catch((err) => {
        console.error('Notification send failed:', err.message);
      });

      if (acceptsHtml) {
        res.writeHead(303, { Location: check.value.redirect });
        res.end();
        return;
      }

      return send(res, 200, JSON.stringify({ ok: true, id: entry.id }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    } catch {
      return send(res, 500, JSON.stringify({ ok: false, error: 'server error' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }
  }

  if (reqUrl.pathname === '/api/messages' && req.method === 'GET') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    const messages = readMessages();
    return send(res, 200, JSON.stringify({ ok: true, count: messages.length, messages }), {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_CORS_HEADERS
    });
  }

  if (reqUrl.pathname === '/api/messages.csv' && req.method === 'GET') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    const messages = readMessages();
    const csv = toCsv(messages);
    return send(res, 200, csv, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="contact-messages.csv"',
      ...API_CORS_HEADERS
    });
  }

  if (reqUrl.pathname === '/api/messages.backup.json' && req.method === 'GET') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    const messages = readMessages();
    return send(res, 200, JSON.stringify({ ok: true, exportedAt: new Date().toISOString(), count: messages.length, messages }, null, 2), {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="messages-backup.json"',
      ...API_CORS_HEADERS
    });
  }

  if (reqUrl.pathname === '/api/messages/import' && req.method === 'POST') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    try {
      const body = await parseBody(req);
      const mode = String(reqUrl.searchParams.get('mode') || body.mode || 'replace').toLowerCase();
      const imported = normalizeImportedMessages(body);

      if (!imported.length) {
        return send(res, 400, JSON.stringify({ ok: false, error: 'no valid messages found in import payload' }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      if (mode === 'append') {
        const existing = readMessages();
        const existingIds = new Set(existing.map((m) => Number(m.id)));
        const adjusted = imported.map((m, i) => {
          let id = Number(m.id);
          while (existingIds.has(id)) id += 1 + i;
          existingIds.add(id);
          return { ...m, id };
        });
        const next = [...existing, ...adjusted].sort((a, b) => Number(a.id) - Number(b.id));
        writeMessages(next);
        return send(res, 200, JSON.stringify({ ok: true, mode: 'append', imported: adjusted.length, total: next.length }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      writeMessages(imported);
      return send(res, 200, JSON.stringify({ ok: true, mode: 'replace', imported: imported.length, total: imported.length }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    } catch {
      return send(res, 500, JSON.stringify({ ok: false, error: 'server error during import' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }
  }

  if (reqUrl.pathname.startsWith('/api/messages/') && req.method === 'POST') {
    const parsed = parseMessageAction(reqUrl.pathname);
    if (parsed) {
      if (!requireAdminAuth(reqUrl, req, res)) return;
      const messages = readMessages();
      const idx = messages.findIndex((m) => Number(m.id) === parsed.id);
      if (idx === -1) {
        return send(res, 404, JSON.stringify({ ok: false, error: 'message not found' }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      if (parsed.action === 'delete') {
        const [deleted] = messages.splice(idx, 1);
        writeMessages(messages);
        return send(res, 200, JSON.stringify({ ok: true, deletedId: deleted.id }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }

      try {
        const body = await parseBody(req);
        const readValue = body.read;
        const read = String(readValue).toLowerCase() === 'true' || readValue === true || readValue === '1';
        messages[idx].read = read;
        messages[idx].updatedAt = new Date().toISOString();
        writeMessages(messages);
        return send(res, 200, JSON.stringify({ ok: true, message: messages[idx] }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      } catch {
        return send(res, 500, JSON.stringify({ ok: false, error: 'server error' }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }
    }
  }

  if (reqUrl.pathname.startsWith('/api/messages/') && req.method === 'PATCH') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    const id = parseMessageId(reqUrl.pathname);
    if (!id) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'invalid message id' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }

    try {
      const body = await parseBody(req);
      const readValue = body.read;
      const read = String(readValue).toLowerCase() === 'true' || readValue === true || readValue === '1';
      const messages = readMessages();
      const idx = messages.findIndex((m) => Number(m.id) === id);
      if (idx === -1) {
        return send(res, 404, JSON.stringify({ ok: false, error: 'message not found' }), {
          'Content-Type': 'application/json; charset=utf-8',
          ...API_CORS_HEADERS
        });
      }
      messages[idx].read = read;
      messages[idx].updatedAt = new Date().toISOString();
      writeMessages(messages);
      return send(res, 200, JSON.stringify({ ok: true, message: messages[idx] }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    } catch {
      return send(res, 500, JSON.stringify({ ok: false, error: 'server error' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }
  }

  if (reqUrl.pathname.startsWith('/api/messages/') && req.method === 'DELETE') {
    if (!requireAdminAuth(reqUrl, req, res)) return;
    const id = parseMessageId(reqUrl.pathname);
    if (!id) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'invalid message id' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }
    const messages = readMessages();
    const idx = messages.findIndex((m) => Number(m.id) === id);
    if (idx === -1) {
      return send(res, 404, JSON.stringify({ ok: false, error: 'message not found' }), {
        'Content-Type': 'application/json; charset=utf-8',
        ...API_CORS_HEADERS
      });
    }
    const [deleted] = messages.splice(idx, 1);
    writeMessages(messages);
    return send(res, 200, JSON.stringify({ ok: true, deletedId: deleted.id }), {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_CORS_HEADERS
    });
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

try {
  fs.watch(ROOT, { recursive: true }, (eventType, filename) => {
    if (!filename) return;
    if (filename.includes('node_modules') || filename.startsWith('.git')) return;
    broadcastReload();
  });
} catch {
  // Fallback when recursive watch is unavailable.
}

ensureDataStore();

server.listen(PORT, HOST, () => {
  console.log(`Backend + dev server running at http://${HOST}:${PORT}`);
  console.log(`Contact API: POST http://${HOST}:${PORT}/api/contact`);
  console.log('Live reload is enabled. Save any file to refresh the browser.');
  if (!ADMIN_KEY) {
    console.log('WARNING: ADMIN_KEY is not configured. Admin endpoints are disabled until you set it.');
  }
  if (RESEND_API_KEY && NOTIFY_TO_EMAIL) {
    console.log(`Email notifications enabled -> ${NOTIFY_TO_EMAIL}`);
  } else {
    console.log('Email notifications are disabled. Set RESEND_API_KEY and NOTIFY_TO_EMAIL to enable.');
  }
});
