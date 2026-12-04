import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile, utimes, stat } from 'node:fs/promises';
import { createServer, purgeStaticMapCache } from '../server.mjs';
import { fixtureService } from './provider-fixture.mjs';
import { createDefaultState } from '../core.mjs';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const POINTS = [{ lng: 121.4, lat: 31.2, color: '0xD58462', label: '1' }, { lng: 121.5, lat: 31.3, color: '0x719B84', label: '2' }];
const VENUE = { lng: 121.45, lat: 31.2205 };
const PLAN_A = 'plan-aaaaaaaaaaaaaaaa', PLAN_B = 'plan-bbbbbbbbbbbbbbbb';
function withEnv(t, vars) {
  const saved = {};
  for (const [name, value] of Object.entries(vars)) { saved[name] = process.env[name]; if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
}
async function listening(t, options) { const server = createServer(options); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve))); const base = `http://127.0.0.1:${server.address().port}`; const config = await (await fetch(`${base}/api/config`)).json(); return { base, token: config.token, config }; }
async function running(t, service = fixtureService(), options = {}) { return listening(t, { service, ...options }); }
async function staticFixture(t, respond) { const requests = []; const server = http.createServer((req, res) => { requests.push(req.url); respond(req, res); }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve))); return { requests, base: `http://127.0.0.1:${server.address().port}` }; }
async function tempCacheDir(t) { const dir = await mkdtemp(path.join(os.tmpdir(), 'staticmap-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
function post(base, token, body, path = 'resolve', headers = {}) { return fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token, ...headers }, body: JSON.stringify(body) }); }
function staticPost(base, token, { points = POINTS, venue = VENUE, consent = true, headers = {} } = {}) {
  return post(base, token, { points, venue, consent }, 'staticmap', headers);
}
function rawRequest(base, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: url.hostname, port: url.port, method, path: target, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const point = { lng: 121.4, lat: 31.2, system: 'wgs84', consent: true };
test('配置只声明静态图可用性，不暴露任何密钥', async t => { withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' }); const { config } = await running(t); assert.equal(config.configured, true); assert.deepEqual(config.map, { staticAvailable: true }); const raw = JSON.stringify(config); assert.ok(!raw.includes('test-service-key') && !raw.includes('test-only-not-a-real-key')); });
test('没有服务密钥时静态图不可用且接口503', async t => { withEnv(t, { AMAP_WEB_SERVICE_KEY: undefined, AMAP_KEY: undefined }); const { base, token, config } = await running(t); assert.equal(config.map, null); const response = await staticPost(base, token); assert.equal(response.status, 503); assert.equal((await response.json()).error, 'NOT_CONFIGURED'); });
test('静态图只接受POST，坐标不再进入URL', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  const { base } = await running(t);
  const response = await fetch(`${base}/api/staticmap?pts=121.4,31.2,0xD58462,1`);
  assert.equal(response.status, 405);
});
test('CSP保持严格：无高德脚本源、无unsafe-eval、无通配', async t => {
  const { base } = await running(t);
  const csp = (await fetch(base)).headers.get('Content-Security-Policy');
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /img-src 'self' data:;/);
  assert.match(csp, /connect-src 'self';/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.ok(!csp.includes('unsafe-eval'));
  assert.ok(!/amap|autonavi/.test(csp));
  for (const directive of csp.split(';')) assert.ok(!/^\s*(script-src|default-src)\s+[^;]*\*/.test(directive), directive);
});
test('静态地图参数校验失败返回400且不请求上游', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(TINY_PNG); });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base, token } = await running(t);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ lng: 121.4 + i / 100, lat: 31.2, color: '0xD58462', label: i < 9 ? String(i + 1) : String.fromCharCode(65 + i - 9) }));
  const cases = [
    { points: [] },
    { points: eleven },
    { points: 'not-an-array' },
    { points: [{ ...POINTS[0], lng: 181 }] },
    { points: [{ ...POINTS[0], lat: 91 }] },
    { points: [{ ...POINTS[0], color: '#D58462' }] },
    { points: [{ ...POINTS[0], color: '0xd58462' }] },
    { points: [{ ...POINTS[0], label: 'a' }] },
    { points: POINTS, venue: { lng: 999, lat: 31 } },
    { points: POINTS, venue: { lng: 121.4, lat: 'abc' } }
  ];
  for (const payload of cases) {
    const response = await staticPost(base, token, payload);
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.equal((await response.json()).error, 'INVALID_STATICMAP_PARAMS');
  }
  assert.equal(fixture.requests.length, 0);
});
test('静态地图缓存命中不再请求上游且参数符合约定', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(TINY_PNG); });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base, token } = await running(t);
  const first = await staticPost(base, token);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/png');
  assert.equal(first.headers.get('x-staticmap-cache'), 'miss');
  const second = await staticPost(base, token);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-staticmap-cache'), 'hit');
  assert.equal(fixture.requests.length, 1);
  const upstream = new URL(fixture.requests[0], 'http://upstream');
  assert.equal(upstream.pathname, '/v3/staticmap');
  assert.equal(upstream.searchParams.get('size'), '720*640');
  assert.equal(upstream.searchParams.get('scale'), '2');
  assert.ok(upstream.searchParams.get('markers').startsWith('mid,0xD58462,1:121.4,31.2|mid,0x719B84,2:121.5,31.3|'));
  assert.ok(upstream.searchParams.get('markers').endsWith('large,0xD94A22,M:121.45,31.2205'));
  assert.equal(upstream.searchParams.get('location'), '121.45,31.25');
  const zoom = Number(upstream.searchParams.get('zoom'));
  assert.ok(zoom >= 1 && zoom <= 17, `zoom=${zoom}`);
});
test('静态地图上游错误重试一次后502，日志不含密钥与坐标', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key-secret-value' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: '0', infocode: '20003', info: 'KEY 无效' })); });
  const logs = [], original = console.error;
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => { console.error = original; });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base, token } = await running(t);
  const response = await staticPost(base, token);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'STATICMAP_FAILED', code: '20003' });
  assert.equal(fixture.requests.length, 2);
  const logged = logs.join(' ');
  assert.ok(!logged.includes('test-service-key-secret-value'));
  assert.ok(!/121\.4|31\.2|121\.5|31\.3|31\.2205/.test(logged), logged);
  assert.ok(logged.includes('cache='));
});
test('启动清理30天以上的静态图缓存', async t => {
  const dir = await tempCacheDir(t);
  withEnv(t, { STATICMAP_CACHE_DIR: dir });
  const old = path.join(dir, 'old.png'), fresh = path.join(dir, 'fresh.png');
  await writeFile(old, TINY_PNG); await writeFile(fresh, TINY_PNG);
  const past = new Date(Date.now() - 31 * 86400000);
  await utimes(old, past, past);
  assert.equal(await purgeStaticMapCache(), 1);
  assert.ok(await stat(fresh).then(() => true, () => false));
  assert.ok(await stat(old).then(() => true, () => false) === false);
});
test('没有授权同意不能调用地图', async t => { const { base, token } = await running(t); const r = await post(base, token, { ...point, consent: false }); assert.equal(r.status, 400); assert.equal((await r.json()).code, 'CONSENT_REQUIRED'); });
test('跨站请求、无令牌、错误Host均被拒绝', async t => { const { base, token } = await running(t); assert.equal((await post(base, '', point)).status, 403); assert.equal((await post(base, token, point, 'resolve', { Origin: 'https://example.com' })).status, 403); const hostStatus = await new Promise((resolve, reject) => { http.get(`${base}/api/config`, { headers: { Host: 'attacker.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject); }); assert.equal(hostStatus, 403); });
test('配置未就绪返回503且不伪造推荐', async t => { const { base, token } = await running(t, { configured: false }); const response = await post(base, token, { ...createDefaultState(), consent: true, planId: PLAN_A }, 'plan'); assert.equal(response.status, 503); const body = await response.json(); assert.equal(body.code, 'NOT_CONFIGURED'); assert.ok(!body.venues); });
test('服务端模块、测试、环境文件不对网页开放', async t => { const { base } = await running(t); for (const path of ['route-service.mjs', 'server.mjs', '.env', 'tests/provider-fixture.mjs', '../package.json', '%2e%2e%2fpackage.json']) assert.equal((await fetch(`${base}/${path}`)).status, 404); });
test('HTML禁缓存；静态资源可协商缓存并返回304', async t => {
  const { base } = await running(t);
  const html = await fetch(base);
  assert.equal(html.headers.get('cache-control'), 'no-store');
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
  assert.match(html.headers.get('content-security-policy'), /script-src 'self'/);
  const first = await fetch(`${base}/styles.css`);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('cache-control'), /max-age=3600/);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const second = await fetch(`${base}/styles.css`, { headers: { 'If-None-Match': etag } });
  assert.equal(second.status, 304);
});
test('健康检查不泄露密钥并给出队列与规划计数', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'health-secret-value' });
  const { base } = await running(t);
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured, true);
  assert.equal(body.staticMap, true);
  assert.equal(typeof body.uptimeSeconds, 'number');
  assert.equal(typeof body.activePlans, 'number');
  assert.equal(typeof body.queueDepth, 'number');
  assert.equal(typeof body.plansToday, 'number');
  assert.ok(!JSON.stringify(body).includes('health-secret-value'));
});
test('错误类型、非法JSON和超大请求被拒绝', async t => { const { base, token } = await running(t); assert.equal((await post(base, token, point, 'resolve', { 'Content-Type': 'text/plain' })).status, 415); const bad = await fetch(`${base}/api/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: 'invalid' }); assert.equal(bad.status, 400); assert.equal((await post(base, token, { consent: true, x: 'x'.repeat(33000) })).status, 413); });
test('HTTP端到端完成转换核验与真实计算链（供应商为测试替身）', async t => { const { base, token } = await running(t); const resolve = await post(base, token, point); assert.equal(resolve.status, 200); assert.equal((await resolve.json()).lng, 121.405); const state = createDefaultState(); state.members.forEach((m, i) => m.origin = { lng: 121.4 + i * .1, lat: 31.2, system: 'gcj02' }); const response = await post(base, token, { ...state, consent: true, planId: PLAN_A }, 'plan'); assert.equal(response.status, 200); const result = await response.json(); assert.equal(result.venues[0].id, 'test-0'); assert.equal(result.meta.routePairs, 8); });
test('缺少 planId 的规划请求被拒绝', async t => { const { base, token } = await running(t); const response = await post(base, token, { consent: true }, 'plan'); assert.equal(response.status, 400); assert.equal((await response.json()).code, 'PLAN_ID_REQUIRED'); });
test('同一 IP 同时只执行一个规划，保护接口配额', async t => {
  let release;
  const service = { configured: true, plan: () => new Promise(resolve => { release = resolve; }) };
  const { base, token } = await running(t, service);
  const first = post(base, token, { consent: true, planId: PLAN_A }, 'plan');
  await new Promise(resolve => { const inspect = () => release ? resolve() : setImmediate(inspect); inspect(); });
  const second = await post(base, token, { consent: true, planId: PLAN_B }, 'plan');
  assert.equal(second.status, 429);
  assert.match(second.headers.get('retry-after'), /^\d+$/);
  release({ venues: [] });
  assert.equal((await first).status, 200);
});
test('不同 IP 的两个规划可并行，进度互不串台', async t => {
  const releases = [];
  const service = { configured: true, plan: (input, signal, onProgress) => { onProgress?.({ phase: 'route', done: input.members?.length || 1, total: 8, candidates: 4 }); return new Promise(resolve => releases.push(() => resolve({ venues: [] }))); } };
  const { base, token } = await running(t, service);
  const first = post(base, token, { consent: true, planId: PLAN_A, members: [{ id: 1 }] }, 'plan', { 'X-Forwarded-For': '203.0.113.1' });
  const second = post(base, token, { consent: true, planId: PLAN_B, members: [{ id: 1 }, { id: 2 }, { id: 3 }] }, 'plan', { 'X-Forwarded-For': '203.0.113.2' });
  await new Promise(resolve => { const inspect = () => releases.length === 2 ? resolve() : setImmediate(inspect); inspect(); });
  const progressA = await (await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`, { headers: { 'X-App-Token': token } })).json();
  const progressB = await (await fetch(`${base}/api/plan-progress?planId=${PLAN_B}`, { headers: { 'X-App-Token': token } })).json();
  assert.deepEqual(progressA, { active: true, phase: 'route', done: 1, total: 8, candidates: 4 });
  assert.deepEqual(progressB, { active: true, phase: 'route', done: 3, total: 8, candidates: 4 });
  const idle = await (await fetch(`${base}/api/plan-progress?planId=plan-cccccccccccccccc`, { headers: { 'X-App-Token': token } })).json();
  assert.deepEqual(idle, { active: false });
  releases.forEach(release => release());
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});
test('单 IP 请求超过每分钟上限返回429', async t => {
  const { base, token } = await running(t, fixtureService(), { rateLimitPerMin: 2 });
  assert.equal((await post(base, token, point)).status, 200);
  assert.equal((await post(base, token, point)).status, 200);
  const third = await post(base, token, point);
  assert.equal(third.status, 429);
  assert.match(third.headers.get('retry-after'), /^\d+$/);
});
test('每日规划达到预算后返回明确的额度用完文案', async t => {
  const service = { configured: true, plan: async () => ({ venues: [] }) };
  const { base, token } = await running(t, service, { dailyPlanBudget: 1 });
  assert.equal((await post(base, token, { consent: true, planId: PLAN_A }, 'plan')).status, 200);
  const blocked = await post(base, token, { consent: true, planId: PLAN_B }, 'plan');
  assert.equal(blocked.status, 503);
  assert.match((await blocked.json()).message, /今日规划额度已用完/);
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.plansToday, 1);
  assert.equal(health.dailyPlanBudget, 1);
});
test('ALLOWED_HOSTS 与 PUBLIC_ORIGIN 生效，未列出的来源被拒绝', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: undefined, AMAP_KEY: undefined });
  const server = createServer({ service: fixtureService(), allowedHosts: ['meethalfway.cn'], publicOrigin: 'https://meethalfway.cn' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const allowed = await rawRequest(base, { path: '/api/config', headers: { Host: 'meethalfway.cn' } });
  assert.equal(allowed.status, 200);
  const token = JSON.parse(allowed.body).token;
  const badHost = await rawRequest(base, { path: '/api/config', headers: { Host: 'attacker.example' } });
  assert.equal(badHost.status, 403);
  const body = JSON.stringify({ ...point });
  const allowedPost = await rawRequest(base, { method: 'POST', path: '/api/resolve', headers: { Host: 'meethalfway.cn', 'Content-Type': 'application/json', 'X-App-Token': token, Origin: 'https://meethalfway.cn', 'Content-Length': Buffer.byteLength(body) }, body });
  assert.equal(allowedPost.status, 200);
  const badOrigin = await rawRequest(base, { method: 'POST', path: '/api/resolve', headers: { Host: 'meethalfway.cn', 'Content-Type': 'application/json', 'X-App-Token': token, Origin: 'https://evil.example', 'Content-Length': Buffer.byteLength(body) }, body });
  assert.equal(badOrigin.status, 403);
});
test('静态图缓存超过文件数上限时按时间淘汰最旧文件', async t => {
  const dir = await tempCacheDir(t);
  withEnv(t, { STATICMAP_CACHE_DIR: dir });
  const files = ['a.png', 'b.png', 'c.png'];
  for (let i = 0; i < files.length; i++) {
    const file = path.join(dir, files[i]);
    await writeFile(file, TINY_PNG);
    const mtime = new Date(Date.now() - (3 - i) * 3600000);
    await utimes(file, mtime, mtime);
  }
  assert.equal(await purgeStaticMapCache(Date.now(), 2), 1);
  assert.equal(await stat(path.join(dir, 'a.png')).then(() => true, () => false), false);
  assert.equal(await stat(path.join(dir, 'b.png')).then(() => true, () => false), true);
  assert.equal(await stat(path.join(dir, 'c.png')).then(() => true, () => false), true);
});
test('并发相同静态图请求只向上游发起一次请求', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  let releaseUpstream;
  const fixture = await staticFixture(t, async (req, res) => {
    await new Promise(resolve => { releaseUpstream = resolve; });
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(TINY_PNG);
  });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base, token } = await running(t);
  const first = staticPost(base, token);
  const second = staticPost(base, token);
  await new Promise(resolve => { const inspect = () => releaseUpstream ? resolve() : setImmediate(inspect); inspect(); });
  releaseUpstream();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(fixture.requests.length, 1);
});
test('规划日志只记数量与耗时，不含坐标与姓名', async t => {
  const logs = [], original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  t.after(() => { console.log = original; });
  const { base, token } = await running(t);
  const state = createDefaultState();
  state.members[0].name = '张三';
  state.members.forEach((m, i) => m.origin = { lng: 121.4 + i * .1, lat: 31.2, system: 'gcj02' });
  const response = await post(base, token, { ...state, consent: true, planId: PLAN_A }, 'plan');
  assert.equal(response.status, 200);
  const line = logs.find(entry => entry.includes('"event":"plan"'));
  assert.ok(line, logs.join('\n'));
  assert.ok(!/121\.4|31\.2|张三/.test(line), line);
  assert.equal(JSON.parse(line).members, 2);
  assert.equal(JSON.parse(line).routePairs, 8);
});
test('plan-progress 校验令牌并按 planId 返回各自进度', async t => {
  let release;
  const service = { configured: true, plan: (input, signal, onProgress) => { onProgress?.({ phase: 'route', done: 3, total: 8, candidates: 4 }); return new Promise(resolve => { release = resolve; }); } };
  const { base, token } = await running(t, service);
  assert.equal((await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`)).status, 403);
  const idle = await fetch(`${base}/api/plan-progress`, { headers: { 'X-App-Token': token } });
  assert.equal(idle.status, 200);
  assert.deepEqual(await idle.json(), { active: false });
  const runningPlan = post(base, token, { consent: true, planId: PLAN_A }, 'plan');
  await new Promise(resolve => { const inspect = () => release ? resolve() : setImmediate(inspect); inspect(); });
  const active = await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`, { headers: { 'X-App-Token': token } });
  assert.equal(active.status, 200);
  assert.deepEqual(await active.json(), { active: true, phase: 'route', done: 3, total: 8, candidates: 4 });
  const other = await fetch(`${base}/api/plan-progress?planId=${PLAN_B}`, { headers: { 'X-App-Token': token } });
  assert.deepEqual(await other.json(), { active: false });
  release({ venues: [] });
  await runningPlan;
  const after = await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`, { headers: { 'X-App-Token': token } });
  assert.deepEqual(await after.json(), { active: false });
});
test('配置分享口令时保护全部地图接口且不泄露口令原文', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(TINY_PNG); });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base, token, config } = await running(t, fixtureService(), { accessCode: 'friend-secret-88' });
  assert.equal(config.accessCodeRequired, true);
  assert.ok(!JSON.stringify(config).includes('friend-secret-88'));
  assert.equal((await post(base, token, point)).status, 401);
  assert.equal((await post(base, token, point, 'resolve', { 'X-Access-Code': 'wrong' })).status, 401);
  assert.equal((await staticPost(base, token)).status, 401);
  assert.equal((await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`, { headers: { 'X-App-Token': token } })).status, 401);
  assert.equal((await post(base, token, point, 'resolve', { 'X-Access-Code': 'friend-secret-88' })).status, 200);
  assert.equal((await staticPost(base, token, { headers: { 'X-Access-Code': 'friend-secret-88' } })).status, 200);
  assert.equal((await fetch(`${base}/api/plan-progress?planId=${PLAN_A}`, { headers: { 'X-App-Token': token, 'X-Access-Code': 'friend-secret-88' } })).status, 200);
});
test('未配置分享口令时 config 声明无需口令且接口直接放行', async t => {
  const { base, token, config } = await running(t);
  assert.equal(config.accessCodeRequired, false);
  assert.equal((await post(base, token, point)).status, 200);
});
test('trustProxy 开启时按 X-Forwarded-For 独立限流', async t => {
  const { base, token } = await running(t, fixtureService(), { trustProxy: true, rateLimitPerMin: 1 });
  assert.equal((await post(base, token, point, 'resolve', { 'X-Forwarded-For': '198.51.100.1' })).status, 200);
  assert.equal((await post(base, token, point, 'resolve', { 'X-Forwarded-For': '198.51.100.1' })).status, 429);
  assert.equal((await post(base, token, point, 'resolve', { 'X-Forwarded-For': '198.51.100.2' })).status, 200);
});
test('匿名协作房间端到端流程隔离隐私并支持销毁', async t => {
  const { base, token } = await running(t);
  const createdRes = await post(base, token, {
    consent: true, hostName: '发起甲', hostBuffer: 5,
    hostOrigin: { lng: 121.4, lat: 31.2, system: 'gcj02', label: '甲私密住址' }
  }, 'rooms');
  assert.equal(createdRes.status, 200);
  const created = await createdRes.json();
  const joinRes = await post(base, token, {
    consent: true, name: '朋友乙', buffer: 0,
    origin: { lng: 121.5, lat: 31.2, system: 'gcj02', label: '乙私密公司' }
  }, `rooms/${created.roomId}/join`);
  assert.equal(joinRes.status, 200);
  const joined = await joinRes.json();
  assert.ok(!JSON.stringify(joined.room).includes('甲私密住址'));
  assert.ok(!JSON.stringify(joined.room).includes('121.400000'));
  const planRes = await post(base, token, { consent: true, planId: PLAN_A }, `rooms/${created.roomId}/plan`, { 'X-Host-Token': created.hostToken, 'X-Member-Token': created.memberToken });
  assert.equal(planRes.status, 200);
  const hostRoom = (await planRes.json()).room;
  assert.ok(hostRoom.result.venues.length > 0);
  assert.ok(!JSON.stringify(hostRoom).includes('乙私密公司'));
  assert.equal((await post(base, token, {}, `rooms/${created.roomId}/close`, { 'X-Host-Token': created.hostToken })).status, 200);
  assert.equal((await fetch(`${base}/api/rooms/${created.roomId}`, { headers: { 'X-App-Token': token } })).status, 404);
});
test('Render 环境变量自动识别域名与本机健康检查探活', async t => {
  withEnv(t, { RENDER_EXTERNAL_HOSTNAME: 'meet-halfway-vibelab.onrender.com', RENDER_EXTERNAL_URL: 'https://meet-halfway-vibelab.onrender.com', ALLOWED_HOSTS: undefined, PUBLIC_ORIGIN: undefined });
  const server = createServer({ service: fixtureService() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await fetch(`${base}/api/config`)).status, 403);
  const allowed = await rawRequest(base, { path: '/api/config', headers: { Host: 'meet-halfway-vibelab.onrender.com' } });
  assert.equal(allowed.status, 200);
  const token = JSON.parse(allowed.body).token;
  const body = JSON.stringify({ ...point });
  const allowedPost = await rawRequest(base, { method: 'POST', path: '/api/resolve', headers: { Host: 'meet-halfway-vibelab.onrender.com', 'Content-Type': 'application/json', 'X-App-Token': token, Origin: 'https://meet-halfway-vibelab.onrender.com', 'Content-Length': Buffer.byteLength(body) }, body });
  assert.equal(allowedPost.status, 200);
});
