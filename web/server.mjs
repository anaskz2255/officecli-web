import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.resolve(process.env.OFFICECLI_WEB_DATA_DIR || path.join(__dirname, 'data'));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const AUTH_TOKEN = (process.env.OFFICECLI_WEB_TOKEN || '').trim();
const COOKIE_NAME = 'officecli_session';
const SESSION_SECRET = process.env.OFFICECLI_WEB_SECRET || (AUTH_TOKEN ? crypto.createHash('sha256').update(`officecli:${AUTH_TOKEN}`).digest('hex') : crypto.randomBytes(32).toString('hex'));

const ALLOWED_EXTS = new Set(['.docx', '.xlsx', '.pptx']);
const MAX_UPLOAD_BYTES = Number(process.env.OFFICECLI_WEB_MAX_UPLOAD || 50 * 1024 * 1024);
const CLI_TIMEOUT_MS = Number(process.env.OFFICECLI_WEB_TIMEOUT_MS || 45000);
const ALLOWED_VIEW_MODES = new Set(['outline', 'stats', 'issues', 'text', 'annotated', 'html']);
const ALLOWED_CLI_COMMANDS = new Set([
  'create', 'view', 'get', 'query', 'validate', 'add', 'set', 'replace',
  'remove', 'dump', 'info', 'help', 'version', '--version', '--help'
]);
const BLOCKED_CLI_FLAGS = new Set(['--browser', '--watch', '--output-dir']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="16" fill="#0b6bcb"/>
  <path d="M18 16h20l8 8v24a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2V18a2 2 0 0 1 2-2z" fill="#fff" fill-opacity="0.96"/>
  <path d="M38 16v8h8" fill="#dbeafe"/>
  <rect x="23" y="30" width="18" height="3.2" rx="1.6" fill="#0b6bcb"/>
  <rect x="23" y="36.5" width="14" height="3.2" rx="1.6" fill="#3b82f6"/>
  <rect x="23" y="43" width="10" height="3.2" rx="1.6" fill="#93c5fd"/>
</svg>`;

const MOBILE_FIT_STYLE = `<style id="officecli-web-mobile-fit">
  html, body {
    max-width: 100% !important;
    overflow-x: hidden !important;
    box-sizing: border-box !important;
  }
  *, *::before, *::after {
    box-sizing: border-box !important;
  }
  body {
    padding: 10px !important;
    margin: 0 !important;
  }
  .page, .doc-page, [class*="page"], .container, main, article {
    max-width: 100% !important;
    width: 100% !important;
    margin-left: 0 !important;
    margin-right: 0 !important;
    padding-left: 14px !important;
    padding-right: 14px !important;
    min-width: 0 !important;
    box-shadow: none !important;
  }
  table {
    max-width: 100% !important;
    display: block !important;
    overflow-x: auto !important;
    -webkit-overflow-scrolling: touch !important;
  }
  img, svg, canvas, video {
    max-width: 100% !important;
    height: auto !important;
  }
  pre, code {
    white-space: pre-wrap !important;
    word-break: break-word !important;
  }
</style>`;

function resolveOfficeCliBin() {
  if (process.env.OFFICECLI_BIN) {
    return process.env.OFFICECLI_BIN;
  }
  const candidates = [
    path.join(REPO_ROOT, 'src/officecli/bin/Release/net10.0/linux-x64/officecli'),
    path.join(REPO_ROOT, 'src/officecli/bin/Release/net10.0/officecli'),
    path.join(REPO_ROOT, 'src/officecli/bin/Debug/net10.0/linux-x64/officecli'),
    '/usr/local/bin/officecli',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'officecli';
}

const OFFICECLI_BIN = resolveOfficeCliBin();

// Per-file mutex to avoid concurrent edits corrupting a document
const fileLocks = new Map();
async function withFileLock(key, fn) {
  const prev = fileLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const chain = prev.then(() => current);
  fileLocks.set(key, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (fileLocks.get(key) === chain) {
      fileLocks.delete(key);
    }
  }
}

async function runOfficeCli(args, { timeout = CLI_TIMEOUT_MS } = {}) {
  const env = {
    ...process.env,
    OFFICECLI_NO_AUTO_RESIDENT: '1',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  };
  try {
    const { stdout, stderr } = await execFileAsync(OFFICECLI_BIN, args, {
      cwd: DATA_DIR,
      env,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, exitCode: 0, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    return {
      ok: false,
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || 'officecli execution failed',
    };
  }
}

function sanitizeFileName(rawName) {
  if (typeof rawName !== 'string') return null;
  const base = path.basename(rawName.trim()).replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '-');
  if (!base || base === '.' || base === '..') return null;
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) return null;
  if (base.length > 120) return null;
  return base;
}

function resolveDataFile(name) {
  const safe = sanitizeFileName(name);
  if (!safe) return null;
  const full = path.resolve(DATA_DIR, safe);
  if (!full.startsWith(DATA_DIR + path.sep)) return null;
  return { name: safe, path: full };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    ...extraHeaders,
  });
  res.end(buf);
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function signSession(exp) {
  const payload = String(exp);
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(expStr).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function timingSafeEqualsStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAuthenticated(req) {
  if (!AUTH_TOKEN) return true;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (timingSafeEqualsStr(bearer, AUTH_TOKEN)) return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  return verifySession(cookies[COOKIE_NAME]);
}

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto === 'https' || Boolean(req.socket?.encrypted);
}

function setSessionCookie(req, res) {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const val = encodeURIComponent(signSession(exp));
  const attrs = [
    `${COOKIE_NAME}=${val}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${30 * 24 * 60 * 60}`,
  ];
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req, res) {
  const attrs = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function tryParseJson(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function tokenizeCommand(input) {
  const tokens = [];
  let current = '';
  let quote = null;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (quote) {
    throw Object.assign(new Error('Unclosed quote in command'), { statusCode: 400 });
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function validateAndRewriteCliArgs(rawArgs) {
  if (!Array.isArray(rawArgs) || rawArgs.length === 0) {
    throw Object.assign(new Error('Command arguments are required'), { statusCode: 400 });
  }
  const args = rawArgs.map((a) => String(a));
  if (args[0] === 'officecli') args.shift();
  if (args.length === 0) {
    throw Object.assign(new Error('Empty command'), { statusCode: 400 });
  }
  const cmd = args[0].toLowerCase();
  if (!ALLOWED_CLI_COMMANDS.has(cmd)) {
    throw Object.assign(new Error(`Command "${cmd}" is blocked in web mode`), { statusCode: 403 });
  }
  for (const tok of args) {
    if (BLOCKED_CLI_FLAGS.has(tok.toLowerCase())) {
      throw Object.assign(new Error(`Flag "${tok}" is blocked in web mode`), { statusCode: 403 });
    }
    if (tok.includes('\0')) {
      throw Object.assign(new Error('Null byte in argument'), { statusCode: 400 });
    }
  }
  // If the command operates on a file as args[1], ensure it stays inside DATA_DIR
  if (!['help', 'version', '--version', '--help'].includes(cmd) && args.length >= 2) {
    const fileArg = args[1];
    if (!fileArg.startsWith('-')) {
      const target = resolveDataFile(fileArg);
      if (!target) {
        throw Object.assign(new Error(`Invalid or disallowed document filename: ${fileArg}`), { statusCode: 400 });
      }
      args[1] = target.path;
    }
  }
  return { cmd, args };
}

async function listDocuments() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const entries = await fsp.readdir(DATA_DIR, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) continue;
    const full = path.join(DATA_DIR, entry.name);
    const stat = await fsp.stat(full);
    files.push({
      name: entry.name,
      ext: ext.slice(1),
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    });
  }
  files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return files;
}

function injectMobileFitCss(html) {
  if (!html) return html;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${MOBILE_FIT_STYLE}\n</head>`);
  }
  return `${MOBILE_FIT_STYLE}\n${html}`;
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const decoded = decodeURIComponent(safePath);
  const fullPath = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== path.join(PUBLIC_DIR, 'index.html')) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  try {
    const stat = await fsp.stat(fullPath);
    if (!stat.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fullPath).pipe(res);
  } catch {
    sendText(res, 404, 'Not found');
  }
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (pathname === '/api/auth/status' && method === 'GET') {
    return sendJson(res, 200, {
      authRequired: Boolean(AUTH_TOKEN),
      authenticated: isAuthenticated(req),
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!AUTH_TOKEN) {
      return sendJson(res, 200, { ok: true, authRequired: false });
    }
    const body = await readJsonBody(req);
    const token = String(body.token || body.passcode || '').trim();
    if (!timingSafeEqualsStr(token, AUTH_TOKEN)) {
      return sendJson(res, 401, { ok: false, error: 'Invalid passcode' });
    }
    setSessionCookie(req, res);
    return sendJson(res, 200, { ok: true, authenticated: true });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    clearSessionCookie(req, res);
    return sendJson(res, 200, { ok: true });
  }

  if (!isAuthenticated(req)) {
    return sendJson(res, 401, { ok: false, error: 'Authentication required' });
  }

  if (pathname === '/api/info' && method === 'GET') {
    const version = await runOfficeCli(['--version']);
    return sendJson(res, 200, {
      ok: true,
      version: (version.stdout || version.stderr || 'unknown').trim(),
      bin: path.basename(OFFICECLI_BIN),
      dataDir: DATA_DIR,
      authRequired: Boolean(AUTH_TOKEN),
    });
  }

  if (pathname === '/api/files' && method === 'GET') {
    const files = await listDocuments();
    return sendJson(res, 200, { ok: true, files });
  }

  if (pathname === '/api/files' && method === 'POST') {
    const body = await readJsonBody(req);
    const rawName = String(body.name || '').trim();
    const ext = String(body.type || path.extname(rawName).replace(/^\./, '') || 'docx').toLowerCase().replace(/^\./, '');
    if (!ALLOWED_EXTS.has(`.${ext}`)) {
      return sendJson(res, 400, { ok: false, error: 'Type must be docx, xlsx, or pptx' });
    }
    const fileName = rawName.toLowerCase().endsWith(`.${ext}`) ? rawName : `${rawName || `untitled-${Date.now()}`}.${ext}`;
    const target = resolveDataFile(fileName);
    if (!target) {
      return sendJson(res, 400, { ok: false, error: 'Invalid filename' });
    }
    return withFileLock(target.name, async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      const exists = fs.existsSync(target.path);
      if (exists && !body.overwrite) {
        return sendJson(res, 409, { ok: false, error: `File "${target.name}" already exists` });
      }
      if (exists && body.overwrite) {
        await fsp.unlink(target.path);
      }
      const r = await runOfficeCli(['create', target.path]);
      if (!r.ok) {
        return sendJson(res, 500, { ok: false, error: r.stderr || r.stdout || 'Failed to create file' });
      }
      const stat = await fsp.stat(target.path);
      return sendJson(res, 201, {
        ok: true,
        file: {
          name: target.name,
          ext,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        },
        output: r.stdout.trim(),
      });
    });
  }

  // Raw binary upload: PUT /api/files/upload?name=report.docx
  if ((pathname === '/api/files/upload' && (method === 'PUT' || method === 'POST'))) {
    const rawName = url.searchParams.get('name') || String(req.headers['x-file-name'] || '');
    const target = resolveDataFile(decodeURIComponent(rawName));
    if (!target) {
      return sendJson(res, 400, { ok: false, error: 'Provide a valid .docx, .xlsx, or .pptx filename via ?name=' });
    }
    const data = await readBody(req, MAX_UPLOAD_BYTES);
    if (!data.length) {
      return sendJson(res, 400, { ok: false, error: 'Uploaded file is empty' });
    }
    return withFileLock(target.name, async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      await fsp.writeFile(target.path, data);
      const stat = await fsp.stat(target.path);
      return sendJson(res, 201, {
        ok: true,
        file: {
          name: target.name,
          ext: path.extname(target.name).slice(1).toLowerCase(),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        },
      });
    });
  }

  // Safe allowlisted CLI runner
  if (pathname === '/api/cli' && method === 'POST') {
    const body = await readJsonBody(req);
    const rawArgs = Array.isArray(body.args)
      ? body.args
      : typeof body.command === 'string'
        ? tokenizeCommand(body.command)
        : [];
    const { cmd, args } = validateAndRewriteCliArgs(rawArgs);
    const lockKey = args[1] && !args[1].startsWith('-') ? path.basename(args[1]) : '__cli__';
    return withFileLock(lockKey, async () => {
      const r = await runOfficeCli(args);
      return sendJson(res, r.ok ? 200 : 400, {
        ok: r.ok,
        command: cmd,
        exitCode: r.exitCode,
        stdout: r.stdout,
        stderr: r.stderr,
        json: tryParseJson(r.stdout),
      });
    });
  }

  // File-scoped endpoints: /api/files/:name[/action]
  const match = pathname.match(/^\/api\/files\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) {
    return sendJson(res, 404, { ok: false, error: 'API route not found' });
  }
  const target = resolveDataFile(decodeURIComponent(match[1]));
  if (!target) {
    return sendJson(res, 400, { ok: false, error: 'Invalid filename' });
  }
  const action = match[2] || '';

  if (!action && method === 'DELETE') {
    return withFileLock(target.name, async () => {
      if (!fs.existsSync(target.path)) {
        return sendJson(res, 404, { ok: false, error: 'File not found' });
      }
      await fsp.unlink(target.path);
      return sendJson(res, 200, { ok: true, deleted: target.name });
    });
  }

  if (action === 'download' && (method === 'GET' || method === 'HEAD')) {
    if (!fs.existsSync(target.path)) {
      return sendJson(res, 404, { ok: false, error: 'File not found' });
    }
    const stat = await fsp.stat(target.path);
    const ext = path.extname(target.name).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="${target.name.replace(/"/g, '')}"`,
      'Cache-Control': 'no-store',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(target.path).pipe(res);
    return;
  }

  if (!fs.existsSync(target.path)) {
    return sendJson(res, 404, { ok: false, error: 'File not found' });
  }

  if (action === 'preview' && method === 'GET') {
    const fit = url.searchParams.get('fit') === '1';
    const r = await runOfficeCli(['view', target.path, 'html']);
    if (!r.ok) {
      return sendText(
        res,
        500,
        `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>Preview failed</h3><pre>${(r.stderr || r.stdout).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre></body></html>`,
        'text/html; charset=utf-8'
      );
    }
    const html = fit ? injectMobileFitCss(r.stdout) : r.stdout;
    return sendText(res, 200, html, 'text/html; charset=utf-8', {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  if (action === 'view' && method === 'GET') {
    const mode = (url.searchParams.get('mode') || 'outline').toLowerCase();
    if (!ALLOWED_VIEW_MODES.has(mode)) {
      return sendJson(res, 400, { ok: false, error: `Unsupported view mode: ${mode}` });
    }
    const args = ['view', target.path, mode];
    if (url.searchParams.get('maxLines')) {
      args.push('--max-lines', String(Math.min(2000, Math.max(1, Number(url.searchParams.get('maxLines')) || 200))));
    }
    const r = await runOfficeCli(args);
    return sendJson(res, r.ok ? 200 : 500, {
      ok: r.ok,
      mode,
      stdout: r.stdout,
      stderr: r.stderr,
    });
  }

  if (action === 'validate' && method === 'GET') {
    const r = await runOfficeCli(['validate', target.path, '--json']);
    return sendJson(res, r.ok ? 200 : 400, {
      ok: r.ok,
      result: tryParseJson(r.stdout),
      stdout: r.stdout,
      stderr: r.stderr,
    });
  }

  if (action === 'get' && method === 'GET') {
    const docPath = url.searchParams.get('path') || '/';
    const depth = String(Math.min(6, Math.max(0, Number(url.searchParams.get('depth') || 2))));
    const r = await runOfficeCli(['get', target.path, docPath, '--depth', depth, '--json']);
    return sendJson(res, r.ok ? 200 : 400, {
      ok: r.ok,
      result: tryParseJson(r.stdout),
      stdout: r.stdout,
      stderr: r.stderr,
    });
  }

  if (action === 'query' && method === 'GET') {
    const selector = url.searchParams.get('selector') || '';
    if (!selector.trim()) {
      return sendJson(res, 400, { ok: false, error: 'Query selector is required' });
    }
    const r = await runOfficeCli(['query', target.path, selector, '--json']);
    return sendJson(res, r.ok ? 200 : 400, {
      ok: r.ok,
      result: tryParseJson(r.stdout),
      stdout: r.stdout,
      stderr: r.stderr,
    });
  }

  if (action === 'replace' && method === 'POST') {
    const body = await readJsonBody(req);
    const find = String(body.find ?? '');
    const replace = String(body.replace ?? '');
    if (!find) {
      return sendJson(res, 400, { ok: false, error: 'Field "find" is required' });
    }
    const ext = path.extname(target.name).toLowerCase();
    const docPath = String(body.path || body.scope || (ext === '.docx' ? '/body' : '/'));
    const args = ['set', target.path, docPath, '--find', find, '--replace', replace, '--json'];
    return withFileLock(target.name, async () => {
      const r = await runOfficeCli(args);
      return sendJson(res, r.ok ? 200 : 400, {
        ok: r.ok,
        result: tryParseJson(r.stdout),
        stdout: r.stdout,
        stderr: r.stderr,
      });
    });
  }

  if (action === 'add' && method === 'POST') {
    const body = await readJsonBody(req);
    const docPath = String(body.path || '/body');
    const type = String(body.type || '').trim();
    if (!type) {
      return sendJson(res, 400, { ok: false, error: 'Field "type" is required' });
    }
    const args = ['add', target.path, docPath, '--type', type];
    const props = body.props && typeof body.props === 'object' ? body.props : {};
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === '') continue;
      args.push('--prop', `${k}=${String(v)}`);
    }
    args.push('--json');
    return withFileLock(target.name, async () => {
      const r = await runOfficeCli(args);
      return sendJson(res, r.ok ? 200 : 400, {
        ok: r.ok,
        result: tryParseJson(r.stdout),
        stdout: r.stdout,
        stderr: r.stderr,
      });
    });
  }

  if (action === 'set' && method === 'POST') {
    const body = await readJsonBody(req);
    const docPath = String(body.path || '').trim();
    if (!docPath) {
      return sendJson(res, 400, { ok: false, error: 'Field "path" is required' });
    }
    const args = ['set', target.path, docPath];
    const props = body.props && typeof body.props === 'object' ? body.props : {};
    const entries = Object.entries(props).filter(([, v]) => v !== undefined && v !== null && v !== '');
    if (!entries.length) {
      return sendJson(res, 400, { ok: false, error: 'At least one property is required' });
    }
    for (const [k, v] of entries) {
      args.push('--prop', `${k}=${String(v)}`);
    }
    args.push('--json');
    return withFileLock(target.name, async () => {
      const r = await runOfficeCli(args);
      return sendJson(res, r.ok ? 200 : 400, {
        ok: r.ok,
        result: tryParseJson(r.stdout),
        stdout: r.stdout,
        stderr: r.stderr,
      });
    });
  }

  if (action === 'remove' && method === 'POST') {
    const body = await readJsonBody(req);
    const docPath = String(body.path || '').trim();
    if (!docPath) {
      return sendJson(res, 400, { ok: false, error: 'Field "path" is required' });
    }
    const args = ['remove', target.path, docPath, '--json'];
    return withFileLock(target.name, async () => {
      const r = await runOfficeCli(args);
      return sendJson(res, r.ok ? 200 : 400, {
        ok: r.ok,
        result: tryParseJson(r.stdout),
        stdout: r.stdout,
        stderr: r.stderr,
      });
    });
  }

  return sendJson(res, 404, { ok: false, error: 'Unknown file action' });
}

await fsp.mkdir(DATA_DIR, { recursive: true });

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      const payload = JSON.stringify({ status: 'ok', authRequired: Boolean(AUTH_TOKEN) });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : payload);
      return;
    }

    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') {
      const buf = Buffer.from(FAVICON_SVG, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (err) {
    const status = err?.statusCode || 500;
    sendJson(res, status, { ok: false, error: err?.message || 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`officecli web server listening on http://${HOST}:${PORT}`);
  console.log(`  bin:  ${OFFICECLI_BIN}`);
  console.log(`  data: ${DATA_DIR}`);
  console.log(`  auth: ${AUTH_TOKEN ? 'enabled (OFFICECLI_WEB_TOKEN)' : 'disabled'}`);
});
