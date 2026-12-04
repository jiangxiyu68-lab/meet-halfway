import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomStore } from '../rooms.mjs';

const now = Date.now();
const originA = { lng: 121.411111, lat: 31.211111, system: 'gcj02', citycode: '021', city: '上海市', adcode: '310101', address: '上海市黄浦区私密路100号', label: 'A家门口' };
const originB = { lng: 121.522222, lat: 31.222222, system: 'gcj02', citycode: '021', city: '上海市', adcode: '310115', address: '上海市浦东新区私密街200号', label: 'B公司门口' };

test('匿名房间隔离各成员坐标与上车站，仅本人可见自己的明细', () => {
  const store = createRoomStore();
  const created = store.create({ hostName: '甲', hostBuffer: 5, hostOrigin: originA }, now);
  const joined = store.joinOrUpdate(created.roomId, { name: '乙', buffer: 0, origin: originB }, now);

  const publicView = store.get(created.roomId, {}, now);
  const rawPublic = JSON.stringify(publicView);
  assert.ok(!rawPublic.includes('121.411111') && !rawPublic.includes('121.522222'));
  assert.ok(!rawPublic.includes('A家门口') && !rawPublic.includes('B公司门口'));
  assert.ok(!rawPublic.includes('私密路') && !rawPublic.includes('私密街'));
  assert.equal(publicView.members.length, 2);
  assert.equal(publicView.members[0].ready, true);
  assert.equal(publicView.members[1].ready, true);

  store.setPlanResult(created.roomId, {
    venues: [],
    candidates: [{
      id: 'v1', name: '公开会合点', address: '南京东路1号', location: { lng: 121.47, lat: 31.23, system: 'gcj02' },
      tags: ['walk'], entryKind: '地图提供的入口',
      routes: [
        { mode: 'transit', durationSeconds: 1500, providerSeconds: 1200, bufferSeconds: 300, walkingMeters: 400, transfers: 0, steps: [{ mode: 'transit', text: '甲私有上车站 → 终点', seconds: 900 }] },
        { mode: 'transit', durationSeconds: 1300, providerSeconds: 1300, bufferSeconds: 0, walkingMeters: 300, transfers: 0, steps: [{ mode: 'transit', text: '乙私有上车站 → 终点', seconds: 1000 }] }
      ]
    }],
    members: [{ id: 1, name: '甲', buffer: 5, origin: originA }, { id: 2, name: '乙', buffer: 0, origin: originB }],
    generatedAt: new Date(now).toISOString(),
    departure: created.room.preferences.departure,
    meta: { discovered: 1, evaluated: 1, routePairs: 2, seedCount: 1, radiusMeters: 5000, city: '上海市' }
  });

  const viewB = store.get(created.roomId, { memberToken: joined.memberToken }, now);
  const rawB = JSON.stringify(viewB);
  assert.ok(!rawB.includes('121.411111') && !rawB.includes('A家门口') && !rawB.includes('甲私有上车站'));
  assert.ok(rawB.includes('121.522222') && rawB.includes('乙私有上车站'));
  assert.equal(viewB.result.venues[0].routes[0].steps, undefined);
  assert.equal(viewB.result.venues[0].routes[1].steps.length, 1);
});

test('房间人数上限 6 人、支持过期清理与发起人销毁', () => {
  const store = createRoomStore({ ttlMs: 1000 });
  const created = store.create({ hostName: '甲', hostOrigin: originA }, now);
  for (let i = 2; i <= 6; i++) store.joinOrUpdate(created.roomId, { name: `友${i}`, origin: originB }, now);
  assert.throws(() => store.joinOrUpdate(created.roomId, { name: '第7人', origin: originB }, now), RangeError);
  assert.throws(() => store.close(created.roomId, 'wrong-host-token', now), { status: 403 });
  assert.equal(store.close(created.roomId, created.hostToken, now), true);
  assert.equal(store.get(created.roomId, {}, now), null);

  const expiring = store.create({ hostName: '甲' }, now);
  assert.ok(store.get(expiring.roomId, {}, now + 500));
  assert.equal(store.get(expiring.roomId, {}, now + 1001), null);
});
