import test from 'node:test';
import assert from 'node:assert/strict';
import { commuteMetrics, rankVenues, summarizeCandidates, createDefaultState, restoreState, savedPreferences, escapeHtml, planText, beijingDateTime, parseDeparture, validatePreferences, validateCoordinate, amapNavigationUrl, amapMarkerUrl, validateStaticMapPoint, validateStaticMapRequest, staticMapCenter, staticMapZoom, staticMapMarkersParam } from '../core.mjs';
const now = new Date('2026-11-16T02:00:00Z');
const defaults = () => createDefaultState(now);
function venue(id, times, tags = ['walk']) { return { id, name: id, address: '目的地公开地址', tags, routes: times.map(minutes => minutes == null ? null : { durationSeconds: minutes * 60, walkingMeters: 500, transfers: 0 }) }; }

test('公平成本是 60/30/10 的分钟权重', () => { const m = commuteMetrics([31, 38, 23, 35]); assert.equal(m.total, 127); assert.equal(m.mean, 31.75); assert.equal(m.spread, 15); assert.ok(Math.abs(m.fairCost - 30.475) < 1e-10); });
test('拒绝空值、负耗时和非有限数值', () => { for (const times of [[], [1, -1], [NaN], [Infinity], ['10'], null]) assert.throws(() => commuteMetrics(times), TypeError); });
test('零秒路线有效且不会与缺失混淆', () => { assert.equal(rankVenues(defaults(), [venue('zero', [0, 0])]).length, 1); assert.equal(rankVenues(defaults(), [venue('missing', [0, null])]).length, 0); });
test('公平、省时、兴趣使用不同的显式规则', () => { const venues = [venue('fair', [30, 32]), venue('fast', [20, 35]), venue('fun', [40, 25], ['walk', 'coffee'])]; assert.equal(rankVenues(defaults(), venues)[0].id, 'fair'); assert.equal(rankVenues({ ...defaults(), strategy: 'fast' }, venues)[0].id, 'fast'); assert.equal(rankVenues({ ...defaults(), strategy: 'fun' }, venues)[0].id, 'fun'); });
test('上限包含边界，但多一秒必须排除', () => { assert.equal(rankVenues({ ...defaults(), limit: 30 }, [venue('ok', [30, 20])]).length, 1); assert.equal(rankVenues({ ...defaults(), limit: 30 }, [venue('over', [30 + 1 / 60, 20])]).length, 0); });
test('不允许任何成员缺少或持有无效路线', () => { for (const times of [[30, null], [NaN, 30], [Infinity, 30], [-1, 30]]) assert.equal(rankVenues(defaults(), [venue('a', times)]).length, 0); assert.equal(rankVenues(defaults(), [venue('a', [30])]).length, 0); });
test('全程步行和换乘上限按个人过滤', () => { const a = venue('a', [30, 30]); a.routes[1].walkingMeters = 2001; assert.equal(rankVenues(defaults(), [a]).length, 0); a.routes[1].walkingMeters = 2000; a.routes[1].transfers = 3; assert.equal(rankVenues(defaults(), [a]).length, 0); a.routes[1].transfers = 2; assert.equal(rankVenues(defaults(), [a]).length, 1); });
test('不会为了差距较小推荐对所有人都更慢的地点', () => { const a = venue('better', [5, 40]), b = venue('dominated', [25, 45]); assert.ok(commuteMetrics([25, 45]).fairCost < commuteMetrics([5, 40]).fairCost); assert.deepEqual(rankVenues(defaults(), [a, b]).map(v => v.id), ['better']); });
test('兴趣优先保留通勤略慢但兴趣匹配更多的地点', () => { const a = venue('a', [10, 10]), b = venue('b', [20, 20], ['walk', 'coffee']); assert.equal(rankVenues({ ...defaults(), strategy: 'fun' }, [a, b])[0].id, 'b'); });
test('兴趣匹配至少一项；没有兴趣则不限制类别', () => { const a = venue('a', [10, 10], ['park']); assert.equal(rankVenues(defaults(), [a]).length, 0); assert.equal(rankVenues({ ...defaults(), interests: [] }, [a]).length, 1); });
test('同地点六人仍逐人统计，排序不修改输入', () => { const state = { ...defaults(), members: Array.from({ length: 6 }, (_, i) => ({ id: i + 1 })) }; const venues = [venue('a', [30, 30, 30, 30, 30, 30])], before = structuredClone({ state, venues }); assert.equal(rankVenues(state, venues)[0].total, 180); assert.deepEqual({ state, venues }, before); });
test('成员人数与原型链策略值被拒绝', () => { for (const count of [0, 1, 7]) assert.throws(() => rankVenues({ ...defaults(), members: Array(count) }, []), RangeError); for (const strategy of ['constructor', '__proto__']) assert.throws(() => rankVenues({ ...defaults(), strategy }, []), RangeError); });
test('经纬度范围、数值类型及坐标系严格验证', () => { for (const p of [{ lng: 181, lat: 30, system: 'gcj02' }, { lng: 121, lat: 91, system: 'wgs84' }, { lng: '121', lat: 30, system: 'gcj02' }, { lng: NaN, lat: 30, system: 'gcj02' }, { lng: 121, lat: 30, system: 'bd09' }]) assert.throws(() => validateCoordinate(p), RangeError); assert.deepEqual(validateCoordinate({ lng: 121.12345678, lat: 31, system: 'gcj02' }), { lng: 121.123457, lat: 31, system: 'gcj02' }); });
test('北京时间不依赖运行机器时区', () => { assert.equal(beijingDateTime(new Date('2026-11-16T20:05:00Z')), '2026-11-17T04:05'); assert.equal(parseDeparture('2026-11-17T14:00').toISOString(), '2026-11-17T06:00:00.000Z'); });
test('不存在的日期、过去时间和超过七天的时间被拒绝', () => { for (const value of ['2026-02-30T14:00', '2026-11-17T24:00', '', 'bad']) assert.throws(() => parseDeparture(value)); for (const departure of ['2026-11-16T09:00', '2026-12-01T14:00']) assert.throws(() => validatePreferences({ ...defaults(), departure }, now)); });
test('偏好恢复与保存都不能持久化地址、坐标和姓名', () => { const state = defaults(); state.members[0].origin = { lng: 121.123456, lat: 31.876543, label: '私人地址' }; const raw = JSON.stringify({ ...state, key: 'secret' }); const restored = restoreState(raw, now); assert.deepEqual(restored, defaults()); assert.ok(!JSON.stringify(savedPreferences(state)).includes('121.123456')); assert.ok(!Object.hasOwn(savedPreferences(state), 'members')); });
test('损坏、恶意或过期状态回退到干净默认值', () => { for (const raw of ['null', '[]', 'bad', '{}', JSON.stringify({ ...defaults(), strategy: '__proto__' }), JSON.stringify({ ...defaults(), departure: '2020-01-01T14:00' })]) assert.deepEqual(restoreState(raw, now), defaults()); });
test('成员文本进行HTML转义', () => { assert.equal(escapeHtml('<img src=x>'), '&lt;img src=x&gt;'); assert.equal(escapeHtml('"&\''), '&quot;&amp;&#39;'); });
test('分享保留目的地与估算限制，不包含任何起点与路线细节', () => { const state = defaults(); state.members[0].origin = { label: '私人门牌', lng: 121.123456 }; const v = rankVenues(state, [venue('destination', [30, 32])])[0]; v.routes[0].steps = [{ text: '私有上车站' }]; const result = planText(v, state); for (const secret of ['私人门牌', '121.123456', '私有上车站']) assert.ok(!result.includes(secret)); for (const required of ['地图', '不保证', '目的地公开地址', '32 分钟']) assert.ok(result.includes(required)); });
test('穷举时间矩阵确保每个策略的上限和排序不变量', () => { for (const strategy of ['fair', 'fast', 'fun']) for (const x of [0, 20, 40, 80]) for (const y of [0, 20, 40, 80]) { const results = rankVenues({ ...defaults(), strategy }, [venue('a', [x, y]), venue('b', [y, x]), venue('c', [25, 35])]); assert.ok(results.every(v => v.max <= 60)); for (let i = 1; i < results.length; i++) assert.ok(strategy === 'fast' ? results[i - 1].total <= results[i].total : results[i - 1].fairCost <= results[i].fairCost); } });
const navVenue = { name: '梧桐 & 咖啡 街区', address: '样例路 1 号', location: { lng: 121.456, lat: 31.22, system: 'gcj02' } };
test('高德导航链接经度在前、只编码名称且不携带密钥', () => {
  const url = amapNavigationUrl({ lng: 121.4, lat: 31.2, system: 'gcj02', label: '家 & 公司 门口' }, navVenue, 'transit');
  assert.ok(url.startsWith('https://uri.amap.com/navigation?'));
  assert.ok(url.includes(`from=121.4,31.2,${encodeURIComponent('家 & 公司 门口')}`), url);
  assert.ok(url.includes(`to=121.456,31.22,${encodeURIComponent('梧桐 & 咖啡 街区')}`), url);
  assert.ok(!url.includes('家 & 公司 门口') && !url.includes('梧桐 & 咖啡 街区'));
  assert.ok(url.includes('mode=bus') && url.includes('policy=0'));
  assert.ok(url.includes('src=meet-halfway') && url.includes('coordinate=gaode') && url.includes('callnative=1'));
  assert.ok(!/[?&](key|jscode|secret)=/i.test(url));
});
test('步行路线用 walk 且不带 policy，缺少名称时回退为起点', () => {
  const url = amapNavigationUrl({ lng: 121.4, lat: 31.2, system: 'gcj02' }, navVenue, 'walk');
  assert.ok(url.includes('mode=walk')); assert.ok(!url.includes('policy='));
  assert.ok(url.includes(`from=121.4,31.2,${encodeURIComponent('起点')}`), url);
  assert.equal(amapNavigationUrl({ lng: 1, lat: 2, label: '甲' }, navVenue, 'undefined-mode').includes('mode=bus'), true);
});
test('高德标记链接只含坐标、名称与来源参数', () => {
  const url = amapMarkerUrl(navVenue);
  assert.equal(url, `https://uri.amap.com/marker?position=121.456,31.22&name=${encodeURIComponent('梧桐 & 咖啡 街区')}&src=meet-halfway&coordinate=gaode&callnative=1`);
  assert.ok(!/[?&](key|jscode|secret)=/i.test(url));
});
test('导航与标记链接不会带入服务密钥或安全密钥', () => {
  const secrets = [process.env.AMAP_WEB_SERVICE_KEY, process.env.AMAP_KEY, process.env.AMAP_WEB_JS_KEY, process.env.AMAP_WEB_JS_SECRET].filter(value => typeof value === 'string' && value.length >= 8);
  const urls = [amapNavigationUrl({ lng: 121.4, lat: 31.2, label: '起点甲' }, navVenue, 'transit'), amapMarkerUrl(navVenue)];
  for (const secret of secrets) for (const url of urls) assert.ok(!url.includes(secret));
});
const staticPoint = (lng, lat, extra = {}) => ({ lng, lat, color: '0xD58462', label: '1', ...extra });
test('静态地图点位严格校验坐标、颜色与编号', () => {
  for (const bad of [staticPoint(181, 31), staticPoint(121, -91), staticPoint(NaN, 31), staticPoint(121, 31, { color: '#d58462' }), staticPoint(121, 31, { color: '0xd58462' }), staticPoint(121, 31, { color: '0xD5846' }), staticPoint(121, 31, { color: '0xD584622' }), staticPoint(121, 31, { label: 'a' }), staticPoint(121, 31, { label: '10' }), staticPoint(121, 31, { label: '' })]) assert.throws(() => validateStaticMapPoint(bad), RangeError);
  assert.deepEqual(validateStaticMapPoint(staticPoint(121.4, 31.2)), staticPoint(121.4, 31.2));
  assert.throws(() => validateStaticMapRequest([]), RangeError);
  assert.throws(() => validateStaticMapRequest('121,31'), RangeError);
  assert.throws(() => validateStaticMapRequest(Array.from({ length: 11 }, (_, i) => staticPoint(121 + i * 0.01, 31, { label: i < 9 ? String(i + 1) : String.fromCharCode(65 + i - 9) }))), RangeError);
  assert.equal(validateStaticMapRequest(Array.from({ length: 10 }, (_, i) => staticPoint(121 + i * 0.01, 31, { label: i < 9 ? String(i + 1) : String.fromCharCode(65 + i - 9) }))).length, 10);
});
test('静态地图中心取外接框中心', () => {
  assert.deepEqual(staticMapCenter([staticPoint(121.4, 31.2), staticPoint(121.5, 31.3)]), { lng: 121.45, lat: 31.25 });
  assert.deepEqual(staticMapCenter([staticPoint(121.4, 31.2)]), { lng: 121.4, lat: 31.2 });
});
test('静态地图zoom随外接框跨度单调收敛且夹在1到17', () => {
  assert.equal(staticMapZoom([staticPoint(121.4, 31.2)]), 14);
  const near = staticMapZoom([staticPoint(121.4, 31.2), staticPoint(121.41, 31.205)]);
  const city = staticMapZoom([staticPoint(121.4, 31.2), staticPoint(121.9, 31.5)]);
  const country = staticMapZoom([staticPoint(100, 20), staticPoint(121.4, 31.2)]);
  assert.ok(near > city && city > country, `near=${near} city=${city} country=${country}`);
  assert.equal(staticMapZoom([staticPoint(121.4, 31.2), staticPoint(121.4000001, 31.2)]), 17);
  assert.equal(staticMapZoom([staticPoint(-180, -90), staticPoint(180, 90)]), 1);
  for (const zoom of [near, city, country]) assert.ok(zoom >= 1 && zoom <= 17);
});
test('静态地图markers按成员 mid 与聚会点 large 分组', () => {
  assert.equal(staticMapMarkersParam([staticPoint(121.4, 31.2), { lng: 121.5, lat: 31.3, color: '0xD94A22', label: 'M' }]), 'mid,0xD58462,1:121.4,31.2|large,0xD94A22,M:121.5,31.3');
});
test('summarizeCandidates 正确统计不完整与超时候选', () => {
  const items = [venue('ok', [20, 30]), venue('over', [45, 20]), venue('missing', [20, null])];
  assert.deepEqual(summarizeCandidates(items, 40), { incomplete: 1, overLimit: 1 });
  assert.deepEqual(summarizeCandidates(items, 50), { incomplete: 1, overLimit: 0 });
});
test('新增兴趣聚餐美食与影院娱乐可通过校验与排序', () => {
  const s = { ...defaults(), interests: ['food', 'movie'] };
  validatePreferences(s, now);
  const ranked = rankVenues(s, [venue('a', [20, 20], ['food']), venue('b', [25, 25], ['walk'])]);
  assert.deepEqual(ranked.map(v => v.id), ['a']);
});
test('fastMode 偏好校验、保存与旧状态兼容恢复', () => {
  assert.throws(() => validatePreferences({ ...defaults(), fastMode: 'yes' }, now), RangeError);
  const saved = savedPreferences({ ...defaults(), fastMode: true });
  assert.equal(saved.fastMode, true);
  assert.equal(restoreState(JSON.stringify(saved), now).fastMode, true);
  const legacy = { ...defaults() };
  delete legacy.fastMode;
  assert.equal(restoreState(JSON.stringify(legacy), now).fastMode, false);
});
