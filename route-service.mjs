import { createHash } from 'node:crypto';
import { INTERESTS, validateCoordinate, validatePreferences, parseDeparture, beijingDateTime, rankVenues, summarizeCandidates } from './core.mjs';

export class ServiceError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}
const text = value => typeof value === 'string' ? value : '';
const list = value => Array.isArray(value) ? value : [];
const populated = value => value && typeof value === 'object' && Object.keys(value).length > 0;
export function apiNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
export function parseLocation(value) {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(value)) return null;
  const [lng, lat] = value.split(',').map(Number);
  try { return validateCoordinate({ lng, lat, system: 'gcj02' }); } catch { return null; }
}
const coordinates = point => `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
export function distanceMeters(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
export function searchSeeds(origins) {
  const center = { lng: origins.reduce((s, p) => s + p.lng, 0) / origins.length, lat: origins.reduce((s, p) => s + p.lat, 0) / origins.length };
  let pair = [origins[0], origins[0]], farthest = 0;
  for (const a of origins) for (const b of origins) {
    const distance = distanceMeters(a, b);
    if (distance > farthest) { farthest = distance; pair = [a, b]; }
  }
  return [center, ...pair.map(p => ({ lng: (center.lng + p.lng) / 2, lat: (center.lat + p.lat) / 2 }))].filter((p, i, all) => all.findIndex(other => distanceMeters(p, other) < 300) === i);
}
export function normalizePoi(poi, tags = []) {
  const entrance = parseLocation(poi.entr_location), location = entrance || parseLocation(poi.location);
  if (!location || !text(poi.id) || !text(poi.name)) return null;
  return { id: poi.id, name: poi.name, address: `${text(poi.cityname)}${text(poi.adname)}${text(poi.address)}`, location, citycode: text(poi.citycode), entryKind: entrance ? '地图提供的入口' : '地图地点坐标（入口未核实）', tags, category: text(poi.type) };
}
export function normalizeTransit(transit) {
  const durationSeconds = apiNumber(transit?.cost?.duration);
  if (durationSeconds === null || !Array.isArray(transit.segments) || !transit.segments.length) return null;
  let walkingMeters = 0, boardings = 0, hasWalkingData = false;
  const steps = [];
  for (const segment of transit.segments) {
    if (!segment || populated(segment.taxi) || populated(segment.railway)) return null;
    if (populated(segment.walking)) {
      const meters = apiNumber(segment.walking.distance);
      if (meters === null) return null;
      walkingMeters += meters; hasWalkingData = true;
      if (meters > 0) steps.push({ mode: 'walk', text: `步行 ${Math.ceil(meters)} 米`, seconds: apiNumber(segment.walking.duration) });
    }
    const lines = list(segment.bus?.buslines);
    if (lines.length) {
      const line = lines[0];
      if (!text(line.name)) return null;
      boardings++;
      steps.push({ mode: 'transit', text: `${text(line.departure_stop?.name) || '上车站'} → ${text(line.arrival_stop?.name) || '下车站'} · ${line.name}`, seconds: apiNumber(line.duration) });
    }
  }
  if (!boardings) return null;
  const reportedWalking = apiNumber(transit.walking_distance);
  if (reportedWalking === null && !hasWalkingData) return null;
  if (reportedWalking !== null) walkingMeters = Math.max(walkingMeters, reportedWalking);
  return { mode: 'transit', durationSeconds, walkingMeters, transfers: Math.max(0, boardings - 1), steps };
}
export function normalizeWalking(path) {
  const durationSeconds = apiNumber(path?.cost?.duration), walkingMeters = apiNumber(path?.distance);
  if (durationSeconds === null || walkingMeters === null) return null;
  return { mode: 'walk', durationSeconds, walkingMeters, transfers: 0, steps: [{ mode: 'walk', text: `全程步行 ${Math.ceil(walkingMeters)} 米`, seconds: durationSeconds }] };
}
export function chooseRoute(routes, state, buffer) {
  const route = routes.filter(r => r && r.walkingMeters <= state.maxWalking && r.transfers <= state.maxTransfers).sort((a, b) => a.durationSeconds - b.durationSeconds || a.transfers - b.transfers || a.walkingMeters - b.walkingMeters)[0];
  return route ? { ...route, providerSeconds: route.durationSeconds, bufferSeconds: buffer * 60, durationSeconds: route.durationSeconds + buffer * 60 } : null;
}
export function createAmapClient({ key, fetchImpl = fetch, minInterval = 350 } = {}) {
  let queue = Promise.resolve(), nextStart = 0, pending = 0;
  async function request(endpoint, params, signal) {
    if (!key) throw new ServiceError('NOT_CONFIGURED', '地图服务未配置：须在服务端设置高德 Web 服务密钥后重启。', 503);
    pending++;
    try {
      const turn = queue.then(async () => {
        signal?.throwIfAborted();
        const delay = Math.max(0, nextStart - Date.now());
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        signal?.throwIfAborted();
        nextStart = Date.now() + minInterval;
      });
      queue = turn.catch(() => {});
      await turn;
      const url = new URL(endpoint, 'https://restapi.amap.com');
      url.search = new URLSearchParams({ key, output: 'JSON', ...params });
      let data;
      try {
        const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000), redirect: 'error' });
        if (!response.ok) throw new Error('upstream');
        data = await response.json();
      } catch {
        signal?.throwIfAborted();
        throw new ServiceError('PROVIDER_UNAVAILABLE', '地图服务连接失败或超时，本次未生成推荐，请稍后重试。');
      }
      if (data?.status !== '1') {
        const code = /^\d{5}$/.test(text(data?.infocode)) ? data.infocode : 'UNKNOWN';
        if (['10003', '10044', '10045'].includes(code)) throw new ServiceError('QUOTA_EXCEEDED', '今日地图额度已用完，请明天再来。', 503);
        if (['10004', '10014', '10029'].includes(code)) throw new ServiceError('PROVIDER_RATE_LIMITED', '地图服务当前限流，请稍后重试。', 429);
        throw new ServiceError('PROVIDER_REJECTED', `地图服务拒绝请求（${code}），请检查服务端密钥、接口权限与配额。`);
      }
      return data;
    } finally { pending--; }
  }
  return { request, configured: Boolean(key), stats: () => ({ pending }) };
}
async function mapLimited(items, operation, concurrency = 2, failures = null) {
  const results = new Array(items.length);
  let index = 0, fatal = null;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length && !fatal) {
      const i = index++;
      try { results[i] = await operation(items[i], i); }
      catch (error) {
        if (!failures) { fatal = error; throw error; }
        failures.push({ index: i, error });
      }
    }
  }));
  return results;
}
export function createRouteService(client, { routeCacheTtlMs = 10 * 60 * 1000, maxRouteCache = 500 } = {}) {
  const routeCache = new Map();
  function readRouteCache(key) {
    const entry = routeCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) { routeCache.delete(key); return null; }
    return entry.routes;
  }
  function writeRouteCache(key, routes) {
    if (routeCache.size >= maxRouteCache) routeCache.delete(routeCache.keys().next().value);
    routeCache.set(key, { routes, expiresAt: Date.now() + routeCacheTtlMs });
  }
  async function resolveOrigin(input, signal) {
    let point = validateCoordinate(input);
    if (point.system === 'wgs84') {
      const conversion = await client.request('/v3/assistant/coordinate/convert', { locations: coordinates(point), coordsys: 'gps' }, signal);
      point = parseLocation(conversion.locations);
      if (!point) throw new ServiceError('INVALID_COORDINATE_RESPONSE', '地图服务未返回有效的转换坐标。');
    }
    const data = await client.request('/v3/geocode/regeo', { location: coordinates(point), extensions: 'base' }, signal);
    const component = data.regeocode?.addressComponent;
    if (!/^\d{3,4}$/.test(text(component?.citycode)) || !/^\d{6}$/.test(text(component?.adcode))) throw new ServiceError('UNSUPPORTED_LOCATION', '该位置没有可用的城市编码，目前只支持同一城市内的公共交通规划。', 422);
    return { ...point, system: 'gcj02', citycode: component.citycode, city: text(component.city) || text(component.province), adcode: component.adcode, address: text(data.regeocode.formatted_address), label: text(input.label).slice(0, 120) || text(data.regeocode.formatted_address), accuracy: Number.isFinite(input.accuracy) && input.accuracy >= 0 ? input.accuracy : null, entryKind: text(input.entryKind).slice(0, 60) || '用户确认的起点' };
  }
  async function search(input, signal) {
    if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 120 || typeof input.city !== 'string' || !input.city.trim() || input.city.length > 30) throw new RangeError('请输入城市和有效的地址或地点名称');
    const params = { city: input.city.trim() };
    const [places, addresses] = await Promise.all([
      client.request('/v3/place/text', { ...params, keywords: input.query.trim(), citylimit: 'true', extensions: 'all', offset: '10', page: '1' }, signal),
      client.request('/v3/geocode/geo', { ...params, address: input.query.trim() }, signal)
    ]);
    const results = list(places.pois).map(poi => normalizePoi(poi)).filter(Boolean).map(poi => ({ ...poi.location, label: poi.name, address: poi.address, entryKind: poi.entryKind }));
    for (const address of list(addresses.geocodes)) {
      const location = parseLocation(address.location);
      if (location && text(address.formatted_address)) results.push({ ...location, label: address.formatted_address, address: address.formatted_address, entryKind: `地址匹配级别：${text(address.level) || '未知'}，请核对具体入口` });
    }
    return { results: results.filter((p, i, all) => all.findIndex(other => coordinates(p) === coordinates(other)) === i).slice(0, 12) };
  }
  async function plan(input, signal, onProgress) {
    validatePreferences(input);
    if (!Array.isArray(input.members) || input.members.length < 2 || input.members.length > 6) throw new RangeError('须填写 2–6 位成员的出发位置');
    if (input.members.some(m => !m || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 12 || !Number.isSafeInteger(m.id) || m.id <= 0 || !Number.isInteger(m.buffer) || m.buffer < 0 || m.buffer > 30) || new Set(input.members.map(m => m.id)).size !== input.members.length) throw new RangeError('成员信息无效；个人缓冲须为 0–30 分钟');
    input.members.forEach(m => validateCoordinate(m.origin));
    let resolveDone = 0;
    onProgress?.({ phase: 'resolve', done: 0, total: input.members.length });
    const members = await mapLimited(input.members, async m => {
      const origin = await resolveOrigin(m.origin, signal);
      onProgress?.({ phase: 'resolve', done: ++resolveDone, total: input.members.length });
      return { id: m.id, name: m.name.trim(), buffer: m.buffer, origin };
    });
    if (new Set(members.map(m => m.origin.citycode)).size !== 1) throw new ServiceError('CROSS_CITY', '成员不在同一城市；当前版本不将跨城火车混入市内会合推荐。', 422);
    const citycode = members[0].origin.citycode;
    const seeds = searchSeeds(members.map(m => m.origin));
    const interests = INTERESTS.filter(i => !input.interests.length || input.interests.includes(i.id));
    const searches = seeds.flatMap(seed => interests.map(interest => ({ seed, interest })));
    const pool = new Map();
    const discoveryFailures = [];
    async function searchAround(radius) {
      let discoverDone = 0;
      onProgress?.({ phase: 'discover', done: 0, total: searches.length, radiusMeters: radius });
      const groups = await mapLimited(searches, async ({ seed, interest }) => {
        try {
          const data = await client.request('/v3/place/around', { location: coordinates(seed), city: citycode, radius: String(radius), types: interest.types, sortrule: 'weight', offset: '8', page: '1', extensions: 'all' }, signal);
          return list(data.pois).map(p => normalizePoi(p, [interest.id])).filter(p => p && p.citycode === citycode);
        } finally {
          onProgress?.({ phase: 'discover', done: ++discoverDone, total: searches.length, radiusMeters: radius });
        }
      }, 2, discoveryFailures);
      for (let i = 0; i < 8; i++) for (const group of groups) {
        if (!group) continue;
        const poi = group[i];
        if (!poi) continue;
        if (pool.has(poi.id)) pool.get(poi.id).tags = [...new Set([...pool.get(poi.id).tags, ...poi.tags])];
        else pool.set(poi.id, poi);
      }
    }
    let radiusMeters = 5000;
    await searchAround(5000);
    if (pool.size < 3) {
      radiusMeters = 10000;
      await searchAround(10000);
    }
    if (!pool.size && discoveryFailures.length) {
      const first = discoveryFailures[0]?.error;
      if (first?.code === 'QUOTA_EXCEEDED' || first?.code === 'PROVIDER_RATE_LIMITED') throw first;
      throw new ServiceError('PROVIDER_UNAVAILABLE', '地点检索未返回可用结果，请稍后重试。');
    }
    const maxCandidates = input.fastMode ? 5 : 12;
    const candidates = [...pool.values()].slice(0, maxCandidates);
    const jobs = candidates.flatMap((venue, venueIndex) => members.map((member, memberIndex) => ({ venue, venueIndex, member, memberIndex })));
    const routeMatrix = candidates.map(() => new Array(members.length).fill(null));
    const routeFailures = [];
    let routeDone = 0, cacheHits = 0;
    onProgress?.({ phase: 'route', done: 0, total: jobs.length, candidates: candidates.length });
    await mapLimited(jobs, async ({ venue, venueIndex, member, memberIndex }) => {
      try {
        const start = beijingDateTime(new Date(parseDeparture(input.departure).getTime() + member.buffer * 60000));
        const params = { origin: coordinates(member.origin), destination: coordinates(venue.location), city1: citycode, city2: citycode, strategy: '8', AlternativeRoute: '5', nightflag: '1', date: start.slice(0, 10), time: start.slice(11).replace(':', '-'), show_fields: 'cost' };
        const cacheKey = createHash('sha256').update(`${params.origin}|${params.destination}|${citycode}|${params.date}|${params.time}|${input.maxWalking}`).digest('hex');
        let routes = readRouteCache(cacheKey);
        if (routes) {
          cacheHits++;
        } else {
          const transit = await client.request('/v5/direction/transit/integrated', params, signal);
          if (!transit.route || !Array.isArray(transit.route.transits)) throw new ServiceError('INVALID_ROUTE_RESPONSE', '地图公交响应缺少路线字段，未将其当作零耗时。');
          routes = transit.route.transits.map(normalizeTransit).filter(Boolean);
          if (distanceMeters(member.origin, venue.location) <= input.maxWalking) {
            const walking = await client.request('/v5/direction/walking', { origin: params.origin, destination: params.destination, show_fields: 'cost', alternative_route: '1' }, signal);
            if (!walking.route || !Array.isArray(walking.route.paths)) throw new ServiceError('INVALID_ROUTE_RESPONSE', '地图步行响应缺少路线字段，未生成估算值。');
            routes.push(...walking.route.paths.map(normalizeWalking).filter(Boolean));
          }
          writeRouteCache(cacheKey, routes);
        }
        routeMatrix[venueIndex][memberIndex] = chooseRoute(routes, input, member.buffer);
      } finally {
        onProgress?.({ phase: 'route', done: ++routeDone, total: jobs.length, candidates: candidates.length });
      }
    }, 2, routeFailures);
    if (jobs.length && routeFailures.length === jobs.length) throw routeFailures[0].error;
    const complete = candidates.map((venue, i) => ({ ...venue, routes: routeMatrix[i] }));
    const ranked = rankVenues({ ...input, members }, complete);
    const summary = summarizeCandidates(complete, input.limit);
    return {
      venues: ranked, candidates: complete, members, generatedAt: new Date().toISOString(), departure: input.departure,
      meta: { discovered: pool.size, evaluated: candidates.length, maxCandidates, fastMode: Boolean(input.fastMode), cacheHits, routePairs: jobs.length, incomplete: summary.incomplete, overLimit: summary.overLimit, omitted: complete.length - summary.incomplete - summary.overLimit - ranked.length, seedCount: seeds.length, radiusMeters, city: members[0].origin.city, degraded: discoveryFailures.length + routeFailures.length > 0, failedDiscovery: discoveryFailures.length, failedRoutes: routeFailures.length }
    };
  }
  return { search, resolveOrigin, plan, configured: client.configured, stats: () => client.stats?.() || { pending: 0 } };
}
