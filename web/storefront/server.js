// Servidor estático del storefront (sin dependencias). Railway: root dir web/storefront, `npm start`.
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const root = __dirname, port = Number(process.env.PORT || 3000);
const api = (process.env.CATALOG_API_URL || '').split('/').filter((x, i, a) => i < a.length - 1 || x).join('/');
const types = { '.css': 'text/css; charset=utf-8', '.mp4': 'video/mp4', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const compressible = new Set(['.css', '.html', '.js', '.json', '.svg', '.txt', '.webmanifest']);
const root_files = new Set(['/index.html', '/crown3d.js', '/robots.txt', '/manifest.webmanifest']);
const assetsDir = path.join(root, 'assets') + path.sep;
// Solo los archivos listados o los que, ya normalizada la ruta, quedan dentro de /assets (evita ..%2f)
const resolveAllowed = p => { const f = path.resolve(root, '.' + p); return (root_files.has(p) && f === path.join(root, p)) || (p.startsWith('/assets/') && f.startsWith(assetsDir)) ? f : null; };
const SEC = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://cdn.jsdelivr.net; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
};
const cache = new Map(); // ruta -> { buf, gz, br, type, etag }

function load(file, ext) {
  const st = fs.statSync(file), key = file + st.mtimeMs;
  if (cache.has(key)) return cache.get(key);
  const buf = fs.readFileSync(file);
  const e = { buf, type: types[ext] || 'application/octet-stream', etag: '"' + require('crypto').createHash('sha1').update(buf).digest('base64url').slice(0, 20) + '"' };
  if (compressible.has(ext) && buf.length > 512) { e.gz = zlib.gzipSync(buf, { level: 9 }); e.br = zlib.brotliCompressSync(buf); }
  cache.set(key, e);
  return e;
}

async function catalogReady() {
  if (!api) return { ok: false, status: 503, error: 'CATALOG_API_URL not configured' };
  try {
    const r = await fetch(api + '/health', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { ok: false, status: 502, error: 'catalog health returned ' + r.status };
    const body = await r.json().catch(() => ({}));
    return { ok: body.ok !== false, status: body.ok === false ? 502 : 200 };
  } catch {
    return { ok: false, status: 502, error: 'catalog unreachable' };
  }
}

function send(req, res, e, cc) {
  const ae = String(req.headers['accept-encoding'] || '');
  const headers = { ...SEC, 'content-type': e.type, 'cache-control': cc, etag: e.etag, vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === e.etag) { res.writeHead(304, headers); res.end(); return; }
  let body = e.buf;
  if (e.br && /\bbr\b/.test(ae)) { headers['content-encoding'] = 'br'; body = e.br; }
  else if (e.gz && /\bgzip\b/.test(ae)) { headers['content-encoding'] = 'gzip'; body = e.gz; }
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

http.createServer(async (req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400, SEC); res.end('bad request'); return; }
  if (p === '/health') { res.writeHead(200, { ...SEC, 'cache-control': 'no-store' }); res.end('ok'); return; }
  if (p === '/ready') {
    const ready = await catalogReady();
    res.writeHead(ready.status, { ...SEC, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: ready.ok, service: 'MR עדולם storefront', catalog: ready.ok ? 'connected' : 'unavailable' }));
    return;
  }
  if (p.startsWith('/api/')) {
    const h = { ...SEC, 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (!api) { res.writeHead(503, h); res.end('{"error":"catalog unavailable"}'); return; }
    const upstreamPath = p.slice(4);
    if (upstreamPath.startsWith('/v1/internal/')) { res.writeHead(404, h); res.end('{"error":"not_found"}'); return; }
    const canRead = req.method === 'GET';
    const canSubmitRestock = req.method === 'POST' && upstreamPath === '/v1/restock/subscribe';
    const canSubmitInquiry = req.method === 'POST' && (upstreamPath === '/v1/inquiries' || upstreamPath === '/v1/inquiries/more-units' || upstreamPath === '/v1/inquiries/more-units/delivery-quote');
    const shippingChoicePath = /^\/v1\/inquiries\/\d+\/shipping-choices(?:\/(review|select))?$/.test(upstreamPath);
    const canSubmitShippingChoice = req.method === 'POST' && /^\/v1\/inquiries\/\d+\/shipping-choices\/(review|select)$/.test(upstreamPath);
    const canSubmitEvent = req.method === 'POST' && upstreamPath === '/v1/events';
    const canSubmitOrder = req.method === 'POST' && (upstreamPath === '/v1/orders' || /^\/v1\/orders\/\d+\/(confirm|cancel)$/.test(upstreamPath));
    const canSubmitReturn = req.method === 'POST' && /^\/v1\/orders\/\d+\/(returns|(?:cancellation-review|address-review)(?:\/withdraw)?)$/.test(upstreamPath);
    const canSubmitCheckout = req.method === 'POST' && upstreamPath === '/v1/checkouts';
    const canSubmitFulfillment = req.method === 'POST' && upstreamPath === '/v1/fulfillments';
    if (!canRead && !canSubmitRestock && !canSubmitInquiry && !canSubmitEvent && !canSubmitOrder && !canSubmitCheckout && !canSubmitFulfillment && !canSubmitReturn && !canSubmitShippingChoice) { res.writeHead(405, { ...h, allow: 'GET, POST' }); res.end('{"error":"method_not_allowed"}'); return; }
    try {
      const headers = {};
      if (shippingChoicePath && req.headers['x-inquiry-token']) headers['x-inquiry-token'] = String(req.headers['x-inquiry-token']).slice(0,128);
      let body;
      if (canSubmitInquiry || canSubmitEvent || canSubmitOrder || canSubmitCheckout || canSubmitFulfillment || canSubmitReturn || canSubmitShippingChoice) {
        headers['content-type'] = 'application/json';
        if ((canSubmitInquiry || canSubmitOrder || canSubmitCheckout || canSubmitFulfillment || canSubmitReturn || canSubmitShippingChoice) && req.headers['idempotency-key']) headers['idempotency-key'] = String(req.headers['idempotency-key']).slice(0, 128);
        const chunks = [];
        let total = 0;
        const limit = (canSubmitOrder || canSubmitCheckout || canSubmitFulfillment) ? 32768 : 16384;
        for await (const chunk of req) {
          total += chunk.length;
          if (total > limit) { res.writeHead(413, h); res.end('{"error":"payload_too_large"}'); return; }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      const r = await fetch(api + upstreamPath + new URL(req.url, 'http://x').search, { method: req.method, headers, body, signal: AbortSignal.timeout(5000) });
      res.writeHead(r.status, { ...h, 'content-type': r.headers.get('content-type') || 'application/json' });
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch { res.writeHead(502, h); res.end('{"error":"catalog unreachable"}'); }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...SEC, allow: 'GET, HEAD' }); res.end(); return; }
  const file = resolveAllowed(p);
  if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
    const ext = path.extname(file);
    // index/JS sin caché larga (cambian con cada deploy); texturas y logos 7 días
    const cc = (p === '/index.html' || p === '/crown3d.js' || p === '/manifest.webmanifest') ? 'no-cache' : 'public, max-age=604800';
    send(req, res, load(file, ext), cc);
    return;
  }
  // SPA: cualquier otra ruta sirve index.html
  send(req, res, load(path.join(root, 'index.html'), '.html'), 'no-cache');
}).listen(port, () => console.log('storefront en :' + port));
