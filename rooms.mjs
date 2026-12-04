import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { createDefaultState, savedPreferences, validatePreferences, rankVenues, summarizeCandidates } from './core.mjs';
import { ServiceError } from './route-service.mjs';

export const ROOM_ID_PATTERN = /^[a-z0-9]{12,32}$/i;
const MAX_MEMBERS = 6;
const sha256 = value => createHash('sha256').update(String(value)).digest();
const secretEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(sha256(a), sha256(b));
const newToken = (bytes = 24) => randomBytes(bytes).toString('hex');
const newRoomId = () => randomBytes(9).toString('hex');

function normalizeName(value, fallback = '成员') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 12) throw new RangeError('成员姓名须为 1–12 个字符');
  return value.trim();
}
function normalizeBuffer(value, fallback = 0) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > 30) throw new RangeError('个人缓冲须为 0–30 分钟的整数');
  return value;
}
function normalizePreferences(input, base = savedPreferences(createDefaultState())) {
  const merged = { ...base, ...(input && typeof input === 'object' ? savedPreferences({ ...base, ...input }) : {}) };
  validatePreferences(merged);
  return merged;
}
function sanitizeVenue(venue, resultMembers, myMemberId) {
  return {
    ...venue,
    routes: venue.routes.map((r, i) => {
      if (!r) return null;
      if (resultMembers[i]?.id === myMemberId) return r;
      const { mode, durationSeconds, providerSeconds, bufferSeconds, walkingMeters, transfers } = r;
      return { mode, durationSeconds, providerSeconds, bufferSeconds, walkingMeters, transfers };
    })
  };
}
function serializeRoom(room, { memberToken, hostToken } = {}) {
  const isHost = Boolean(hostToken && secretEqual(hostToken, room.hostToken));
  const me = memberToken ? room.members.find(m => secretEqual(memberToken, m.memberToken)) || null : null;
  let result = null;
  if (room.result) {
    const ranked = rankVenues({ ...room.preferences, members: room.result.members }, room.result.candidates);
    const summary = summarizeCandidates(room.result.candidates, room.preferences.limit);
    const completeCount = room.result.candidates.length - summary.incomplete;
    result = {
      venues: ranked.map(v => sanitizeVenue(v, room.result.members, me?.id ?? null)),
      candidates: room.result.candidates.map(v => sanitizeVenue(v, room.result.members, me?.id ?? null)),
      members: room.result.members.map(m => ({ id: m.id, name: m.name, buffer: m.buffer, city: m.origin?.city || '' })),
      generatedAt: room.result.generatedAt,
      departure: room.result.departure,
      meta: { ...room.result.meta, incomplete: summary.incomplete, overLimit: summary.overLimit, omitted: Math.max(0, completeCount - summary.overLimit - ranked.length) }
    };
  }
  return {
    id: room.id,
    createdAt: new Date(room.createdAt).toISOString(),
    expiresAt: new Date(room.expiresAt).toISOString(),
    isHost,
    myMemberId: me?.id ?? null,
    myOrigin: me?.origin ? { ...me.origin } : null,
    preferences: room.preferences,
    members: room.members.map(m => ({ id: m.id, name: m.name, buffer: m.buffer, ready: Boolean(m.origin), city: m.origin?.city || '', isHost: Boolean(m.isHost), isMe: Boolean(me && me.id === m.id) })),
    activePlanId: room.planId || '',
    result
  };
}
export function createRoomStore({ ttlMs = 2 * 3600 * 1000, maxRooms = 200 } = {}) {
  const rooms = new Map();
  function prune(now = Date.now()) {
    for (const [id, room] of rooms) if (now >= room.expiresAt) rooms.delete(id);
    while (rooms.size > maxRooms) rooms.delete(rooms.keys().next().value);
  }
  function requireRoom(roomId, now = Date.now()) {
    prune(now);
    const room = ROOM_ID_PATTERN.test(String(roomId || '')) ? rooms.get(roomId) : null;
    if (!room) throw new ServiceError('ROOM_NOT_FOUND', '协作房间不存在或已过期销毁。', 404);
    return room;
  }
  function requireHost(room, hostToken) {
    if (!hostToken || !secretEqual(hostToken, room.hostToken)) throw new ServiceError('FORBIDDEN', '只有房间发起人可以执行此操作。', 403);
  }
  return {
    size(now = Date.now()) { prune(now); return rooms.size; },
    create({ preferences, hostName, hostBuffer, hostOrigin } = {}, now = Date.now()) {
      prune(now);
      const prefs = normalizePreferences(preferences);
      const name = normalizeName(hostName, '发起人');
      const buffer = normalizeBuffer(hostBuffer, 0);
      const roomId = newRoomId(), hostToken = newToken(), memberToken = newToken();
      const room = {
        id: roomId, hostToken, createdAt: now, expiresAt: now + ttlMs, preferences: prefs,
        members: [{ id: 1, name, buffer, origin: hostOrigin || null, memberToken, isHost: true }],
        result: null, planId: ''
      };
      rooms.set(roomId, room);
      prune(now);
      return { roomId, hostToken, memberToken, memberId: 1, room: serializeRoom(room, { memberToken, hostToken }) };
    },
    get(roomId, auth = {}, now = Date.now()) {
      prune(now);
      const room = ROOM_ID_PATTERN.test(String(roomId || '')) ? rooms.get(roomId) : null;
      return room ? serializeRoom(room, auth) : null;
    },
    joinOrUpdate(roomId, { name, buffer, origin, memberToken, hostToken } = {}, now = Date.now()) {
      const room = requireRoom(roomId, now);
      if (!origin || typeof origin !== 'object') throw new RangeError('缺少有效的出发位置');
      let member = memberToken ? room.members.find(m => secretEqual(memberToken, m.memberToken)) : null;
      if (member) {
        member.name = normalizeName(name, member.name);
        member.buffer = normalizeBuffer(buffer, member.buffer);
        member.origin = origin;
      } else {
        if (room.members.length >= MAX_MEMBERS) throw new RangeError(`协作房间最多支持 ${MAX_MEMBERS} 位成员`);
        const nextId = room.members.reduce((max, m) => Math.max(max, m.id), 0) + 1;
        const issuedToken = newToken();
        member = { id: nextId, name: normalizeName(name, `朋友${room.members.length}`), buffer: normalizeBuffer(buffer, 0), origin, memberToken: issuedToken, isHost: false };
        room.members.push(member);
      }
      room.result = null;
      return { memberToken: member.memberToken, memberId: member.id, room: serializeRoom(room, { memberToken: member.memberToken, hostToken }) };
    },
    updatePreferences(roomId, hostToken, preferences, { memberToken } = {}, now = Date.now()) {
      const room = requireRoom(roomId, now);
      requireHost(room, hostToken);
      const prev = room.preferences;
      const next = normalizePreferences(preferences, prev);
      const rerankOnly = prev.departure === next.departure && prev.maxWalking === next.maxWalking && prev.maxTransfers === next.maxTransfers && Boolean(prev.fastMode) === Boolean(next.fastMode) && JSON.stringify(prev.interests) === JSON.stringify(next.interests);
      room.preferences = next;
      if (!rerankOnly) room.result = null;
      return serializeRoom(room, { memberToken, hostToken });
    },
    getPlanPayload(roomId, hostToken, now = Date.now()) {
      const room = requireRoom(roomId, now);
      requireHost(room, hostToken);
      const readyMembers = room.members.filter(m => m.origin).map(m => ({ id: m.id, name: m.name, buffer: m.buffer, origin: m.origin }));
      if (readyMembers.length < 2) throw new RangeError('至少需要 2 位成员填好出发位置才能开始计算。');
      return { ...room.preferences, members: readyMembers };
    },
    setPlanId(roomId, planId) {
      const room = rooms.get(roomId);
      if (room) room.planId = planId || '';
    },
    setPlanResult(roomId, result, auth = {}) {
      const room = rooms.get(roomId);
      if (!room) return null;
      room.planId = '';
      room.result = result;
      return serializeRoom(room, auth);
    },
    close(roomId, hostToken, now = Date.now()) {
      const room = requireRoom(roomId, now);
      requireHost(room, hostToken);
      rooms.delete(roomId);
      return true;
    }
  };
}
