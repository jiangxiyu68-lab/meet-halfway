import { createAmapClient, createRouteService } from '../route-service.mjs';

export function transitFixture(seconds = 1800, walking = 500, transfers = 0) {
  return { cost: { duration: String(seconds) }, walking_distance: String(walking), segments: Array.from({ length: transfers + 1 }, (_, i) => ({
    walking: { distance: String(i ? 0 : walking), duration: String(i ? 0 : 360) },
    bus: { buslines: [{ name: `测试线路${i + 1}号`, duration: '900', departure_stop: { name: '测试上车站' }, arrival_stop: { name: '测试下车站' }, type: '地铁线路' }] }, railway: [], taxi: []
  })) };
}
export function fixtureFetch({ calls = [], count = 4, missing = false } = {}) {
  return async (url, options) => {
    options?.signal?.throwIfAborted();
    const pathname = url.pathname, p = Object.fromEntries(url.searchParams); delete p.key;
    calls.push({ path: pathname, ...p });
    let body = {};
    if (pathname.endsWith('/coordinate/convert')) {
      const [lng, lat] = p.locations.split(',').map(Number);
      body = { locations: `${(lng + 0.005).toFixed(6)},${(lat + 0.002).toFixed(6)}` };
    } else if (pathname.endsWith('/geocode/regeo')) {
      const lat = Number(p.location.split(',')[1]);
      body = { regeocode: { formatted_address: '测试城市测试街道入口（非真实查询）', addressComponent: { city: [], province: lat > 35 ? '北京市' : '上海市', citycode: lat > 35 ? '010' : '021', adcode: lat > 35 ? '110101' : '310101' } } };
    } else if (pathname.endsWith('/geocode/geo')) {
      body = { geocodes: p.address.includes('不存在') ? [] : [{ formatted_address: `测试地址 ${p.address}`, location: '121.405000,31.202000', level: '门牌号' }] };
    } else if (pathname.endsWith('/place/text')) {
      body = { pois: p.keywords.includes('不存在') ? [] : [{ id: 'origin-test', name: '测试小区东门', cityname: '上海市', adname: '测试区', address: '测试路 1 号', location: '121.400000,31.200000', entr_location: '121.405000,31.202000', citycode: '021', type: '住宅' }] };
    } else if (pathname.endsWith('/place/around')) {
      body = { pois: Array.from({ length: count }, (_, i) => ({ id: `test-${i}`, name: ['测试梧桐街区', '测试城市商场', '测试河边公园', '测试社区咖啡'][i] || `测试场所${i}`, cityname: '上海市', adname: '测试区', address: `样例路 ${i + 1} 号`, location: `${(121.45 + i * .002).toFixed(6)},31.220000`, entr_location: `${(121.45 + i * .002).toFixed(6)},31.220500`, citycode: '021', type: p.types, biz_ext: { rating: [] } })) };
    } else if (pathname.endsWith('/transit/integrated')) {
      const index = Math.round((Number(p.destination.split(',')[0]) - 121.45) / .002), left = Number(p.origin.split(',')[0]) < 121.45;
      const pair = [[1800, 1920], [1200, 2100], [2400, 1500], [3000, 3000]][index % 4];
      body = { route: { transits: missing && index === 0 && !left ? [] : [transitFixture(pair[left ? 0 : 1])] } };
    } else if (pathname.endsWith('/direction/walking')) {
      body = { route: { paths: [{ cost: { duration: '720' }, distance: '900', steps: [] }] } };
    } else throw new Error(`Unexpected fixture endpoint ${pathname}`);
    return new Response(JSON.stringify({ status: '1', infocode: '10000', ...body }), { headers: { 'Content-Type': 'application/json' } });
  };
}
export function fixtureService(options) { return createRouteService(createAmapClient({ key: 'test-only-not-a-real-key', fetchImpl: fixtureFetch(options), minInterval: 0 })); }
