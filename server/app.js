import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { openDb } from './db.js';
import { HttpError } from './util.js';
import { Router, readBody, sendJson, serveStatic, setSecurityHeaders } from './http.js';
import { registerRoutes } from './routes.js';

export function createApp({ dbFile = config.dbFile, googleVerify } = {}) {
  const db = openDb(dbFile);
  const uploadsDir =
    dbFile === ':memory:'
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'barber-uploads-'))
      : path.join(path.dirname(dbFile), 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const router = new Router();
  registerRoutes(router, { db, uploadsDir, googleVerify });

  function authUser(req) {
    const m = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || '');
    if (!m) return { token: null, user: null };
    const user = db.one(
      `SELECT u.id, u.phone, u.role, u.name, u.status, u.reject_reason, u.must_change_password,
              COALESCE(s.last_used, s.created_at) AS session_used
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
      m[1],
    );
    if (!user) return { token: null, user: null };
    // Отмечаем, что вход живой (не чаще раза в сутки). Слишком давний вход не принимаем.
    const ageDays = (Date.now() - Date.parse(user.session_used.replace(' ', 'T') + 'Z')) / 86_400_000;
    if (ageDays > config.sessionDays) {
      db.run('DELETE FROM sessions WHERE token = ?', m[1]);
      return { token: null, user: null };
    }
    if (ageDays > 1) db.run("UPDATE sessions SET last_used = datetime('now') WHERE token = ?", m[1]);
    delete user.session_used;
    return { token: m[1], user };
  }

  /** Адрес посетителя. За Caddy/nginx — последний адрес из X-Forwarded-For (его добавил наш прокси). */
  function clientIp(req) {
    if (config.trustProxy) {
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (xff.length) return xff[xff.length - 1];
    }
    return req.socket.remoteAddress;
  }

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const p = url.pathname;

    if (p.startsWith('/api/')) {
      try {
        const m = router.match(req.method, p);
        const body = req.method === 'GET' || req.method === 'HEAD' ? {} : await readBody(req);
        const { token, user } = authUser(req);
        const ctx = {
          req, params: m.params, query: Object.fromEntries(url.searchParams), body, token, user,
          ip: clientIp(req),
        };
        const result = await m.handler(ctx);
        sendJson(res, 200, result ?? { ok: true });
      } catch (e) {
        if (e instanceof HttpError) sendJson(res, e.status, { error: e.code, ...(e.extra || {}) });
        else {
          console.error(e);
          sendJson(res, 500, { error: 'server_error' });
        }
      }
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (p.startsWith('/uploads/')) return serveStatic(res, uploadsDir, p.slice('/uploads/'.length), req);
    return serveStatic(res, config.publicDir, p === '/' ? 'index.html' : p.slice(1), req);
  });

  return {
    server,
    db,
    uploadsDir,
    /** Удалить входы, которыми не пользовались дольше config.sessionDays дней. */
    cleanupSessions() {
      return Number(
        db.run("DELETE FROM sessions WHERE COALESCE(last_used, created_at) < datetime('now', ?)", `-${config.sessionDays} days`).changes,
      );
    },
    close() {
      server.close();
      db.close();
    },
  };
}
