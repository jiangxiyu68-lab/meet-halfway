export const INTERESTS = [
  { id: 'walk', name: '散步漫游', types: '风景名胜', icon: 'walk' },
  { id: 'coffee', name: '咖啡小坐', types: '咖啡厅', icon: 'coffee' },
  { id: 'food', name: '聚餐美食', types: '餐饮服务', icon: 'utensils' },
  { id: 'shopping', name: '逛街购物', types: '商场', icon: 'bag' },
  { id: 'art', name: '看展文艺', types: '博物馆|美术馆', icon: 'art' },
  { id: 'movie', name: '影院娱乐', types: '电影院|休闲场所', icon: 'film' },
  { id: 'park', name: '公园自然', types: '公园广场', icon: 'leaf' }
];
export const STRATEGIES = {
  fair: { name: '公平优先', description: '照顾最远的人，兼顾路程差与平均耗时。' },
  fast: { name: '省时优先', description: '优先降低所有人的总耗时。' },
  fun: { name: '兴趣优先', description: '先比较兴趣匹配数，再比较公平成本；不编造评分。' }
};
export function commuteMetrics(times) {
  if (!Array.isArray(times) || !times.length || times.some(t => !Number.isFinite(t) || t < 0)) throw new TypeError('通勤耗时必须为非负有限数值，且不能为空');
  const max = Math.max(...times), min = Math.min(...times);
  const total = times.reduce((a, b) => a + b, 0), mean = total / times.length, spread = max - min;
  return { max, min, total, mean, spread, fairCost: 0.6 * max + 0.3 * spread + 0.1 * mean };
}
export function summarizeCandidates(candidates, limit) {
  const items = Array.isArray(candidates) ? candidates : [];
  const incomplete = items.filter(v => !Array.isArray(v.routes) || v.routes.some(r => !r)).length;
  const complete = items.filter(v => Array.isArray(v.routes) && v.routes.every(Boolean));
  const overLimit = complete.filter(v => v.routes.some(r => r.durationSeconds > limit * 60)).length;
  return { incomplete, overLimit };
}
export function rankVenues(state, venues) {
  if (!Array.isArray(state.members) || state.members.length < 2 || state.members.length > 6) throw new RangeError('同行人数须为 2–6 人');
  if (!Object.hasOwn(STRATEGIES, state.strategy)) throw new RangeError('未知推荐策略');
  const eligible = venues.flatMap(venue => {
    if (!Array.isArray(venue.routes) || venue.routes.length !== state.members.length || venue.routes.some(r => !r || !Number.isFinite(r.durationSeconds) || r.durationSeconds < 0 || !Number.isFinite(r.walkingMeters) || r.walkingMeters < 0 || !Number.isInteger(r.transfers) || r.transfers < 0 || r.walkingMeters > state.maxWalking || r.transfers > state.maxTransfers)) return [];
    const times = venue.routes.map(r => r.durationSeconds / 60);
    const metrics = commuteMetrics(times);
    const matches = venue.tags.filter(tag => state.interests.includes(tag));
    if (metrics.max > state.limit || (state.interests.length && !matches.length)) return [];
    return [{ ...venue, ...metrics, times, matches }];
  });
  const results = eligible.filter(b => !eligible.some(a => a !== b && (state.strategy !== 'fun' || a.matches.length >= b.matches.length) && a.times.every((time, i) => time <= b.times[i]) && a.times.some((time, i) => time < b.times[i])));
  return results.sort((a, b) => {
    if (state.strategy === 'fast') return a.total - b.total || a.max - b.max || a.id.localeCompare(b.id);
    if (state.strategy === 'fun') return b.matches.length - a.matches.length || a.fairCost - b.fairCost || a.id.localeCompare(b.id);
    return a.fairCost - b.fairCost || a.total - b.total || a.id.localeCompare(b.id);
  });
}
export function beijingDateTime(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16);
}
export function parseDeparture(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new RangeError('请选择有效的北京时间');
  const date = new Date(`${value}:00+08:00`);
  if (!Number.isFinite(date.getTime()) || beijingDateTime(date) !== value) throw new RangeError('出发日期或时间无效');
  return date;
}
export function createDefaultState(now = new Date()) {
  return {
    members: [{ id: 1, name: '我', origin: null, buffer: 0 }, { id: 2, name: '朋友', origin: null, buffer: 0 }],
    interests: ['walk', 'coffee'], limit: 60, maxWalking: 2000, maxTransfers: 2, strategy: 'fair', fastMode: false,
    departure: `${beijingDateTime(new Date(now.getTime() + 86400000)).slice(0, 10)}T14:00`
  };
}
export function validatePreferences(state, now = new Date()) {
  if (!Object.hasOwn(STRATEGIES, state.strategy)) throw new RangeError('未知推荐策略');
  if (!Array.isArray(state.interests) || state.interests.length > INTERESTS.length || state.interests.some(id => !INTERESTS.some(i => i.id === id))) throw new RangeError('兴趣选项无效');
  if (!Number.isInteger(state.limit) || state.limit < 20 || state.limit > 180) throw new RangeError('通勤上限须为 20–180 分钟');
  if (!Number.isInteger(state.maxWalking) || state.maxWalking < 500 || state.maxWalking > 5000) throw new RangeError('步行上限须为 500–5000 米');
  if (!Number.isInteger(state.maxTransfers) || state.maxTransfers < 0 || state.maxTransfers > 4) throw new RangeError('换乘上限须为 0–4 次');
  if (state.fastMode !== undefined && typeof state.fastMode !== 'boolean') throw new RangeError('快速模式参数无效');
  const departure = parseDeparture(state.departure);
  if (departure <= now || departure.getTime() - now.getTime() > 7 * 86400000) throw new RangeError('请选择未来 7 天内的出发时间（北京时间）');
}
export function savedPreferences(state) {
  const { interests, limit, maxWalking, maxTransfers, strategy, departure } = state;
  return { interests, limit, maxWalking, maxTransfers, strategy, departure, fastMode: Boolean(state.fastMode) };
}
export function restoreState(raw, now = new Date()) {
  const state = createDefaultState(now);
  try {
    const stored = JSON.parse(raw);
    validatePreferences(stored, now);
    return { ...state, ...savedPreferences(stored) };
  } catch { return state; }
}
export function validateCoordinate(value) {
  if (!value || !Number.isFinite(value.lng) || !Number.isFinite(value.lat) || value.lng < -180 || value.lng > 180 || value.lat < -90 || value.lat > 90) throw new RangeError('请输入有效经纬度，经度在前、纬度在后');
  if (!['wgs84', 'gcj02'].includes(value.system)) throw new RangeError('请选择正确的坐标系，不能混用 GPS 与高德坐标');
  return { lng: Number(value.lng.toFixed(6)), lat: Number(value.lat.toFixed(6)), system: value.system };
}
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
const amapPoint = (point, name) => `${point.lng},${point.lat},${encodeURIComponent(name)}`;
export const STATIC_MAP_SIZE = { width: 720, height: 640 };
export const STATIC_MAP_LIMITS = { maxPoints: 10, minZoom: 1, maxZoom: 17, singleZoom: 14, venueColor: '0xD94A22', venueLabel: 'M' };
export function validateStaticMapPoint(value) {
  if (!value || !Number.isFinite(value.lng) || value.lng < -180 || value.lng > 180 || !Number.isFinite(value.lat) || value.lat < -90 || value.lat > 90) throw new RangeError('静态地图坐标无效，经度在前、纬度在后');
  if (typeof value.color !== 'string' || !/^0x[0-9A-F]{6}$/.test(value.color)) throw new RangeError('静态地图标记颜色须为 0xRRGGBB 大写十六进制');
  if (typeof value.label !== 'string' || !/^[0-9A-Z]$/.test(value.label)) throw new RangeError('静态地图标记编号须为 0–9 或 A–Z 单个字符');
  return { lng: value.lng, lat: value.lat, color: value.color, label: value.label };
}
export function validateStaticMapRequest(points) {
  if (!Array.isArray(points) || !points.length || points.length > STATIC_MAP_LIMITS.maxPoints) throw new RangeError('静态地图点数须为 1–10 个');
  return points.map(validateStaticMapPoint);
}
export function staticMapCenter(points) {
  const lngs = points.map(p => p.lng), lats = points.map(p => p.lat);
  return { lng: (Math.max(...lngs) + Math.min(...lngs)) / 2, lat: (Math.max(...lats) + Math.min(...lats)) / 2 };
}
export function staticMapZoom(points, size = STATIC_MAP_SIZE) {
  if (points.length <= 1) return STATIC_MAP_LIMITS.singleZoom;
  const center = staticMapCenter(points), pad = 1.25;
  const spanLng = (Math.max(...points.map(p => p.lng)) - Math.min(...points.map(p => p.lng))) * (Math.cos(center.lat * Math.PI / 180) || 1);
  const spanLat = Math.max(...points.map(p => p.lat)) - Math.min(...points.map(p => p.lat));
  const zoomLng = Math.log2(size.width * 360 / Math.max(spanLng * pad, 1e-9) / 256);
  const zoomLat = Math.log2(size.height * 360 / Math.max(spanLat * pad, 1e-9) / 256);
  return Math.min(STATIC_MAP_LIMITS.maxZoom, Math.max(STATIC_MAP_LIMITS.minZoom, Math.floor(Math.min(zoomLng, zoomLat))));
}
export function staticMapMarkersParam(points) {
  return points.map(p => `${p.label === STATIC_MAP_LIMITS.venueLabel ? 'large' : 'mid'},${p.color},${p.label}:${p.lng},${p.lat}`).join('|');
}
export function amapNavigationUrl(origin, venue, mode) {
  const walking = mode === 'walk';
  const params = [
    `from=${amapPoint(origin, origin.label || '起点')}`,
    `to=${amapPoint(venue.location, venue.name)}`,
    `mode=${walking ? 'walk' : 'bus'}`,
    ...(walking ? [] : ['policy=0']),
    'src=meet-halfway', 'coordinate=gaode', 'callnative=1'
  ];
  return `https://uri.amap.com/navigation?${params.join('&')}`;
}
export function amapMarkerUrl(venue) {
  return `https://uri.amap.com/marker?position=${venue.location.lng},${venue.location.lat}&name=${encodeURIComponent(venue.name)}&src=meet-halfway&coordinate=gaode&callnative=1`;
}
export function planText(venue, state) {
  return [
    `碰个头 · ${venue.name}`, `目的地：${venue.address}`, `${state.departure.replace('T', ' ')} 出发（北京时间）`,
    ...state.members.map((m, i) => `${m.name}：预计 ${Math.ceil(venue.times[i])} 分钟（含个人缓冲 ${m.buffer} 分钟）`),
    `最长路程 ${Math.ceil(venue.max)} 分钟 · 路程差 ${Math.ceil(venue.spread)} 分钟`,
    '高德地图路线估算，不保证实际到达时间；营业、预约与开放情况需出发前核实。',
    '仅比较本次检索的候选地点，不保证全市最优。', '不含成员的出发地址、站点、定位坐标或路线细节。'
  ].join('\n');
}
