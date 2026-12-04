// terminal-ui.js — CHI PHUC VU FILE TINH, KHONG CON Socket.IO / PTY.
// Che do lenh (2026-12-03): browser go lenh -> fetch POST /api/run -> hien
// output. Khong con polling, khong con shell tuong tac (vim/nano/top,
// Tab hoan thanh, Ctrl-R... khong chay duoc nua).
// Giu lai: auth Bearer hoac cookie terminal_session (1h), phuc vu
// index.html + assets xterm + app.js, cache-control no-store.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function terminalUi(server, secret, here) {
 const sessions = new Map();
 const hash = (x) => createHash('sha256').update(x).digest();
 const expected = hash(secret);
 function authorized(req) {
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
  if (token && timingSafeEqual(expected, hash(token))) return true;
  const id = /(?:^|;\s*)terminal_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  return (sessions.get(id) || 0) > Date.now();
 }
 // Dung chung cho /api/run: browser khong co Bearer header, chi co cookie.
 function authorizedForApi(req) { return authorized(req); }
 const assets = {
  '/assets/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/assets/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/assets/addon-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/assets/app.js': ['app.js', 'text/javascript'],
 };
 const handler = async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path !== '/' && !assets[path]) return false;
  if (!authorized(req)) {
   res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
   res.end('Authorization: Bearer header required to open this terminal.');
   return true;
  }
  const headers = {
   'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
   'referrer-policy': 'no-referrer',
   'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  };
  if (path === '/') {
   for (const [id, expires] of sessions) if (expires < Date.now()) sessions.delete(id);
   const id = randomBytes(32).toString('hex');
   sessions.set(id, Date.now() + 3600000);
   headers['set-cookie'] = `terminal_session=${id}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600`;
  }
  const [file, type] = assets[path] || ['index.html', 'text/html'];
  try {
   const data = await readFile(resolve(here, file));
   res.writeHead(200, { ...headers, 'content-type': type + '; charset=utf-8' });
   res.end(data);
  } catch {
   res.writeHead(500);
   res.end('Terminal assets unavailable');
  }
  return true;
 };
 handler.authorizedForApi = authorizedForApi;
 return handler;
}
