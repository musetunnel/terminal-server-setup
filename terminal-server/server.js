import { createHash, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { realpath, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { terminalUi } from './terminal-ui.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BODY_LIMIT = 16 * 1024;
const COMMAND_LIMIT = 8 * 1024;
const OUTPUT_LIMIT = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 30;
const MAX_AUTH_FAILURES_PER_WINDOW = 8;

function json(res, status, value) {
  const payload = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 }); }
}

function appendBounded(current, chunk) {
  const next = current + chunk.toString("utf8");
  return next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next;
}

let currentStop = null;
function runShell(command, cwd, timeoutMs) {
  return new Promise((resolveRun) => {
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let finished = false;

    // The shell receives a small environment and never inherits the server's auth token.
    const env = {
      PATH: process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: process.env.HOME || "/home/hatch",
      LANG: process.env.LANG || "C.UTF-8",
      TERM: "dumb",
    };
    const child = spawn("/bin/bash", ["-c", command], { cwd, env, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const finish = (exitCode, signal = null, error = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (currentStop === stop) currentStop = null;
      resolveRun({ exitCode, signal, timedOut, stdout, stderr, error, durationMs: Date.now() - startedAt });
    };
    const stop = (signal) => {
      try { process.kill(-child.pid, signal); }
      catch { try { child.kill(signal); } catch {} }
    };
    currentStop = stop;
    const timer = setTimeout(() => {
      timedOut = true;
      stop("SIGTERM");
      setTimeout(() => stop("SIGKILL"), 1000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = appendBounded(stderr, chunk); });
    child.once("error", (error) => finish(null, null, error.message));
    child.once("close", (code, signal) => finish(code, signal));
  });
}

function windowCounter(map, key) {
  const now = Date.now();
  let entry = map.get(key);
  if (!entry || now - entry.startedAt >= WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
    map.set(key, entry);
  }
  entry.count++;
  return entry;
}

export async function createTerminalServer({
  token,
  root = process.env.TERMINAL_SERVER_ROOT || "/home/hatch/workspace",
  commandTimeoutMs = DEFAULT_TIMEOUT_MS,
  runCommand = runShell,
} = {}) {
  const secret = String(token ?? process.env.TERMINAL_SERVER_TOKEN ?? await readFile(resolve(HERE, "auth-token"), "utf8")).trim();
  if (secret.length < 32) throw new Error("Set a random TERMINAL_SERVER_TOKEN (at least 32 characters) or provide auth-token.");
  const secretHash = createHash("sha256").update(secret).digest();
  const workspaceRoot = resolve(root);
  const requestWindows = new Map();
  const failureWindows = new Map();
  let activeCommands = 0;
  let ui;

  const server = createServer(async (req, res) => {
    if (await ui(req, res)) return;
    const ip = req.socket.remoteAddress ?? "unknown";
    const requestCount = windowCounter(requestWindows, ip);
    if (requestCount.count > MAX_REQUESTS_PER_WINDOW) return json(res, 429, { error: "Rate limit exceeded." });

    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      const page = await readFile(resolve(HERE, "index.html"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      return res.end(page);
    }
    if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });
    // Auth dung chung cho API: Bearer header (curl/script) hoac cookie
    // terminal_session (browser da mo trang bang Bearer 1 lan).
    const apiAuthorized = () => {
      const auth = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
      if (auth) {
        const authHash = createHash("sha256").update(auth).digest();
        if (timingSafeEqual(secretHash, authHash)) return true;
      }
      return !!(ui && ui.authorizedForApi && ui.authorizedForApi(req));
    };
    if (req.method === "POST" && url.pathname === "/api/cancel") {
      if (!apiAuthorized()) return json(res, 401, { error: "Invalid bearer token." });
      if (currentStop) { currentStop("SIGTERM"); return json(res, 200, { cancelled: true }); }
      return json(res, 200, { cancelled: false });
    }
    if (req.method !== "POST" || url.pathname !== "/api/run") return json(res, 404, { error: "Not found." });

    if (!apiAuthorized()) {
      const failures = windowCounter(failureWindows, ip);
      return json(res, failures.count > MAX_AUTH_FAILURES_PER_WINDOW ? 429 : 401, { error: "Invalid bearer token." });
    }

    let body;
    try { body = await readJson(req); }
    catch (error) { return json(res, error.status ?? 400, { error: error.message }); }
    const command = String(body.command ?? "");
    if (!command.trim() || command.length > COMMAND_LIMIT) return json(res, 400, { error: `command must contain 1-${COMMAND_LIMIT} characters.` });
    if (activeCommands) return json(res, 409, { error: "A terminal command is already running." });

    const requestedCwd = body.cwd ? resolve(workspaceRoot, String(body.cwd)) : workspaceRoot;
    let actualCwd;
    try {
      actualCwd = await realpath(requestedCwd);
      if (!(await stat(actualCwd)).isDirectory()) return json(res, 400, { error: "cwd must be an existing directory." });
    } catch {
      return json(res, 400, { error: "cwd must be an existing directory." });
    }
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Number(body.timeoutMs) || commandTimeoutMs));
    activeCommands++;
    try {
      const result = await runCommand(command, actualCwd, timeoutMs);
      return json(res, result.error ? 500 : 200, result);
    } catch (error) {
      return json(res, 500, { error: error.message });
    } finally {
      activeCommands--;
    }
  });

  ui = terminalUi(server, secret, HERE);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await createTerminalServer();
  const port = Math.max(1, Math.min(65535, Number(process.env.PORT) || 3210));
  server.listen(port, "127.0.0.1", () => console.log(`Authenticated terminal server listening on 127.0.0.1:${port}`));
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
