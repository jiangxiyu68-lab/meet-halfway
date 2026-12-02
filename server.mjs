import http from 'node:http';
import { readFile, writeFile, stat, readdir, unlink, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import { createAmapClient, createRouteService, ServiceError } from './route-service.mjs';
import { validateStaticMapRequest, staticMapCenter, staticMapZoom, staticMapMarkersParam, STATIC_MAP_LIMITS } from './core.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const publicFiles = new Set(['index.html', 'styles.css', 'app.mjs', 'core.mjs', 'assets/favicon.svg']);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'geolocation=(self)',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
};
const STATIC_MAP_CACHE_DEFAULT = path.join(root, '.cache', 'staticmap');
const STATIC_MAP_TTL = 7 * 86400000, STATIC_MAP_PURGE_AGE = 30 * 86400000, STATIC_MAP_MAX_FILES = 200;
const staticMapCacheDir = () => process.env.STATICMAP_CACHE_DIR || STATIC_MAP_CACHE_DEFAULT;
export async function purgeStaticMapCache(now = Date.now(), maxFiles = STATIC_MAP_MAX_FILES) {
  let entries;
  try { entries = await readdir(staticMapCacheDir()); } catch { return 0; }
  let removed = 0;
  const remaining = [];
  for (const name of entries) {
    const file = path.join(staticMapCacheDir(), name);
    try {
      const info = await stat(file);
      if (!info.isFile()) continue;
      if (now - info.mtimeMs > STATIC_MAP_PURGE_AGE) { await unlink(file); removed++; }
      else remaining.push({ file, mtimeMs: info.mtimeMs });
    } catch {}
  }
  if (remaining.length > maxFiles) {
    remaining.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of remaining.slice(0, remaining.length - maxFiles)) {
      try { await unlink(item.file); removed++; } catch {}
    }
  }
  return removed;
}
function json(res, status, body) { res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body)); }
async function readJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new ServiceError('CONTENT_TYPE', '请求必须为 JSON。', 415);
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new ServiceError('TOO_LARGE', '请求内容过大。', 413);
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error();
    return input;
  } catch { throw new ServiceError('INVALID_JSON', '请求内容无效。', 400); }
}
export function createServer({ service = createRouteService(createAmapClient({ key: process.env.AMAP_WEB_SERVICE_KEY || process.env.AMAP_KEY })), staticKey = process.env.AMAP_WEB_SERVICE_KEY || process.env.AMAP_KEY || null, staticBase = process.env.AMAP_STATIC_BASE || 'https://restapi.amap.com' } = {}) {
  const token = randomBytes(32).toString('hex');
  const maskSecrets = text => (staticKey ? String(text).split(staticKey).join('***') : String(text));
  let activePlan = false, activeRequests = 0, planProgress = null;
  const staticMapInFlight = new Map();
  function sendPng(res, body, cacheState) {
    res.writeHead(200, { ...headers, 'Content-Type': 'image/png', 'Content-Length': body.length, 'X-Staticmap-Cache': cacheState }).end(body);
  }
  async function handleStaticMap(req, res) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    let points;
    try {
      points = String(query.get('pts') || '').split('|').filter(Boolean).map(group => {
        const [lng, lat, color, label] = group.split(',');
        return { lng: Number(lng), lat: Number(lat), color, label };
      });
      const venue = String(query.get('venue') || '').trim();
      if (venue) {
        const [lng, lat] = venue.split(',');
        points = [...points, { lng: Number(lng), lat: Number(lat), color: STATIC_MAP_LIMITS.venueColor, label: STATIC_MAP_LIMITS.venueLabel }];
      }
      points = validateStaticMapRequest(points);
    } catch (error) { return json(res, 400, { error: 'INVALID_STATICMAP_PARAMS', message: error.message }); }
    if (!service.configured || !staticKey) return json(res, 503, { error: 'NOT_CONFIGURED', message: '地图服务未配置，不能生成真实地图。' });
    const center = staticMapCenter(points), zoom = staticMapZoom(points);
    const cacheKey = createHash('sha256').update(`${JSON.stringify(points)}|720*640|${zoom}`).digest('hex');
    const cacheFile = path.join(staticMapCacheDir(), `${cacheKey}.png`);
    try {
      const info = await stat(cacheFile);
      if (Date.now() - info.mtimeMs <= STATIC_MAP_TTL) return sendPng(res, await readFile(cacheFile), 'hit');
    } catch {}
    let pending = staticMapInFlight.get(cacheKey);
    if (!pending) {
      const url = new URL(`/v3/staticmap?${new URLSearchParams({ key: staticKey, location: `${center.lng},${center.lat}`, zoom: String(zoom), size: '720*640', scale: '2', markers: staticMapMarkersParam(points) })}`, staticBase);
      pending = (async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
            const contentType = response.headers.get('content-type') || '';
            const body = Buffer.from(await response.arrayBuffer());
            if (response.ok && contentType.includes('image')) {
              try {
                await mkdir(staticMapCacheDir(), { recursive: true });
                await writeFile(cacheFile, body);
                purgeStaticMapCache().catch(() => {});
              } catch {}
              return { ok: true, body };
            }
            let code = 'UPSTREAM_ERROR';
            try { code = String(JSON.parse(body.toString('utf8')).infocode || code); } catch {}
            if (attempt >= 1) { console.error(`staticmap 上游拒绝：${maskSecrets(url)} infocode=${code}`); return { ok: false, code }; }
          } catch (error) {
            if (attempt >= 1) { console.error(`staticmap 上游失败：${maskSecrets(url)} ${maskSecrets(error.message)}`); return { ok: false, code: 'UPSTREAM_ERROR' }; }
          }
        }
        return { ok: false, code: 'UPSTREAM_ERROR' };
      })().finally(() => staticMapInFlight.delete(cacheKey));
      staticMapInFlight.set(cacheKey, pending);
    }
    const outcome = await pending;
    return outcome.ok ? sendPng(res, outcome.body, 'miss') : json(res, 502, { error: 'STATICMAP_FAILED', code: outcome.code });
  }
  return http.createServer(async (req, res) => {
    const allowedHosts = [`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`];
    if (!allowedHosts.includes(req.headers.host)) return json(res, 403, { message: '仅允许本机访问。' });
    let name;
    try { name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html'; }
    catch { return json(res, 400, { message: '路径无效。' }); }
    if (name === 'api/config' && req.method === 'GET') return json(res, 200, { configured: service.configured, provider: '高德 Web 服务', token, map: service.configured && staticKey ? { staticAvailable: true } : null });
    if (name === 'api/staticmap') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { message: '接口只接受 GET。' });
      return handleStaticMap(req, res);
    }
    if (name === 'api/plan-progress') {
      if (req.method !== 'GET') return json(res, 405, { message: '接口只接受 GET。' });
      if (req.headers['x-app-token'] !== token) return json(res, 403, { message: '页面验证失效，请刷新后重试。' });
      return json(res, 200, activePlan && planProgress ? { active: true, ...planProgress } : { active: false });
    }
    if (name.startsWith('api/')) {
      if (req.method !== 'POST') return json(res, 405, { message: '接口只接受 POST。' });
      if (req.headers['x-app-token'] !== token || (req.headers.origin && !allowedHosts.some(host => req.headers.origin === `http://${host}`))) return json(res, 403, { message: '页面验证失效，请刷新后重试。' });
      if (!['api/search', 'api/resolve', 'api/plan'].includes(name)) return json(res, 404, { message: '接口不存在。' });
      if (activeRequests >= 4 || (name === 'api/plan' && activePlan)) return json(res, 429, { message: '已有查询正在进行，请等待或取消后重试。' });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120000);
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      activeRequests++;
      if (name === 'api/plan') { activePlan = true; planProgress = { phase: 'resolve', done: 0, total: 0 }; }
      try {
        const input = await readJson(req);
        if (input.consent !== true) throw new ServiceError('CONSENT_REQUIRED', '须先同意将本次查询地点发送给高德地图。', 400);
        if (!service.configured) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置，不能查询真实地点或路线。', 503);
        const result = name === 'api/search' ? await service.search(input, controller.signal) : name === 'api/resolve' ? await service.resolveOrigin(input, controller.signal) : await service.plan(input, controller.signal, progress => { planProgress = progress; });
        if (!res.destroyed) json(res, 200, result);
      } catch (error) {
        if (!res.destroyed) json(res, controller.signal.aborted ? 504 : error.status || (error instanceof RangeError ? 400 : 500), { code: error.code || 'REQUEST_FAILED', message: controller.signal.aborted ? '查询超时或已取消，请减少成员或稍后重试。' : error instanceof ServiceError || error instanceof RangeError ? error.message : '计算未完成，未生成推荐结果。' });
      } finally {
        controller.abort(); clearTimeout(timer); activeRequests--;
        if (name === 'api/plan') { activePlan = false; planProgress = null; }
      }
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end(); return; }
    if (!publicFiles.has(name)) { res.writeHead(404, headers).end('Not found'); return; }
    try {
      const file = path.join(root, name), info = await stat(file);
      res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': info.size });
      res.end(req.method === 'HEAD' ? undefined : await readFile(file));
    } catch { res.writeHead(404, headers).end('Not found'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4173);
  purgeStaticMapCache().catch(() => {});
  createServer().listen(port, '127.0.0.1', () => console.log(`碰个头已启动 http://127.0.0.1:${port}`));
}
