import http from 'node:http';
import { readFile, writeFile, stat, readdir, unlink, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { createAmapClient, createRouteService, ServiceError } from './route-service.mjs';
import { createRoomStore } from './rooms.mjs';
import { validateStaticMapRequest, staticMapCenter, staticMapZoom, staticMapMarkersParam, STATIC_MAP_LIMITS } from './core.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const publicFiles = new Set(['index.html', 'styles.css', 'app.mjs', 'core.mjs', 'assets/favicon.svg']);
const baseHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'geolocation=(self)',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
};
const STATIC_MAP_CACHE_DEFAULT = path.join(root, '.cache', 'staticmap');
const STATIC_MAP_TTL = 7 * 86400000, STATIC_MAP_PURGE_AGE = 30 * 86400000, STATIC_MAP_MAX_FILES = 200;
const staticMapCacheDir = () => process.env.STATICMAP_CACHE_DIR || STATIC_MAP_CACHE_DEFAULT;
const PLAN_ID_PATTERN = /^[a-z0-9-]{16,64}$/i;
const PLAN_TTL = 120000;
const MAX_ACTIVE_PLANS = 4, MAX_PLANS_PER_IP = 1, MAX_ACTIVE_REQUESTS = 12, RATE_LIMIT_PER_MIN = 60;
const listFromEnv = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);
const isLoopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
const sha256 = value => createHash('sha256').update(String(value)).digest();
const secretEqual = (a, b) => timingSafeEqual(sha256(a), sha256(b));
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
function json(res, status, body) { res.writeHead(status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body)); }
function clientIp(req, trustProxy = false) {
  const remote = req.socket.remoteAddress || '';
  if (trustProxy || isLoopback(remote)) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded && /^[0-9a-fA-F.:]+$/.test(forwarded)) return forwarded;
  }
  return remote;
}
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
export function createServer({ service = createRouteService(createAmapClient({ key: process.env.AMAP_WEB_SERVICE_KEY || process.env.AMAP_KEY })), staticKey = process.env.AMAP_WEB_SERVICE_KEY || process.env.AMAP_KEY || null, staticBase = process.env.AMAP_STATIC_BASE || 'https://restapi.amap.com', allowedHosts = listFromEnv(process.env.ALLOWED_HOSTS || process.env.RENDER_EXTERNAL_HOSTNAME), publicOrigin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || '', rateLimitPerMin = Number(process.env.RATE_LIMIT_PER_MIN || RATE_LIMIT_PER_MIN), maxActivePlans = MAX_ACTIVE_PLANS, maxPlansPerIp = MAX_PLANS_PER_IP, dailyPlanBudget = Number(process.env.DAILY_PLAN_BUDGET || 0), trustProxy = ['1', 'true'].includes(String(process.env.TRUST_PROXY || '').toLowerCase()), accessCode = process.env.ACCESS_CODE || '', roomTtlMs = 2 * 3600 * 1000 } = {}) {
  const token = randomBytes(32).toString('hex');
  const startedAt = Date.now();
  const plans = new Map(), rateBuckets = new Map();
  const rooms = createRoomStore({ ttlMs: roomTtlMs });
  const staticMapInFlight = new Map();
  let activeRequests = 0, plansToday = 0, planDay = new Date().toDateString();
  const accessAllowed = req => !accessCode || (typeof req.headers['x-access-code'] === 'string' && secretEqual(req.headers['x-access-code'], accessCode));
  function rollPlanDay() {
    const today = new Date().toDateString();
    if (today !== planDay) { planDay = today; plansToday = 0; }
  }
  function prunePlans(now = Date.now()) {
    for (const [id, plan] of plans) if (now - plan.startedAt > PLAN_TTL) plans.delete(id);
  }
  function rateLimited(ip) {
    if (!(rateLimitPerMin > 0)) return false;
    const now = Date.now(), bucket = rateBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      if (rateBuckets.size > 2000) for (const [key, value] of rateBuckets) if (value.resetAt <= now) rateBuckets.delete(key);
      rateBuckets.set(ip, { count: 1, resetAt: now + 60000 });
      return false;
    }
    bucket.count++;
    return bucket.count > rateLimitPerMin;
  }
  function hostAllowed(req, allowLoopbackHealth = false) {
    const host = String(req.headers.host || '');
    const loopbackHost = host === `127.0.0.1:${req.socket.localPort}` || host === `localhost:${req.socket.localPort}`;
    if (allowLoopbackHealth && loopbackHost && isLoopback(req.socket.remoteAddress || '')) return true;
    if (allowedHosts.length) return allowedHosts.includes(host) || allowedHosts.includes(host.replace(/:\d+$/, ''));
    return loopbackHost;
  }
  function originAllowed(req) {
    const value = req.headers.origin;
    if (!value) return true;
    if (publicOrigin && value === publicOrigin) return true;
    try {
      const host = new URL(value).host;
      if (allowedHosts.length) return allowedHosts.includes(host);
      return host === `127.0.0.1:${req.socket.localPort}` || host === `localhost:${req.socket.localPort}`;
    } catch { return false; }
  }
  function sendPng(res, body, cacheState) {
    res.writeHead(200, { ...baseHeaders, 'Content-Type': 'image/png', 'Content-Length': body.length, 'X-Staticmap-Cache': cacheState }).end(body);
  }
  async function handleStaticMap(res, input) {
    let points;
    try {
      const members = validateStaticMapRequest(input.points);
      points = input.venue ? validateStaticMapRequest([...members, { ...input.venue, color: STATIC_MAP_LIMITS.venueColor, label: STATIC_MAP_LIMITS.venueLabel }]) : members;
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
            if (attempt >= 1) { console.error(`staticmap 上游拒绝：cache=${cacheKey.slice(0, 8)} zoom=${zoom} points=${points.length} infocode=${code}`); return { ok: false, code }; }
          } catch (error) {
            if (attempt >= 1) { console.error(`staticmap 上游失败：cache=${cacheKey.slice(0, 8)} zoom=${zoom} points=${points.length} error=${String(error.name || 'ERROR')}`); return { ok: false, code: 'UPSTREAM_ERROR' }; }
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
    let name;
    try { name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html'; }
    catch { return json(res, 400, { message: '路径无效。' }); }
    if (!hostAllowed(req, name === 'api/health' && req.method === 'GET')) return json(res, 403, { message: '仅允许已配置的域名访问。' });
    if (name === 'api/config' && req.method === 'GET') return json(res, 200, { configured: service.configured, provider: '高德 Web 服务', token, accessCodeRequired: Boolean(accessCode), map: service.configured && staticKey ? { staticAvailable: true } : null });
    if (name === 'api/health' && req.method === 'GET') return json(res, 200, { ok: true, configured: service.configured, staticMap: Boolean(staticKey), uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), activePlans: plans.size, activeRooms: rooms.size(), queueDepth: service.stats?.().pending ?? 0, plansToday, dailyPlanBudget });
    if (name === 'api/plan-progress') {
      if (req.method !== 'GET') return json(res, 405, { message: '接口只接受 GET。' });
      if (req.headers['x-app-token'] !== token) return json(res, 403, { message: '页面验证失效，请刷新后重试。' });
      if (!accessAllowed(req)) return json(res, 401, { code: 'ACCESS_CODE_REQUIRED', message: '访问口令无效或未填写，请输入分享口令后重试。' });
      const planId = String(new URL(req.url, 'http://localhost').searchParams.get('planId') || '');
      prunePlans();
      const plan = plans.get(planId);
      return json(res, 200, plan ? { active: true, ...plan.progress } : { active: false });
    }
    const roomGetMatch = req.method === 'GET' ? name.match(/^api\/rooms\/([a-z0-9]{12,32})$/i) : null;
    if (roomGetMatch) {
      if (req.headers['x-app-token'] !== token) return json(res, 403, { message: '页面验证失效，请刷新后重试。' });
      if (!accessAllowed(req)) return json(res, 401, { code: 'ACCESS_CODE_REQUIRED', message: '访问口令无效或未填写，请输入分享口令后重试。' });
      const room = rooms.get(roomGetMatch[1], { memberToken: req.headers['x-member-token'], hostToken: req.headers['x-host-token'] });
      if (!room) return json(res, 404, { code: 'ROOM_NOT_FOUND', message: '协作房间不存在或已过期销毁。' });
      return json(res, 200, { room });
    }
    if (name.startsWith('api/')) {
      if (req.method !== 'POST') return json(res, 405, { message: '接口只接受 POST。' });
      if (req.headers['x-app-token'] !== token || !originAllowed(req)) return json(res, 403, { message: '页面验证失效，请刷新后重试。' });
      const roomActionMatch = name.match(/^api\/rooms\/([a-z0-9]{12,32})\/(join|preferences|plan|close)$/i);
      const isRoomCreate = name === 'api/rooms';
      if (!isRoomCreate && !roomActionMatch && !['api/search', 'api/resolve', 'api/plan', 'api/staticmap'].includes(name)) return json(res, 404, { message: '接口不存在。' });
      if (!accessAllowed(req)) return json(res, 401, { code: 'ACCESS_CODE_REQUIRED', message: '访问口令无效或未填写，请输入分享口令后重试。' });
      const ip = clientIp(req, trustProxy);
      if (rateLimited(ip)) { res.setHeader('Retry-After', '30'); return json(res, 429, { message: '请求过于频繁，请稍后再试。' }); }
      if (activeRequests >= MAX_ACTIVE_REQUESTS) { res.setHeader('Retry-After', '10'); return json(res, 429, { message: '当前访问较多，请稍后重试。' }); }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120000);
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      activeRequests++;
      let planId = '', planStartedAt = 0, activeRoomPlanId = '';
      try {
        const input = await readJson(req);
        const hostToken = typeof req.headers['x-host-token'] === 'string' ? req.headers['x-host-token'] : '';
        const memberToken = typeof req.headers['x-member-token'] === 'string' ? req.headers['x-member-token'] : '';
        if (isRoomCreate) {
          let hostOrigin = null;
          if (input.hostOrigin) {
            if (input.consent !== true) throw new ServiceError('CONSENT_REQUIRED', '须先同意将本次查询地点发送给高德地图。', 400);
            if (!service.configured) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置，不能查询真实地点或路线。', 503);
            hostOrigin = await service.resolveOrigin(input.hostOrigin, controller.signal);
          }
          const created = rooms.create({ preferences: input.preferences, hostName: input.hostName, hostBuffer: input.hostBuffer, hostOrigin });
          if (!res.destroyed) json(res, 200, created);
          return;
        }
        if (roomActionMatch) {
          const [, roomId, action] = roomActionMatch;
          if (action === 'close') {
            rooms.close(roomId, hostToken);
            if (!res.destroyed) json(res, 200, { closed: true });
            return;
          }
          if (action === 'preferences') {
            const room = rooms.updatePreferences(roomId, hostToken, input.preferences, { memberToken });
            if (!res.destroyed) json(res, 200, { room });
            return;
          }
          if (action === 'join') {
            if (input.consent !== true) throw new ServiceError('CONSENT_REQUIRED', '须先同意将本次查询地点发送给高德地图。', 400);
            if (!service.configured) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置，不能查询真实地点或路线。', 503);
            const origin = await service.resolveOrigin(input.origin, controller.signal);
            const joined = rooms.joinOrUpdate(roomId, { name: input.name, buffer: input.buffer, origin, memberToken, hostToken });
            if (!res.destroyed) json(res, 200, joined);
            return;
          }
          if (action === 'plan') {
            if (input.consent !== true) throw new ServiceError('CONSENT_REQUIRED', '须先同意将本次查询地点发送给高德地图。', 400);
            if (!service.configured) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置，不能查询真实地点或路线。', 503);
            const payload = rooms.getPlanPayload(roomId, hostToken);
            planId = typeof input.planId === 'string' ? input.planId : '';
            if (!PLAN_ID_PATTERN.test(planId)) throw new ServiceError('PLAN_ID_REQUIRED', '缺少有效的规划标识，请刷新页面后重试。', 400);
            prunePlans();
            rollPlanDay();
            if (dailyPlanBudget > 0 && plansToday >= dailyPlanBudget) return json(res, 503, { message: '今日规划额度已用完，请明天再来。' });
            if (plans.size >= maxActivePlans) { res.setHeader('Retry-After', '15'); return json(res, 429, { message: '当前同时计算的规划较多，请稍后重试。' }); }
            if ([...plans.values()].some(plan => plan.ip === ip)) { res.setHeader('Retry-After', '5'); return json(res, 429, { message: '你已有一个规划正在进行，请等待完成或取消。' }); }
            plans.set(planId, { progress: { phase: 'resolve', done: 0, total: 0 }, startedAt: Date.now(), ip });
            activeRoomPlanId = roomId;
            rooms.setPlanId(roomId, planId);
            plansToday++;
            if (dailyPlanBudget > 0 && plansToday === Math.ceil(dailyPlanBudget * 0.8)) console.log(JSON.stringify({ event: 'quota_warning', plansToday, dailyPlanBudget }));
            planStartedAt = Date.now();
            const result = await service.plan(payload, controller.signal, progress => { if (plans.has(planId)) plans.get(planId).progress = progress; });
            const room = rooms.setPlanResult(roomId, result, { memberToken, hostToken });
            console.log(JSON.stringify({ event: 'room_plan', planId, members: payload.members.length, venues: result.venues?.length ?? 0, evaluated: result.meta?.evaluated ?? 0, routePairs: result.meta?.routePairs ?? 0, degraded: Boolean(result.meta?.degraded), durationMs: Date.now() - planStartedAt }));
            if (!res.destroyed) json(res, 200, { room });
            return;
          }
        }
        if (input.consent !== true) throw new ServiceError('CONSENT_REQUIRED', '须先同意将本次查询地点发送给高德地图。', 400);
        if (name === 'api/staticmap') { await handleStaticMap(res, input); return; }
        if (!service.configured) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置，不能查询真实地点或路线。', 503);
        if (name === 'api/plan') {
          planId = typeof input.planId === 'string' ? input.planId : '';
          if (!PLAN_ID_PATTERN.test(planId)) throw new ServiceError('PLAN_ID_REQUIRED', '缺少有效的规划标识，请刷新页面后重试。', 400);
          prunePlans();
          rollPlanDay();
          if (dailyPlanBudget > 0 && plansToday >= dailyPlanBudget) return json(res, 503, { message: '今日规划额度已用完，请明天再来。' });
          if (plans.size >= maxActivePlans) { res.setHeader('Retry-After', '15'); return json(res, 429, { message: '当前同时计算的规划较多，请稍后重试。' }); }
          if ([...plans.values()].some(plan => plan.ip === ip)) { res.setHeader('Retry-After', '5'); return json(res, 429, { message: '你已有一个规划正在进行，请等待完成或取消。' }); }
          plans.set(planId, { progress: { phase: 'resolve', done: 0, total: 0 }, startedAt: Date.now(), ip });
          plansToday++;
          if (dailyPlanBudget > 0 && plansToday === Math.ceil(dailyPlanBudget * 0.8)) console.log(JSON.stringify({ event: 'quota_warning', plansToday, dailyPlanBudget }));
          planStartedAt = Date.now();
        }
        const result = name === 'api/search' ? await service.search(input, controller.signal)
          : name === 'api/resolve' ? await service.resolveOrigin(input, controller.signal)
          : await service.plan(input, controller.signal, progress => { if (plans.has(planId)) plans.get(planId).progress = progress; });
        if (name === 'api/plan') console.log(JSON.stringify({ event: 'plan', planId, members: Array.isArray(input.members) ? input.members.length : 0, venues: result.venues?.length ?? 0, evaluated: result.meta?.evaluated ?? 0, routePairs: result.meta?.routePairs ?? 0, degraded: Boolean(result.meta?.degraded), durationMs: Date.now() - planStartedAt }));
        if (!res.destroyed) json(res, 200, result);
      } catch (error) {
        if ((name === 'api/plan' || roomActionMatch?.[2] === 'plan') && planStartedAt) console.log(JSON.stringify({ event: 'plan_failed', planId, code: error.code || 'REQUEST_FAILED', durationMs: Date.now() - planStartedAt }));
        if (!res.destroyed) json(res, controller.signal.aborted ? 504 : error.status || (error instanceof RangeError ? 400 : 500), { code: error.code || 'REQUEST_FAILED', message: controller.signal.aborted ? '查询超时或已取消，请减少成员或稍后重试。' : error instanceof ServiceError || error instanceof RangeError ? error.message : '计算未完成，未生成推荐结果。' });
      } finally {
        controller.abort(); clearTimeout(timer); activeRequests--;
        if (activeRoomPlanId) rooms.setPlanId(activeRoomPlanId, '');
        if (planId) plans.delete(planId);
      }
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { ...baseHeaders, Allow: 'GET, HEAD' }).end(); return; }
    if (!publicFiles.has(name)) { res.writeHead(404, baseHeaders).end('Not found'); return; }
    try {
      const file = path.join(root, name), info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
      const ext = path.extname(file);
      const cacheControl = ext === '.html' ? 'no-store' : 'public, max-age=3600, must-revalidate';
      const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      const common = { ...baseHeaders, 'Cache-Control': cacheControl, ETag: etag };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, common).end(); return; }
      res.writeHead(200, { ...common, 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': info.size });
      res.end(req.method === 'HEAD' ? undefined : await readFile(file));
    } catch { res.writeHead(404, baseHeaders).end('Not found'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4173), host = process.env.HOST || '127.0.0.1';
  purgeStaticMapCache().catch(() => {});
  createServer().listen(port, host, () => console.log(`碰个头已启动 http://${host}:${port}`));
}
