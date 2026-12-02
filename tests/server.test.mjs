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
const PTS = 'pts=121.4,31.2,0xD58462,1|121.5,31.3,0x719B84,2&venue=121.45,31.2205';
function withEnv(t, vars) {
  const saved = {};
  for (const [name, value] of Object.entries(vars)) { saved[name] = process.env[name]; if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
}
async function listening(t, options) { const server = createServer(options); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve))); const base = `http://127.0.0.1:${server.address().port}`; const config = await (await fetch(`${base}/api/config`)).json(); return { base, token: config.token, config }; }
async function running(t, service = fixtureService()) { return listening(t, { service }); }
async function staticFixture(t, respond) { const requests = []; const server = http.createServer((req, res) => { requests.push(req.url); respond(req, res); }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve))); return { requests, base: `http://127.0.0.1:${server.address().port}` }; }
async function tempCacheDir(t) { const dir = await mkdtemp(path.join(os.tmpdir(), 'staticmap-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
function post(base, token, body, path = 'resolve', headers = {}) { return fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token, ...headers }, body: JSON.stringify(body) }); }
const point = { lng: 121.4, lat: 31.2, system: 'wgs84', consent: true };
test('配置只声明静态图可用性，不暴露任何密钥', async t => { withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' }); const { config } = await running(t); assert.equal(config.configured, true); assert.deepEqual(config.map, { staticAvailable: true }); const raw = JSON.stringify(config); assert.ok(!raw.includes('test-service-key') && !raw.includes('test-only-not-a-real-key')); });
test('没有服务密钥时静态图不可用且接口503', async t => { withEnv(t, { AMAP_WEB_SERVICE_KEY: undefined, AMAP_KEY: undefined }); const { base, config } = await running(t); assert.equal(config.map, null); const response = await fetch(`${base}/api/staticmap?${PTS}`); assert.equal(response.status, 503); assert.equal((await response.json()).error, 'NOT_CONFIGURED'); });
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
  const { base } = await running(t);
  const many = Array.from({ length: 10 }, (_, i) => `121.${i},31.${i},0xD58462,${i < 9 ? i + 1 : 'A'}`).join('|');
  for (const query of ['pts=', `pts=${many}|122.4,32.4,0xD58462,B`, 'pts=181,31.2,0xD58462,1', 'pts=121.4,91,0xD58462,1', 'pts=121.4,31.2,#D58462,1', 'pts=121.4,31.2,0xd58462,1', 'pts=121.4,31.2,0xD58462,a', 'pts=121.4,31.2,0xD58462,1&venue=999,31', 'pts=121.4,31.2,0xD58462,1&venue=121.4,abc']) {
    const response = await fetch(`${base}/api/staticmap?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).error, 'INVALID_STATICMAP_PARAMS');
  }
  assert.equal(fixture.requests.length, 0);
});
test('静态地图缓存命中不再请求上游且参数符合约定', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(TINY_PNG); });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base } = await running(t);
  const first = await fetch(`${base}/api/staticmap?${PTS}`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/png');
  assert.equal(first.headers.get('x-staticmap-cache'), 'miss');
  const second = await fetch(`${base}/api/staticmap?${PTS}`);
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
test('静态地图上游错误重试一次后502且响应与日志不含密钥', async t => {
  withEnv(t, { AMAP_WEB_SERVICE_KEY: 'test-service-key-secret-value' });
  const fixture = await staticFixture(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: '0', infocode: '20003', info: 'KEY 无效' })); });
  const logs = [], original = console.error;
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => { console.error = original; });
  withEnv(t, { AMAP_STATIC_BASE: fixture.base, STATICMAP_CACHE_DIR: await tempCacheDir(t) });
  const { base } = await running(t);
  const response = await fetch(`${base}/api/staticmap?${PTS}`);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'STATICMAP_FAILED', code: '20003' });
  assert.equal(fixture.requests.length, 2);
  const leaked = JSON.stringify({ error: 'STATICMAP_FAILED', code: '20003' }) + logs.join(' ');
  assert.ok(!leaked.includes('test-service-key-secret-value'));
  assert.ok(logs.join(' ').includes('***'));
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
test('配置未就绪返回503且不伪造推荐', async t => { const { base, token } = await running(t, { configured: false }); const response = await post(base, token, { ...createDefaultState(), consent: true }, 'plan'); assert.equal(response.status, 503); const body = await response.json(); assert.equal(body.code, 'NOT_CONFIGURED'); assert.ok(!body.venues); });
test('服务端模块、测试、环境文件不对网页开放', async t => { const { base } = await running(t); for (const path of ['route-service.mjs', 'server.mjs', '.env', 'tests/provider-fixture.mjs', '../package.json', '%2e%2e%2fpackage.json']) assert.equal((await fetch(`${base}/${path}`)).status, 404); });
test('安全响应禁缓存、禁嗅探和第三方脚本', async t => { const { base } = await running(t); const response = await fetch(base); assert.equal(response.headers.get('Cache-Control'), 'no-store'); assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff'); assert.match(response.headers.get('Content-Security-Policy'), /script-src 'self'/); });
test('错误类型、非法JSON和超大请求被拒绝', async t => { const { base, token } = await running(t); assert.equal((await post(base, token, point, 'resolve', { 'Content-Type': 'text/plain' })).status, 415); const bad = await fetch(`${base}/api/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: 'invalid' }); assert.equal(bad.status, 400); assert.equal((await post(base, token, { consent: true, x: 'x'.repeat(33000) })).status, 413); });
test('HTTP端到端完成转换核验与真实计算链（供应商为测试替身）', async t => { const { base, token } = await running(t); const resolve = await post(base, token, point); assert.equal(resolve.status, 200); assert.equal((await resolve.json()).lng, 121.405); const state = createDefaultState(); state.members.forEach((m, i) => m.origin = { lng: 121.4 + i * .1, lat: 31.2, system: 'gcj02' }); const response = await post(base, token, { ...state, consent: true }, 'plan'); assert.equal(response.status, 200); const result = await response.json(); assert.equal(result.venues[0].id, 'test-0'); assert.equal(result.meta.routePairs, 8); });
test('同一服务同时只执行一个规划，保护接口配额', async t => { let release; const service = { configured: true, plan: () => new Promise(resolve => { release = resolve; }) }; const { base, token } = await running(t, service); const first = post(base, token, { consent: true }, 'plan'); await new Promise(resolve => { const inspect = () => release ? resolve() : setImmediate(inspect); inspect(); }); const second = await post(base, token, { consent: true }, 'plan'); assert.equal(second.status, 429); release({ venues: [] }); assert.equal((await first).status, 200); });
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
  const { base } = await running(t);
  const first = fetch(`${base}/api/staticmap?${PTS}`);
  const second = fetch(`${base}/api/staticmap?${PTS}`);
  await new Promise(resolve => { const inspect = () => releaseUpstream ? resolve() : setImmediate(inspect); inspect(); });
  releaseUpstream();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(fixture.requests.length, 1);
});
test('plan-progress 校验令牌并反映规划进度状态', async t => {
  let release;
  const service = { configured: true, plan: (input, signal, onProgress) => { onProgress?.({ phase: 'route', done: 3, total: 8, candidates: 4 }); return new Promise(resolve => { release = resolve; }); } };
  const { base, token } = await running(t, service);
  assert.equal((await fetch(`${base}/api/plan-progress`)).status, 403);
  const idle = await fetch(`${base}/api/plan-progress`, { headers: { 'X-App-Token': token } });
  assert.equal(idle.status, 200);
  assert.deepEqual(await idle.json(), { active: false });
  const runningPlan = post(base, token, { consent: true }, 'plan');
  await new Promise(resolve => { const inspect = () => release ? resolve() : setImmediate(inspect); inspect(); });
  const active = await fetch(`${base}/api/plan-progress`, { headers: { 'X-App-Token': token } });
  assert.equal(active.status, 200);
  assert.deepEqual(await active.json(), { active: true, phase: 'route', done: 3, total: 8, candidates: 4 });
  release({ venues: [] });
  await runningPlan;
  const after = await fetch(`${base}/api/plan-progress`, { headers: { 'X-App-Token': token } });
  assert.deepEqual(await after.json(), { active: false });
});
