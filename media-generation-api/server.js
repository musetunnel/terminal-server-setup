/**
 * media-generation-api — Node.js API wrapper around the `media-generation` CLI.
 *
 * Tested 2026-12-05 on this VM:
 * - `--image-gen` is DISABLED: returns {"error_code":"image_gen_disabled"}.
 *   Do NOT use it. Image generation works via `--media-subagent-output-type image`.
 * - Image via media_subagent works: 1920x1280 .webp in ~8s, stdout is one JSON
 *   object with media_paths / media_urls / media_dimensions / snapshot_id.
 * - Image-to-image works: conversation-json entries
 *   [{"text":"..."}, {"image":"/abs/path/to/input.webp"}].
 * - Video via media_subagent FAILS for this account/region:
 *   403 video_not_available — lasting restriction, not an outage.
 *   The /api/video endpoint is implemented anyway and surfaces that error
 *   honestly (HTTP 403 + error_code) instead of hiding it.
 *
 * v1.3.0 (2026-12-06): POST /api/avatar-animate added (see below).
 * Tunnel fix 1.2.0 made the tunnel forward Content-Type, so POST JSON
 * bodies survive the public tunnel. Query-string fallback is kept for the
 * GET endpoints and old callers (body wins when both exist).
 *
 * Run:  PORT=4002 node server.js   (Node 24: /home/hatch/node24/bin/node)
 * Docs: http://localhost:4002/api/docs
 */
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const express = require('express');
const cors = require('cors');
const multer = require('multer');
const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUiDist = require('swagger-ui-dist');

const PORT = parseInt(process.env.PORT || '4002', 10);
const BIN = process.env.MEDIA_GENERATION_BIN || 'media-generation';
const ROOT = __dirname;
const OUTPUTS_DIR = path.join(ROOT, 'outputs');
const UPLOADS_DIR = path.join(ROOT, 'uploads');
fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/outputs', express.static(OUTPUTS_DIR));

// Optional API key: set API_KEY env to require `x-api-key` on /api/*.
// Default (no API_KEY): open on localhost only — do NOT expose publicly.
app.use('/api', (req, res, next) => {
  if (req.path === '/docs' || req.path.startsWith('/docs/') || req.path === '/docs.json') return next();
  if (!process.env.API_KEY) return next();
  if (req.get('x-api-key') === process.env.API_KEY) return next();
  return res.status(401).json({ ok: false, error_code: 'unauthorized', error_message: 'Missing or wrong x-api-key header.' });
});

// ---------------------------------------------------------------- Swagger
const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'media-generation API',
      version: '1.3.0',
      description:
        'Node.js wrapper around the `media-generation` CLI. ' +
        'Image generation works via the media_subagent endpoint. ' +
        'Video generation returns 403 `video_not_available` for this account in its country/region (lasting restriction). ' +
        '`--image-gen` is disabled on this machine — this API does not use it.',
    },
    // Server URL is RELATIVE ("/"), not http://localhost:4002: Swagger UI
    // calls the API from the user's browser, so a localhost URL only works
    // when the docs page itself is opened on localhost. On the public tunnel
    // (https://mediagen.musetunnel.site/api/docs) it would try the user's own
    // PC and fail. "/" means "same origin as the docs page" — correct both
    // locally and through the tunnel. localhost is kept as a second choice.
    servers: [
      { url: '/', description: 'Same origin as this docs page (local + tunnel)' },
      { url: `http://localhost:${PORT}`, description: 'Local only' },
    ],
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'x-api-key' },
      },
      schemas: {
        GenerateRequest: {
          type: 'object',
          required: ['prompt'],
          properties: {
            prompt: { type: 'string', example: 'a cute orange cat sitting in a garden, photorealistic' },
            orientation: { type: 'string', enum: ['square', 'vertical', 'landscape'] },
            aspectRatio: { type: 'string', enum: ['4:5', '7:12', '9:16'] },
            format: { type: 'string', enum: ['png', 'jpg', 'jpeg', 'webp'], description: 'Re-encode the generated image. Image endpoints only.' },
            timeoutSecs: { type: 'integer', minimum: 10, maximum: 300, default: 120 },
          },
        },
        GenerateResponse: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            jobId: { type: 'string' },
            mediaType: { type: 'string', enum: ['image', 'video'] },
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  filename: { type: 'string' },
                  url: { type: 'string', example: '/outputs/<jobId>/media-generation-....webp' },
                  sizeBytes: { type: 'integer' },
                  width: { type: 'integer' },
                  height: { type: 'integer' },
                },
              },
            },
            mediaUrls: { type: 'array', items: { type: 'string' } },
            snapshotId: { type: 'string' },
            durationMs: { type: 'integer' },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            ok: { type: 'boolean', example: false },
            error_code: { type: 'string', example: 'video_not_available' },
            error_message: { type: 'string' },
          },
        },
      },
    },
  },
  apis: [__filename],
});
app.get('/api/docs.json', (req, res) => res.json(swaggerSpec));

// Swagger UI, served with ABSOLUTE asset URLs — NOT swagger-ui-express's
// default setup(). Its generated HTML uses relative "./swagger-ui.css" etc.,
// which only works when the browser is at /api/docs/ (trailing slash).
// Express redirects /api/docs -> /api/docs/ with a 301 locally, but through
// the musetunnel.site tunnel that 301 never reaches the browser: the tunnel
// serves the docs HTML with 200 at /api/docs, so "./swagger-ui.css" resolves
// to /api/swagger-ui.css -> 404 text/html -> strict-MIME errors in the
// browser (seen 2026-12-05). Absolute /api/docs/... paths work from either
// /api/docs or /api/docs/, through the tunnel or locally.
const SWAGGER_UI_PATH = typeof swaggerUiDist.getAbsoluteFSPath === 'function'
  ? swaggerUiDist.getAbsoluteFSPath()
  : path.join(__dirname, 'node_modules', 'swagger-ui-dist');
const docsHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>media-generation API — Swagger UI</title>
  <link rel="stylesheet" type="text/css" href="/api/docs/swagger-ui.css">
  <link rel="icon" type="image/png" href="/api/docs/favicon-32x32.png" sizes="32x32">
  <link rel="icon" type="image/png" href="/api/docs/favicon-16x16.png" sizes="16x16">
  <style>html{box-sizing:border-box;overflow-y:scroll}*,*:before,*:after{box-sizing:inherit}body{margin:0;background:#fafafa}</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/api/docs/swagger-ui-bundle.js" charset="UTF-8"></script>
  <script src="/api/docs/swagger-ui-standalone-preset.js" charset="UTF-8"></script>
  <script>
    window.onload = function() {
      window.ui = SwaggerUIBundle({
        url: '/api/docs.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        plugins: [SwaggerUIBundle.plugins.DownloadUrl],
        layout: 'StandaloneLayout'
      });
    };
  </script>
</body>
</html>`;
app.get('/api/docs', (req, res) => res.type('html').send(docsHtml));
app.get('/api/docs/', (req, res) => res.type('html').send(docsHtml));
app.use('/api/docs', express.static(SWAGGER_UI_PATH, { index: false }));

// ---------------------------------------------------------------- helpers
const ORIENTATIONS = ['square', 'vertical', 'landscape'];
const ASPECT_RATIOS = ['4:5', '7:12', '9:16'];
const FORMATS = ['png', 'jpg', 'jpeg', 'webp'];

function httpStatusForErrorCode(code) {
  if (code === 'video_not_available') return 403;
  if (code === 'unauthorized') return 401;
  // 500, not 502: through the musetunnel.site tunnel a 502 response body is
  // replaced by plain "error code: 502" (IIS/Cloudflare), hiding our error JSON.
  return 500;
}

function parseCliJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // CLI sometimes prints a JSON object plus trailing text; take the first {...}
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch { return null; }
    }
    return null;
  }
}

function runCli(args, timeoutSecs) {
  return new Promise((resolve) => {
    const started = Date.now();
    execFile(BIN, args, {
      timeout: (timeoutSecs + 30) * 1000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env },
    }, (error, stdout, stderr) => {
      resolve({
        error, stdout: String(stdout || ''), stderr: String(stderr || ''),
        durationMs: Date.now() - started,
      });
    });
  });
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const jobId = req.jobId || (req.jobId = crypto.randomUUID());
      const dir = path.join(UPLOADS_DIR, jobId);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/[^A-Za-z0-9._-]/g, '_')}`),
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
});

function runUpload(req, res) {
  return new Promise((resolve, reject) => {
    if (!/^multipart\/form-data/i.test(req.get('content-type') || '')) return resolve();
    upload.array('images', 10)(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

function pickBody(req) {
  // multipart: multer puts text fields in req.body (strings); JSON: express parsed it.
  // JSON body is the primary input (2026-12-05, tunnel fix 1.2.0: the client
  // now forwards Content-Type, so POST JSON bodies survive the tunnel).
  // Query string is kept as a fallback for GET endpoints and old callers.
  // Body wins over query when both exist.
  const b = req.body || {};
  const q = req.query || {};
  return {
    prompt: typeof b.prompt === 'string' && b.prompt ? b.prompt : (typeof q.prompt === 'string' ? q.prompt : ''),
    orientation: b.orientation || q.orientation,
    aspectRatio: b.aspectRatio || q.aspectRatio,
    format: b.format || q.format,
    timeoutSecs: b.timeoutSecs !== undefined ? parseInt(b.timeoutSecs, 10)
      : (q.timeoutSecs !== undefined ? parseInt(q.timeoutSecs, 10) : 120),
    imagePaths: Array.isArray(b.imagePaths) ? b.imagePaths : [],
  };
}

function validateInput({ prompt, orientation, aspectRatio, format, timeoutSecs }) {
  if (!prompt || !prompt.trim()) return 'prompt is required.';
  if (prompt.length > 2000) return 'prompt is too long (max 2000 chars).';
  if (orientation && !ORIENTATIONS.includes(orientation)) return `orientation must be one of ${ORIENTATIONS.join(', ')}.`;
  if (aspectRatio && !ASPECT_RATIOS.includes(aspectRatio)) return `aspectRatio must be one of ${ASPECT_RATIOS.join(', ')}.`;
  // The CLI rejects --orientation together with --aspect-ratio (clap conflict,
  // exit 2). Catch it here as a 400 with a clear message instead of letting the
  // CLI fail and the API return 502 — and through the musetunnel.site tunnel a
  // 502 response body is replaced by plain "error code: 502", hiding the cause.
  if (orientation && aspectRatio) return 'orientation and aspectRatio cannot be used together — pick one: orientation (square/vertical/landscape) or aspectRatio (4:5/7:12/9:16).';
  if (format && !FORMATS.includes(format)) return `format must be one of ${FORMATS.join(', ')}.`;
  if (!Number.isFinite(timeoutSecs) || timeoutSecs < 10 || timeoutSecs > 300) return 'timeoutSecs must be between 10 and 300.';
  return null;
}

async function handleGenerate(req, res, mediaType) {
  const started = Date.now();
  const jobId = crypto.randomUUID();
  req.jobId = jobId;
  const jobDir = path.join(OUTPUTS_DIR, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  try {
    await runUpload(req, res);
  } catch (e) {
    return res.status(400).json({ ok: false, error_code: 'bad_upload', error_message: e.message });
  }

  const input = pickBody(req);
  const err = validateInput(input);
  if (err) return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: err });

  // Build conversation-json: text first, then one {"image": path} per input image.
  const entries = [{ text: input.prompt.trim() }];
  const uploaded = (req.files || []).map((f) => f.path);
  for (const p of uploaded) entries.push({ image: p });
  for (const p of input.imagePaths) {
    const abs = p.startsWith('~') ? path.join(process.env.HOME || '/home/hatch', p.slice(1)) : path.resolve(p);
    if (!fs.existsSync(abs)) {
      return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: `imagePaths entry not found: ${p}` });
    }
    entries.push({ image: abs });
  }
  if (entries.length > 11) {
    return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: 'At most 10 input images.' });
  }

  const args = [
    '--media-subagent-output-type', mediaType,
    '--conversation-json', JSON.stringify(entries),
    '--output-dir', jobDir,
    '--timeout-secs', String(input.timeoutSecs),
  ];
  if (input.orientation) args.push('--orientation', input.orientation);
  if (mediaType === 'image') {
    if (input.aspectRatio) args.push('--aspect-ratio', input.aspectRatio);
    if (input.format) args.push('--image-output-format', input.format);
  }

  const { error, stdout, stderr, durationMs } = await runCli(args, input.timeoutSecs);
  const result = parseCliJson(stdout);

  if (!result || result.ok !== true) {
    const code = (result && result.error_code) || 'media_generation_failed';
    const message = (result && (result.error_message || result.error_detail))
      || (error && error.message) || stderr.trim() || 'media-generation failed with no parsable output.';
    const payload = { ok: false, jobId, mediaType, error_code: code, error_message: message, durationMs };
    try { fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify(payload, null, 2)); } catch {}
    return res.status(httpStatusForErrorCode(code)).json(payload);
  }

  const dims = Array.isArray(result.media_dimensions) ? result.media_dimensions : [];
  const files = (result.media_paths || []).map((p, i) => {
    let sizeBytes = null;
    try { sizeBytes = fs.statSync(p).size; } catch {}
    return {
      filename: path.basename(p),
      url: `/outputs/${jobId}/${encodeURIComponent(path.basename(p))}`,
      sizeBytes,
      width: dims[i] ? dims[i].width : null,
      height: dims[i] ? dims[i].height : null,
    };
  });
  const payload = {
    ok: true, jobId, mediaType, files,
    mediaUrls: result.media_urls || [],
    snapshotId: result.snapshot_id || null,
    artifactIds: result.artifact_ids || [],
    durationMs: durationMs || (Date.now() - started),
  };
  try { fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify(payload, null, 2)); } catch {}
  return res.json(payload);
}

// ---------------------------------------------------------------- avatar animate
// POST /api/avatar-animate: `media-generation --avatar-animate-image`.
// The first uploaded image is the start frame; `lastFrame` sets the end
// frame (or `lastFrameSource` reuses the first image as the end frame).
// Tested 2026-12-06 directly on the CLI: the invocation is accepted
// (image uploads, backend is called) but the upstream avatar service
// currently answers 502 `upstream_failure` — surfaced honestly as HTTP 500
// with the error JSON, not hidden. Regular video is separately blocked
// with 403 `video_not_available` for this account.
function runAvatarUpload(req, res) {
  return new Promise((resolve, reject) => {
    if (!/^multipart\/form-data/i.test(req.get('content-type') || '')) return resolve();
    upload.fields([
      { name: 'images', maxCount: 10 },
      { name: 'lastFrame', maxCount: 1 },
    ])(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

async function handleAvatarAnimate(req, res) {
  const started = Date.now();
  const jobId = crypto.randomUUID();
  req.jobId = jobId;
  const jobDir = path.join(OUTPUTS_DIR, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  try {
    await runAvatarUpload(req, res);
  } catch (e) {
    return res.status(400).json({ ok: false, error_code: 'bad_upload', error_message: e.message });
  }

  const b = req.body || {};
  const q = req.query || {};
  const prompt = typeof b.prompt === 'string' && b.prompt ? b.prompt : (typeof q.prompt === 'string' ? q.prompt : '');
  const durationSeconds = b.durationSeconds !== undefined ? parseInt(b.durationSeconds, 10)
    : (q.durationSeconds !== undefined ? parseInt(q.durationSeconds, 10) : undefined);
  const animationMode = b.animationMode || q.animationMode;
  const modelOverride = b.modelOverride || q.modelOverride;
  const lastFrameSource = b.lastFrameSource === true || b.lastFrameSource === 'true' || q.lastFrameSource === 'true';
  const timeoutSecs = b.timeoutSecs !== undefined ? parseInt(b.timeoutSecs, 10)
    : (q.timeoutSecs !== undefined ? parseInt(q.timeoutSecs, 10) : 120);
  // imagePaths: localhost-only, undocumented (same rule as /api/image) —
  // paths to files already on the server. Public callers upload via `images`.
  const imagePaths = Array.isArray(b.imagePaths) ? b.imagePaths : [];

  const bad = (msg) => res.status(400).json({ ok: false, error_code: 'bad_request', error_message: msg });
  if (!prompt || !prompt.trim()) return bad('prompt is required.');
  if (prompt.length > 2000) return bad('prompt is too long (max 2000 chars).');
  if (durationSeconds !== undefined && (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 8)) {
    return bad('durationSeconds must be between 5 and 8.');
  }
  if (!Number.isFinite(timeoutSecs) || timeoutSecs < 10 || timeoutSecs > 300) {
    return bad('timeoutSecs must be between 10 and 300.');
  }

  const uploaded = (req.files && req.files.images ? req.files.images : []).map((f) => f.path);
  const lastFrameFiles = (req.files && req.files.lastFrame ? req.files.lastFrame : []).map((f) => f.path);
  const sources = [...uploaded];
  for (const p of imagePaths) {
    const abs = p.startsWith('~') ? path.join(process.env.HOME || '/home/hatch', p.slice(1)) : path.resolve(p);
    if (!fs.existsSync(abs)) {
      return bad(`imagePaths entry not found: ${p}`);
    }
    sources.push(abs);
  }
  if (sources.length === 0) {
    return bad('an input image is required — upload one via multipart field `images`.');
  }
  if (sources.length > 10) return bad('At most 10 input images.');

  const args = ['--avatar-animate-image'];
  for (const p of sources) args.push('--image-file', p);
  if (lastFrameFiles.length > 0) args.push('--last-frame-image', lastFrameFiles[0]);
  else if (lastFrameSource) args.push('--last-frame-source');
  if (durationSeconds !== undefined) args.push('--duration-seconds', String(durationSeconds));
  if (animationMode) args.push('--avatar-animation-mode', String(animationMode));
  if (modelOverride) args.push('--avatar-model-override', String(modelOverride));
  // Positional QUERY text: the CLI joins QUERY tokens with spaces.
  // Passed as one argv element via execFile (no shell), so quotes are safe.
  args.push(prompt.trim(), '--output-dir', jobDir, '--timeout-secs', String(timeoutSecs));

  // Async on purpose: avatar takes ~2 min, but the tunnel times out a
  // request after 30s (504 "Tunnel timeout"). So the request returns
  // immediately with a jobId, the CLI keeps running in the background, and
  // the final result lands in result.json — poll GET /api/jobs/:jobId.
  const pending = { ok: true, jobId, mediaType: 'video', status: 'pending', pollUrl: `/api/jobs/${jobId}`, durationMs: 0 };
  try { fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify(pending, null, 2)); } catch {}
  runCli(args, timeoutSecs).then(({ error, stdout, stderr, durationMs }) => {
    try {
      const result = parseCliJson(stdout);
      let payload;
      if (!result || result.ok !== true) {
        const code = (result && result.error_code) || 'media_generation_failed';
        const message = (result && (result.error_message || result.error_detail))
          || (error && error.message) || stderr.trim() || 'media-generation failed with no parsable output.';
        payload = { ok: false, jobId, mediaType: 'video', error_code: code, error_message: message, durationMs };
      } else {
        const dims = Array.isArray(result.media_dimensions) ? result.media_dimensions : [];
        const files = (result.media_paths || []).map((p, i) => {
          let sizeBytes = null;
          try { sizeBytes = fs.statSync(p).size; } catch {}
          return {
            filename: path.basename(p),
            url: `/outputs/${jobId}/${encodeURIComponent(path.basename(p))}`,
            sizeBytes,
            width: dims[i] ? dims[i].width : null,
            height: dims[i] ? dims[i].height : null,
          };
        });
        payload = {
          ok: true, jobId, mediaType: 'video', files,
          mediaUrls: result.media_urls || [],
          snapshotId: result.snapshot_id || null,
          artifactIds: result.artifact_ids || [],
          durationMs: durationMs || (Date.now() - started),
        };
      }
      fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify(payload, null, 2));
    } catch (e) {
      try { fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify({ ok: false, jobId, mediaType: 'video', error_code: 'internal_error', error_message: e.message }, null, 2)); } catch {}
    }
  }).catch((e) => {
    try { fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify({ ok: false, jobId, mediaType: 'video', error_code: 'internal_error', error_message: e.message }, null, 2)); } catch {}
  });
  return res.status(202).json(pending);
}

// ---------------------------------------------------------------- routes
/**
 * @openapi
 * /healthz:
 *   get:
 *     summary: Health check
 *     responses:
 *       200:
 *         description: Server is up.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok: { type: boolean }
 */
app.get('/healthz', (req, res) => res.json({ ok: true, service: 'media-generation-api', version: '1.3.0' }));

app.get('/', (req, res) => res.json({
  ok: true,
  service: 'media-generation-api',
  version: '1.3.0',
  docs: '/api/docs',
  endpoints: ['POST /api/image', 'GET /api/image', 'POST /api/video', 'GET /api/video', 'POST /api/media', 'GET /api/media', 'POST /api/avatar-animate', 'GET /api/jobs/:jobId', 'GET /healthz'],
  notes: 'Image works via media_subagent. Video returns 403 video_not_available for this account/region. --image-gen is disabled and not used. POST endpoints take a JSON body (tunnel fix 1.2.0); GET endpoints take the same fields as query parameters.',
}));

/**
 * @openapi
 * /api/image:
 *   post:
 *     summary: Generate an image from a text prompt (optionally with input images)
 *     description: |
 *       Calls `media-generation --media-subagent-output-type image`.
 *       Send a JSON body (`{prompt, orientation, aspectRatio, format,
 *       timeoutSecs}`) — since tunnel fix 1.2.0 (2026-12-05) the
 *       tunnel forwards `Content-Type`, so POST JSON bodies survive the
 *       public tunnel. To pass input images (image-to-image), use
 *       multipart/form-data with field `images` — there is no server-side
 *       image path for public use. (`imagePaths` still exists in the code
 *       for localhost only, pointing at files already on the server, and is
 *       deliberately not documented here.)
 *       Generated files are served under `/outputs/{jobId}/{filename}`.
 *       Use orientation OR aspectRatio, not both — the CLI rejects them together.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/GenerateRequest' }
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               prompt: { type: string }
 *               orientation: { type: string, enum: [square, vertical, landscape] }
 *               aspectRatio: { type: string, enum: ['4:5', '7:12', '9:16'] }
 *               format: { type: string, enum: [png, jpg, jpeg, webp] }
 *               timeoutSecs: { type: integer, default: 120 }
 *               images:
 *                 type: array
 *                 items: { type: string, format: binary }
 *                 description: Input images for image-to-image (max 10, 20 MB each).
 *     responses:
 *       200:
 *         description: Image generated.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GenerateResponse' }
 *       400:
 *         description: Bad request (missing prompt, bad enum, missing file, too many images).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       500:
 *         description: media-generation CLI failed.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
app.post('/api/image', (req, res) => handleGenerate(req, res, 'image'));
/**
 * @openapi
 * /api/image:
 *   get:
 *     summary: Generate an image from a prompt in the query string
 *     description: Same as POST /api/image, but prompt etc. come from the query string. Kept for quick calls from a browser address bar. No input-image upload on GET.
 *     parameters:
 *       - in: query
 *         name: prompt
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: orientation
 *         schema: { type: string, enum: [square, vertical, landscape] }
 *       - in: query
 *         name: aspectRatio
 *         schema: { type: string, enum: ['4:5', '7:12', '9:16'] }
 *       - in: query
 *         name: format
 *         schema: { type: string, enum: [png, jpg, jpeg, webp] }
 *       - in: query
 *         name: timeoutSecs
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Image generated.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GenerateResponse' }
 */
app.get('/api/image', (req, res) => handleGenerate(req, res, 'image'));

/**
 * @openapi
 * /api/video:
 *   post:
 *     summary: Generate a video from a text prompt (currently blocked for this account)
 *     description: |
 *       Calls `media-generation --media-subagent-output-type video`.
 *       For this account it returns HTTP 403 with `error_code: video_not_available`
 *       — a lasting account/region restriction, not an outage. The endpoint is kept
 *       so the failure is visible in Swagger instead of silently missing.
 *       Send a JSON body.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/GenerateRequest' }
 *     responses:
 *       200:
 *         description: Video generated (only if the account restriction is ever lifted).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GenerateResponse' }
 *       403:
 *         description: Video generation is not available in this account's country/region.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
app.post('/api/video', (req, res) => handleGenerate(req, res, 'video'));
app.get('/api/video', (req, res) => handleGenerate(req, res, 'video'));

/**
 * @openapi
 * /api/media:
 *   post:
 *     summary: Generate media of a chosen type (image or video)
 *     description: |
 *       Send a JSON body with `type` ("image" or "video") plus the prompt fields.
 *       Use orientation OR aspectRatio, not both — the CLI rejects them together.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - { $ref: '#/components/schemas/GenerateRequest' }
 *               - type: object
 *                 properties:
 *                   type: { type: string, enum: [image, video] }
 *     responses:
 *       200:
 *         description: Media generated.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GenerateResponse' }
 *       400:
 *         description: Bad request (missing/invalid type or prompt).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       403:
 *         description: Video not available for this account/region.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
app.post('/api/media', (req, res) => {
  const type = (req.body && req.body.type) || (req.query && req.query.type);
  if (type !== 'image' && type !== 'video') {
    return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: 'type must be "image" or "video".' });
  }
  return handleGenerate(req, res, type);
});
app.get('/api/media', (req, res) => {
  const type = (req.query && req.query.type) || (req.body && req.body.type);
  if (type !== 'image' && type !== 'video') {
    return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: 'type must be "image" or "video".' });
  }
  return handleGenerate(req, res, type);
});

/**
 * @openapi
 * /api/avatar-animate:
 *   post:
 *     summary: Animate an image into a short video, with an optional end frame
 *     description: |
 *       Calls `media-generation --avatar-animate-image`. The first uploaded
 *       image is the start frame; pass `lastFrame` to set the end frame
 *       (or `lastFrameSource` to reuse the first image as the end frame).
 *       NOTE (tested 2026-12-06): the upstream avatar service currently
 *       answers 502 `upstream_failure` ("hatch_avatar_animate_image upstream
 *       unavailable"), so live generation fails for now — the endpoint is
 *       kept because the call itself is valid and the failure is reported
 *       honestly. Regular video (`POST /api/video`) is separately blocked
 *       with 403 `video_not_available` for this account.
 *       The endpoint is ASYNC: avatar takes ~2 min but the tunnel times out
 *       a request after 30s, so POST returns 202 with a `jobId` right away
 *       and the result is polled via `GET /api/jobs/{jobId}`.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [prompt, images]
 *             properties:
 *               prompt: { type: string }
 *               images:
 *                 type: array
 *                 items: { type: string, format: binary }
 *                 description: Source image(s) to animate — the first is the start frame (max 10, 20 MB each).
 *               lastFrame:
 *                 type: string
 *                 format: binary
 *                 description: Optional end-frame image.
 *               lastFrameSource: { type: boolean, description: Use the first source image as the end frame (ignored when lastFrame is given). }
 *               durationSeconds: { type: integer, minimum: 5, maximum: 8, description: Optional video length in whole seconds (5-8). }
 *               animationMode: { type: string, description: Exact avatar animation mode for provider generation. }
 *               modelOverride: { type: string, description: Exact Seedance model for the animation. }
 *               timeoutSecs: { type: integer, default: 120 }
 *         application/json:
 *           schema:
 *             type: object
 *             required: [prompt]
 *             properties:
 *               prompt: { type: string }
 *               durationSeconds: { type: integer, minimum: 5, maximum: 8 }
 *               animationMode: { type: string }
 *               modelOverride: { type: string }
 *               lastFrameSource: { type: boolean }
 *               timeoutSecs: { type: integer, default: 120 }
 *     responses:
 *       202:
 *         description: Accepted — generation runs in the background. Poll GET /api/jobs/{jobId} for the result.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok: { type: boolean }
 *                 jobId: { type: string }
 *                 mediaType: { type: string, example: video }
 *                 status: { type: string, example: pending }
 *                 pollUrl: { type: string, example: /api/jobs/<jobId> }
 *       400:
 *         description: Bad request (missing prompt or input image, bad duration).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       500:
 *         description: Avatar upstream unavailable (currently 502 upstream_failure) or CLI failed — reported via the polled job result, not this response.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
app.post('/api/avatar-animate', (req, res) => handleAvatarAnimate(req, res));

/**
 * @openapi
 * /api/jobs/{jobId}:
 *   get:
 *     summary: Get a previous generation result by jobId
 *     parameters:
 *       - in: path
 *         name: jobId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Stored result.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GenerateResponse' }
 *       404:
 *         description: No such job.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
app.get('/api/jobs/:jobId', (req, res) => {
  const jobId = req.params.jobId;
  if (!/^[A-Za-z0-9-]+$/.test(jobId)) {
    return res.status(400).json({ ok: false, error_code: 'bad_request', error_message: 'Invalid jobId.' });
  }
  const file = path.join(OUTPUTS_DIR, jobId, 'result.json');
  if (!fs.existsSync(file)) {
    return res.status(404).json({ ok: false, error_code: 'not_found', error_message: `No job ${jobId}.` });
  }
  try {
    return res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    return res.status(500).json({ ok: false, error_code: 'read_failed', error_message: e.message });
  }
});

app.use((err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error(err);
  res.status(500).json({ ok: false, error_code: 'internal_error', error_message: err.message || 'Internal error.' });
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`media-generation-api listening on http://localhost:${PORT} — docs at http://localhost:${PORT}/api/docs`);
});
