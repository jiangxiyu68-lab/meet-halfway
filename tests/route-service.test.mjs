import test from 'node:test';
import assert from 'node:assert/strict';
import { apiNumber, parseLocation, normalizePoi, normalizeTransit, normalizeWalking, chooseRoute, createAmapClient, createRouteService, searchSeeds } from '../route-service.mjs';
import { createDefaultState } from '../core.mjs';
import { transitFixture, fixtureFetch, fixtureService } from './provider-fixture.mjs';
function input() { const state = createDefaultState(); state.members.forEach((m, i) => { m.origin = { lng: 121.4 + i * .1, lat: 31.2, system: 'gcj02', label: '授权测试坐标' }; }); return state; }

test('地图空数组、空字符串、布尔值不能变成零', () => { for (const v of [[], {}, null, undefined, '', '  ', false, true, -1, NaN, Infinity]) assert.equal(apiNumber(v), null); assert.equal(apiNumber('0'), 0); assert.equal(apiNumber('1800'), 1800); });
test('坐标响应缺失、交换纬度越界或错误格式被拒绝', () => { for (const v of [[], '', 'NaN,31', '31,121', '121,', '121,31;122,32']) assert.equal(parseLocation(v), null); assert.deepEqual(parseLocation('121.4,31.2'), { lng: 121.4, lat: 31.2, system: 'gcj02' }); });
test('候选地点优先入口，入口缺失时明确标注非入口坐标', () => { const poi = { id: 'a', name: 'a', location: '121.4,31.2', entr_location: '121.41,31.21', citycode: '021', address: [] }; const actual = normalizePoi(poi); assert.equal(actual.location.lng, 121.41); assert.equal(actual.address, ''); assert.match(normalizePoi({ ...poi, entr_location: [] }).entryKind, /入口未核实/); assert.equal(normalizePoi({ ...poi, location: [], entr_location: [] }), null); });
test('公交全程耗时不重复添加步行或候车', () => { const actual = normalizeTransit(transitFixture(1800, 500)); assert.equal(actual.durationSeconds, 1800); assert.equal(actual.walkingMeters, 500); assert.equal(actual.steps[0].seconds, 360); assert.equal(actual.transfers, 0); });
test('公交多备选线路不是多次换乘', () => { const raw = transitFixture(1800, 500, 1); raw.segments[0].bus.buslines.push({ ...raw.segments[0].bus.buslines[0], name: '并行备选' }); assert.equal(normalizeTransit(raw).transfers, 1); });
test('出租车、跨城铁路、缺少总时间或步行数据不入选', () => { for (const change of [r => r.cost.duration = [], r => r.segments[0].walking.distance = [], r => r.segments[0].taxi = { distance: '100' }, r => r.segments[0].railway = { name: 'G1' }]) { const raw = transitFixture(); change(raw); assert.equal(normalizeTransit(raw), null); } });
test('纯步行读取真实API耗时，缺失字段不能估算', () => { assert.equal(normalizeWalking({ cost: { duration: '120' }, distance: '100' }).durationSeconds, 120); assert.equal(normalizeWalking({ cost: { duration: [] }, distance: '100' }), null); assert.equal(normalizeWalking({ cost: { duration: '120' }, distance: [] }), null); });
test('选择满足步行/换乘限制的最快备选，再加个人缓冲', () => { const routes = [normalizeTransit(transitFixture(1200, 4000)), normalizeTransit(transitFixture(1800, 500)), normalizeTransit(transitFixture(900, 500, 4))]; const chosen = chooseRoute(routes, input(), 5); assert.equal(chosen.providerSeconds, 1800); assert.equal(chosen.bufferSeconds, 300); assert.equal(chosen.durationSeconds, 2100); });
test('无密钥不调用外部接口', async () => { let called = false; const client = createAmapClient({ fetchImpl: () => { called = true; } }); await assert.rejects(client.request('/x', {}), { code: 'NOT_CONFIGURED' }); assert.equal(called, false); });
test('上游认证、配额、HTTP和解析错误不泄露密钥', async () => { for (const response of [new Response(JSON.stringify({ status: '0', infocode: '10001', info: 'secret-key' })), new Response('secret-key', { status: 500 }), new Response('secret-key')]) { const client = createAmapClient({ key: 'secret-key', fetchImpl: async () => response, minInterval: 0 }); await assert.rejects(client.request('/x', {}), e => !e.message.includes('secret-key')); } });
test('已取消请求不会调用供应商', async () => { const client = createAmapClient({ key: 'test', fetchImpl: () => { throw new Error('must not call'); }, minInterval: 0 }); const controller = new AbortController(); controller.abort(); await assert.rejects(client.request('/x', {}, controller.signal), { name: 'AbortError' }); });
test('WGS84只转换一次，GCJ02不二次偏移，城市以服务端逆编码为准', async () => { const calls = [], service = fixtureService({ calls }); const first = await service.resolveOrigin({ lng: 121.4, lat: 31.2, system: 'wgs84', citycode: 'forged' }); assert.equal(first.lng, 121.405); assert.equal(first.system, 'gcj02'); assert.equal(first.citycode, '021'); assert.equal(first.city, '上海市'); await service.resolveOrigin(first); assert.equal(calls.filter(c => c.path.endsWith('/coordinate/convert')).length, 1); assert.equal(calls.filter(c => c.path.endsWith('/geocode/regeo')).length, 2); });
test('地址搜索同时提供地点与门牌，空结果不伪造', async () => { const service = fixtureService(); const found = await service.search({ query: '测试地址', city: '上海' }); assert.equal(found.results[0].entryKind, '地图提供的入口'); assert.deepEqual((await service.search({ query: '不存在', city: '上海' })).results, []); });
test('真实服务调用链以精确经纬度算路，使用V5日期时间，不用POI覆盖入口', async () => { const calls = [], state = input(); state.members[0].buffer = 5; const result = await fixtureService({ calls }).plan(state); assert.equal(result.meta.evaluated, 4); assert.equal(result.meta.routePairs, 8); assert.equal(result.venues[0].id, 'test-0'); const request = calls.find(c => c.path.endsWith('/transit/integrated')); assert.equal(request.origin, '121.400000,31.200000'); assert.equal(request.destination, '121.450000,31.220500'); assert.equal(request.city1, '021'); assert.equal(request.city2, '021'); assert.equal(request.AlternativeRoute, '5'); assert.equal(request.show_fields, 'cost'); assert.equal(request.date, state.departure.slice(0, 10)); assert.equal(request.time, '14-05'); assert.ok(!Object.hasOwn(request, 'originpoi') && !Object.hasOwn(request, 'destinationpoi')); assert.equal(result.candidates[0].routes[0].durationSeconds, 2100); });
test('跨午夜缓冲推迟查询日期而不是只改展示时间', async () => { const state = input(), calls = []; state.departure = `${state.departure.slice(0, 10)}T23:58`; state.members[0].buffer = 5; await fixtureService({ calls }).plan(state); const request = calls.find(c => c.path.endsWith('/transit/integrated')); assert.equal(request.time, '00-03'); assert.notEqual(request.date, state.departure.slice(0, 10)); });
test('一位成员没有路线，整个候选点排除且统计不完整', async () => { const result = await fixtureService({ missing: true }).plan(input()); assert.equal(result.meta.incomplete, 1); assert.ok(!result.venues.some(v => v.id === 'test-0')); });
test('跨城输入在候选和算路调用前拒绝', async () => { const calls = [], state = input(); state.members[1].origin.lat = 39.9; await assert.rejects(fixtureService({ calls }).plan(state), { code: 'CROSS_CITY' }); assert.ok(calls.every(c => c.path.endsWith('/geocode/regeo'))); });
test('非法成员、缓冲和坐标在网络调用前拒绝', async () => { const calls = [], service = fixtureService({ calls }); for (const modify of [s => s.members[0].buffer = -1, s => s.members[0].name = ' ', s => s.members[0].origin = null, s => s.members[1].id = 1]) { const state = input(); modify(state); await assert.rejects(service.plan(state), RangeError); } assert.equal(calls.length, 0); });
test('候选上限12，六人最多72组完整比较', async () => { const state = input(), calls = []; state.members = Array.from({ length: 6 }, (_, i) => ({ ...state.members[i % 2], id: i + 1 })); const original = fixtureFetch({ calls, count: 8 }); let batch = 0; const fetchImpl = async (url, opts) => { const response = await original(url, opts); if (!url.pathname.endsWith('/place/around')) return response; const json = await response.json(); json.pois.forEach(p => { p.id += `-${batch}`; }); batch++; return new Response(JSON.stringify(json)); }; const service = createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })); const result = await service.plan(state); assert.equal(result.meta.evaluated, 12); assert.equal(result.meta.routePairs, 72); assert.ok(result.meta.discovered > 12); });
test('缺少route字段属于服务错误而不是无路线成功', async () => { const original = fixtureFetch(); const service = createRouteService(createAmapClient({ key: 'test', minInterval: 0, fetchImpl: (url, opts) => url.pathname.endsWith('/transit/integrated') ? new Response('{"status":"1"}') : original(url, opts) })); await assert.rejects(service.plan(input()), { code: 'INVALID_ROUTE_RESPONSE' }); });
test('附近候选实际调用步行API并保留更快步行方案', async () => { const state = input(), calls = []; state.members.forEach(m => { m.origin = { lng: 121.45, lat: 31.22, system: 'gcj02' }; }); const result = await fixtureService({ calls }).plan(state); assert.ok(calls.some(c => c.path.endsWith('/direction/walking'))); assert.equal(result.venues[0].routes[0].mode, 'walk'); assert.equal(result.venues[0].routes[0].durationSeconds, 720); });
test('地理检索中心有界、同位置去重且不会用距离造时间', () => { const p = { lng: 121.4, lat: 31.2 }; assert.equal(searchSeeds([p, p]).length, 1); assert.ok(searchSeeds([p, { lng: 121.5, lat: 31.3 }]).length <= 3); });
test('5公里候选不足3个时自动扩至10公里兜底补搜', async () => {
  const calls = [], original = fixtureFetch({ calls, count: 1 });
  const fetchImpl = async (url, opts) => {
    const response = await original(url, opts);
    if (!url.pathname.endsWith('/place/around')) return response;
    const json = await response.json();
    if (url.searchParams.get('radius') === '10000') json.pois.push({ ...json.pois[0], id: 'extra-1', name: '十公里补搜地点' });
    return new Response(JSON.stringify(json), { headers: { 'Content-Type': 'application/json' } });
  };
  const service = createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 }));
  const result = await service.plan(input());
  assert.equal(result.meta.radiusMeters, 10000);
  assert.ok(calls.some(c => c.path.endsWith('/place/around') && c.radius === '10000'));
});
test('单条路线上游失败时返回部分结果并标记降级', async () => {
  const original = fixtureFetch();
  let transit = 0;
  const fetchImpl = async (url, opts) => {
    if (url.pathname.endsWith('/transit/integrated') && ++transit === 1) return new Response('{}', { status: 500 });
    return original(url, opts);
  };
  const result = await createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })).plan(input());
  assert.equal(result.meta.degraded, true);
  assert.equal(result.meta.failedRoutes, 1);
  assert.ok(result.meta.incomplete >= 1);
  assert.ok(result.venues.length > 0);
  assert.ok(result.venues.every(v => v.routes.every(Boolean)));
});
test('全部路线失败时不伪装成空结果', async () => {
  const original = fixtureFetch();
  const fetchImpl = async (url, opts) => url.pathname.endsWith('/transit/integrated') ? new Response('{}', { status: 500 }) : original(url, opts);
  await assert.rejects(createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })).plan(input()), { code: 'PROVIDER_UNAVAILABLE' });
});
test('部分检索失败时继续出结果并标记降级', async () => {
  const original = fixtureFetch();
  let around = 0;
  const fetchImpl = async (url, opts) => {
    if (url.pathname.endsWith('/place/around') && ++around === 1) return new Response('{}', { status: 500 });
    return original(url, opts);
  };
  const result = await createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })).plan(input());
  assert.equal(result.meta.degraded, true);
  assert.equal(result.meta.failedDiscovery, 1);
  assert.ok(result.venues.length > 0);
});
test('检索遇到日配额超限时向上抛出明确的额度用完错误', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ status: '0', infocode: '10003', info: 'DAILY_QUERY_OVER_LIMIT' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })).plan(input()), { code: 'QUOTA_EXCEEDED', message: /今日地图额度已用完/ });
});
test('路线上游全部配额超限时也返回明确的额度用完错误', async () => {
  const original = fixtureFetch();
  const fetchImpl = async (url, opts) => url.pathname.endsWith('/transit/integrated')
    ? new Response(JSON.stringify({ status: '0', infocode: '10044', info: 'DAILY_QUERY_OVER_LIMIT' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    : original(url, opts);
  await assert.rejects(createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 })).plan(input()), { code: 'QUOTA_EXCEEDED' });
});
test('plan 上报各阶段进度且不含任何隐私字段', async () => {
  const events = [];
  await fixtureService().plan(input(), undefined, progress => events.push(progress));
  assert.ok(events.some(e => e.phase === 'resolve' && e.done === e.total));
  assert.ok(events.some(e => e.phase === 'discover' && e.done === e.total));
  assert.ok(events.some(e => e.phase === 'route' && e.done === e.total));
  const raw = JSON.stringify(events);
  assert.ok(!raw.includes('121.') && !raw.includes('授权测试坐标'));
});
test('fastMode 只评估最多 5 个候选且二次算路命中短时缓存', async () => {
  const calls = [], original = fixtureFetch({ calls, count: 8 });
  let batch = 0;
  const fetchImpl = async (url, opts) => {
    const response = await original(url, opts);
    if (!url.pathname.endsWith('/place/around')) return response;
    const json = await response.json();
    json.pois.forEach((p, idx) => { p.id = `fast-${p.id}-${batch}`; p.entr_location = `${(121.45 + idx * .002 + batch * .0001).toFixed(6)},31.220500`; });
    batch++;
    return new Response(JSON.stringify(json), { headers: { 'Content-Type': 'application/json' } });
  };
  const service = createRouteService(createAmapClient({ key: 'test', fetchImpl, minInterval: 0 }));
  const state = { ...input(), fastMode: true };
  const first = await service.plan(state);
  assert.equal(first.meta.evaluated, 5);
  assert.equal(first.meta.maxCandidates, 5);
  assert.equal(first.meta.cacheHits, 0);
  const transitCallsBefore = calls.filter(c => c.path.endsWith('/transit/integrated')).length;
  batch = 0;
  const second = await service.plan(state);
  assert.equal(second.meta.cacheHits, 10);
  assert.equal(calls.filter(c => c.path.endsWith('/transit/integrated')).length, transitCallsBefore);
});
