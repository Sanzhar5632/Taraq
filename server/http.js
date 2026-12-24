import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { HttpError, bad } from './util.js';
import { config } from './config.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

export class Router {
  routes = [];
  add(method, pattern, handler) {
    const keys = [];
    const re = new RegExp(
      '^' +
        pattern.replace(/:(\w+)/g, (_, k) => {
          keys.push(k);
          return '([^/]+)';
        }) +
        '$',
    );
    this.routes.push({ method, re, keys, handler });
  }
  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  delete(p, h) { this.add('DELETE', p, h); }

  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        params[k] = decodeURIComponent(m[i + 1]);
      });
      return { handler: r.handler, params };
    }
    if (pathMatched) throw new HttpError(405, 'method_not_allowed');
    throw new HttpError(404, 'not_found');
  }
}

const MAX_BODY = 4 * 1024 * 1024; // 4 МБ (с запасом для фото)

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch {
        reject(bad('bad_json'));
      }
    });
    req.on('error', reject);
  });
}

export function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // В интернете по https: браузер всегда открывает сайт только по защищённому адресу.
  if (config.publicUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('X-Frame-Options', 'DENY');
  // Кнопке Google нужен адрес сайта (без пути) — иначе Google отказывает во входе.
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Разрешаем только наш сайт и кнопку «Войти через Google» (accounts.google.com).
  const G = 'https://accounts.google.com';
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' ${G}/gsi/style; script-src 'self' ${G}/gsi/client; ` +
      `frame-src ${G}/gsi/; connect-src 'self' ${G}/gsi/; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
  );
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// Сжатые копии текстовых файлов (js, css, html…): сжимаем один раз, пока файл не изменился.
const GZ_TYPES = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg']);
const gzCache = new Map();
function gzipped(file, tag) {
  const hit = gzCache.get(file);
  if (hit && hit.tag === tag) return hit.body;
  const body = zlib.gzipSync(fs.readFileSync(file), { level: 9 });
  gzCache.set(file, { tag, body });
  return body;
}

/**
 * Файлы приложения. Чтобы на телефоне открывалось быстро:
 * - текст отдаём сжатым (gzip) — в 4–5 раз меньше;
 * - метка версии (ETag): если файл не менялся, телефон берёт его из своей памяти (ответ 304 без содержимого).
 */
export function serveStatic(res, dir, rel, req = null) {
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    decoded = '';
  }
  const base = path.resolve(dir);
  const file = path.resolve(base, '.' + path.sep + decoded);
  if (!decoded || (file !== base && !file.startsWith(base + path.sep))) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const tag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const head = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: tag };
    if (req?.headers['if-none-match'] === tag) {
      res.writeHead(304, head).end();
      return;
    }
    if (GZ_TYPES.has(ext) && st.size > 1024 && /\bgzip\b/.test(req?.headers['accept-encoding'] || '')) {
      let body;
      try {
        body = gzipped(file, tag);
      } catch {
        body = null;
      }
      if (body) {
        res.writeHead(200, { ...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': body.length });
        res.end(body);
        return;
      }
    }
    res.writeHead(200, { ...head, 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}
