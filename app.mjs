import { INTERESTS, STRATEGIES, createDefaultState, restoreState, savedPreferences, validatePreferences, validateCoordinate, rankVenues, summarizeCandidates, escapeHtml as h, beijingDateTime, parseDeparture, planText, amapNavigationUrl, amapMarkerUrl } from './core.mjs';

const icons = {
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>', pin: '<path d="M20 10c0 6-8 11-8 11S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  users: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 14 0v2m0-18a4 4 0 0 1 0 8m3 4a5 5 0 0 1 3 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', train: '<rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 11h14M9 18l-2 3m8-3 2 3M9 14h.01M15 14h.01"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/>',
  walk: '<circle cx="14" cy="4" r="2"/><path d="m7 21 3-7m6 7-2-6-3-3 1-5m-7 6 3-5 4-1 4 5h4"/>',
  coffee: '<path d="M18 8h1a3 3 0 1 1 0 6h-1M3 8h15v7a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8Zm3-6v3m4-3v3m4-3v3M2 22h18"/>',
  utensils: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20m14-7V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  bag: '<path d="m5 7-2 14h18L19 7H5Zm4 0V5a3 3 0 0 1 6 0v2"/>', art: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-6-6L3 21"/>',
  film: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 12h20M2 7h5m-5 10h5m10-10h5m-5 10h5"/>',
  leaf: '<path d="M20 3C9 2 3 7 4 14c1 7 13 8 15-3l1-8ZM4 21 15 10"/>',
  scale: '<path d="M12 3v18M7 21h10M4 7h16M6 7l-4 8h8L6 7Zm12 0-4 8h8l-4-8Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>', check: '<path d="m5 12 4 4L19 6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>', search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  navigation: '<path d="m3 11 18-8-8 18-2-8-8-2Z"/>'
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.pin}</svg>`;
const colors = ['#d58462', '#719b84', '#9393b6', '#c4a251', '#76a3bd', '#b587a3'];
const app = document.querySelector('#app'), modal = document.querySelector('#modal');
let state;
try { state = restoreState(localStorage.getItem('meet-halfway-v2')); localStorage.removeItem('meet-halfway-v1'); } catch { state = createDefaultState(); }
let config = { configured: false, loading: true }, data = null, results = [], selectedId = null;
let busy = false, message = '', planController, revision = 0, plannerExpanded = false, consent = false;
let dialogController, dialogEpoch = 0, draftVersion = 0, editingId, searchResults = [], draftInfo = {}, detailVenue, focusReturn, toastTimer;
let mapMode = 'schematic', mapLoading = false, mapError = '', mapStaticHidden = false, staticMapUrl = '', staticMapSignature = '', staticMapEpoch = 0;
let progressText = '', progressTimer = null, planId = '', accessCode = '';
let roomId = new URLSearchParams(location.search).get('room') || '', room = null, roomLoading = false, roomPollTimer = null;
try { accessCode = sessionStorage.getItem('meet-halfway-access-code') || ''; } catch {}
const roomStoreKey = (id, role) => `meet-halfway-room-${id}-${role}`;
const getRoomToken = (id, role) => { try { return id ? sessionStorage.getItem(roomStoreKey(id, role)) || '' : ''; } catch { return ''; } };
const setRoomToken = (id, role, value) => { try { if (value) sessionStorage.setItem(roomStoreKey(id, role), value); else sessionStorage.removeItem(roomStoreKey(id, role)); } catch {} };
const authHeaders = extra => ({
  'X-App-Token': config.token || '',
  ...(accessCode ? { 'X-Access-Code': accessCode } : {}),
  ...(roomId && getRoomToken(roomId, 'host') ? { 'X-Host-Token': getRoomToken(roomId, 'host') } : {}),
  ...(roomId && getRoomToken(roomId, 'member') ? { 'X-Member-Token': getRoomToken(roomId, 'member') } : {}),
  ...extra
});
const staticMapCache = new Map();
const newPlanId = () => globalThis.crypto?.randomUUID?.() || `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const minutes = seconds => Math.ceil(seconds / 60);
const avatar = (m, i) => `<span class="avatar" style="--person:${colors[i % colors.length]}">${h(m.name.slice(0, 1))}</span>`;
function persist() { try { localStorage.setItem('meet-halfway-v2', JSON.stringify(savedPreferences(state))); } catch {} }
function stopProgress() { clearInterval(progressTimer); progressTimer = null; progressText = ''; }
function formatProgress(p) {
  if (p.phase === 'resolve') return `正在核验出发起点（${p.done}/${p.total}）…`;
  if (p.phase === 'discover') return `正在检索 ${Math.round((p.radiusMeters || 5000) / 1000)} 公里内候选地点（${p.done}/${p.total}）…`;
  if (p.phase === 'route') return `正在逐人查询路线（${p.done}/${p.total}，共 ${p.candidates} 个候选地点）…`;
  return '正在核验城市、检索候选地点并逐人查询路线，通常需要几十秒。';
}
function startProgress(version) {
  stopProgress();
  progressTimer = setInterval(async () => {
    if (version !== revision || !busy) { stopProgress(); return; }
    try {
      const response = await fetch(`/api/plan-progress?planId=${encodeURIComponent(planId)}`, { headers: authHeaders() });
      if (!response.ok) return;
      const p = await response.json();
      if (p.active && version === revision && busy) {
        progressText = formatProgress(p);
        const label = document.querySelector('#progress-label');
        if (label) label.textContent = progressText;
      }
    } catch {}
  }, 600);
}
function resetRealMap() { staticMapEpoch++; staticMapUrl = ''; staticMapSignature = ''; }
function stopRoomPoll() { clearInterval(roomPollTimer); roomPollTimer = null; }
function startRoomPoll() {
  stopRoomPoll();
  if (!roomId) return;
  roomPollTimer = setInterval(() => { if (roomId && !document.hidden && !busy) loadRoom(true); }, 4000);
}
function leaveRoom(notice = '') {
  stopRoomPoll();
  roomId = ''; room = null; roomLoading = false;
  const url = new URL(location.href); url.searchParams.delete('room');
  history.replaceState(null, '', url.pathname + url.search);
  invalidate(); render();
  if (notice) toast(notice);
}
async function loadRoom(silent = false) {
  if (!roomId || !config.token) return;
  if (!silent) { roomLoading = true; render(); }
  try {
    const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, { headers: authHeaders() });
    if (response.status === 404) { leaveRoom('协作房间不存在或已过期销毁'); return; }
    if (!response.ok) return;
    const payload = await response.json();
    room = payload.room;
    if (room.activePlanId && !busy) progressText = '发起人正在计算路线，结果出来后将自动刷新…';
  } catch {} finally { roomLoading = false; if (!silent) render(); else if (roomId) render(); }
}
function invalidate() { revision++; planController?.abort(); stopProgress(); busy = false; data = null; results = []; detailVenue = null; selectedId = null; message = ''; mapMode = 'schematic'; planId = ''; staticMapCache.clear(); resetRealMap(); persist(); }
function toast(text) { const element = document.querySelector('#toast'); element.textContent = text; element.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => element.classList.remove('visible'), 4000); }
async function api(endpoint, body, signal) {
  const response = await fetch(`/api/${endpoint}`, { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ ...body, consent: true }), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || '查询失败，请重试');
  return result;
}
function effectiveState() {
  if (!roomId || !room) return state;
  return { ...state, ...room.preferences, members: room.members.map(m => ({ ...m, origin: m.isMe ? room.myOrigin : null })) };
}
function render(focusSelector) {
  const viewState = effectiveState();
  const activeData = roomId ? room?.result || null : data;
  results = activeData ? rankVenues({ ...viewState, members: activeData.members || viewState.members }, activeData.candidates) : [];
  if (!results.some(v => v.id === selectedId)) selectedId = results[0]?.id || null;
  const selected = results.find(v => v.id === selectedId), ready = roomId ? (room?.members.filter(m => m.ready).length || 0) : state.members.filter(m => m.origin).length;
  const summary = activeData ? summarizeCandidates(activeData.candidates, viewState.limit) : null;
  const cacheNote = activeData?.meta?.cacheHits ? `（其中 ${activeData.meta.cacheHits} 组路线命中短时缓存）` : '';
  const methodSummary = activeData ? `本次在 ${activeData.meta.seedCount} 个检索中心各 ${Math.round((activeData.meta.radiusMeters || 5000) / 1000)} 公里范围查找，最多完整评估 ${activeData.meta.maxCandidates || 12} 个地点；${summary.incomplete} 个地点缺少符合步行/换乘条件的完整路线，${summary.overLimit} 个超时，其余仅保留没有被其他方案全面超越的候选${cacheNote}。` : '候选点的地理中心仅用于检索，不用于估算通勤耗时。';
  const canEditPrefs = !roomId || Boolean(room?.isHost);
  const myRoomMember = room?.members.find(m => m.isMe);
  const roomUrl = roomId ? `${location.origin}${location.pathname}?room=${encodeURIComponent(roomId)}` : '';
  app.innerHTML = `
    <header class="header"><a class="brand" href="/" aria-label="碰个头首页"><span class="brand-icon">${icon('pin')}</span><strong>碰个头<span>MEET HALFWAY</span></strong></a><nav><button data-action="fairness">${icon('scale')} 公平是怎么算的</button>${!roomId && config.configured ? `<button class="outline small" data-action="create-room">${icon('users')} 发起协作</button>` : ''}<button class="outline small" data-action="about">${icon('info')} 接入与隐私</button></nav></header>
    <main class="shell">${roomId ? `<section class="room-banner" aria-label="匿名协作房间"><div><strong>${icon('users')} 匿名协作房间 · ${roomLoading ? '正在同步…' : room ? `${ready}/${room.members.length} 人已填起点` : '加载中'}</strong><span>纯内存暂存 2 小时后自动销毁 · 成员互不可见具体出发位置${room && !room.isHost ? ' · 仅发起人可调整条件并计算' : ''}</span></div><div class="room-actions"><button type="button" class="outline small" data-action="copy-room" data-url="${h(roomUrl)}">${icon('copy')} 复制邀请链接</button>${room?.isHost ? '<button type="button" class="outline small danger-btn" data-action="close-room">销毁房间</button>' : ''}<button type="button" class="text-button" data-action="leave-room">退出房间</button></div></section>` : ''}<section class="intro"><div><span class="eyebrow">不只找中点，更照顾每个人</span><h1>从你所在的地方，<br class="mobile-only">找到<span>刚好的相聚。</span></h1><p>精确位置出发 · 公交地铁门到门 · 每个人的路程都算数</p></div><span class="mode-badge">${icon('target')} ${roomId ? '匿名协作版' : '精确位置版'}</span></section>
    <div class="workspace"><aside class="planner ${plannerExpanded ? 'expanded' : ''}"><button class="planner-toggle" data-action="toggle">${icon('users')} 同行与出行设置 <span>${ready}/${viewState.members.length} 已设置 ${plannerExpanded ? '收起' : '展开'}</span></button><div class="planner-body">
      <div class="section-heading"><h2>大家从哪里出发</h2><span>${viewState.members.length} 人同行</span></div><p class="muted">${roomId ? '每人只需填写自己的位置，其他成员看不到你的具体地址。' : '家门口、公司或学校，不必从地铁站开始。'}</p>
      ${roomId ? `<div class="members">${(room?.members || []).map((m, i) => `<div class="member room-member">${avatar(m, i)}<span class="member-copy"><strong>${h(m.name)}${m.isMe ? '<small>本人</small>' : m.isHost ? '<small>发起人</small>' : ''}</strong><span>${m.ready ? `${h(m.city || '同城')} · 已就绪` : '等待填写出发位置'}</span><em>${m.buffer ? `出门缓冲 ${m.buffer} 分钟` : '未加出门缓冲'}${m.isMe && room?.myOrigin ? ` · ${h(room.myOrigin.label)}` : ''}</em></span>${icon(m.ready ? 'check' : 'clock')}</div>`).join('')}</div><button class="outline join-self" data-action="join-room" ${!config.configured || (room && room.members.length >= 6 && !myRoomMember) ? 'disabled' : ''}>${icon('pin')} ${myRoomMember?.ready ? '修改我的出发位置' : '填写我的出发位置'}</button>` : `<div class="members">${state.members.map((m, i) => `<button class="member" data-action="member" data-id="${m.id}">${avatar(m, i)}<span class="member-copy"><strong>${h(m.name)}${i === 0 ? '<small>本人</small>' : ''}</strong><span>${h(m.origin?.label || '添加准确的出发位置')}</span><em>${m.origin ? `${m.origin.citycode ? '已核验' : '待地图核验'} · ${m.buffer ? `出门缓冲 ${m.buffer} 分钟` : '未加出门缓冲'}` : '地址搜索 / 授权定位 / 坐标'}</em></span>${icon(m.origin ? 'check' : 'plus')}</button>`).join('')}</div><button class="add-member" data-action="add" ${state.members.length >= 6 ? 'disabled' : ''}>${icon('plus')} 添加同行成员 <span>最多 6 人</span></button>`}
      <div class="divider"></div><label class="field-label" for="departure">${icon('clock')} 一起出发的时间 <span>北京时间</span></label><input id="departure" type="datetime-local" value="${h(viewState.departure)}" min="${beijingDateTime()}" max="${beijingDateTime(new Date(Date.now() + 7 * 86400000))}" ${canEditPrefs ? '' : 'disabled'}>
      <div class="limit-label"><label for="limit">每个人最多花多久</label><output id="limit-value">${viewState.limit} <small>分钟</small></output></div><input id="limit" type="range" min="20" max="180" step="5" value="${viewState.limit}" ${canEditPrefs ? '' : 'disabled'}><div class="range-labels"><span>20 分钟</span><span>180 分钟</span></div>
      <div class="two-fields"><label>全程步行上限<select id="maxWalking" ${canEditPrefs ? '' : 'disabled'}>${[500, 1000, 1500, 2000, 3000, 5000].map(n => `<option value="${n}" ${n === viewState.maxWalking ? 'selected' : ''}>${n / 1000} 公里 / 人</option>`).join('')}</select></label><label>最多换乘<select id="maxTransfers" ${canEditPrefs ? '' : 'disabled'}>${[0, 1, 2, 3, 4].map(n => `<option value="${n}" ${n === viewState.maxTransfers ? 'selected' : ''}>${n} 次</option>`).join('')}</select></label></div>
      <h3 class="field-label">这次想一起做什么</h3><div class="interests">${INTERESTS.map(i => `<button data-action="interest" data-id="${i.id}" aria-pressed="${viewState.interests.includes(i.id)}" class="chip ${viewState.interests.includes(i.id) ? 'active' : ''}" ${canEditPrefs ? '' : 'disabled'}>${icon(i.icon)}${i.name}</button>`).join('')}</div>
      <label class="fast-mode"><input id="fastMode" type="checkbox" ${viewState.fastMode ? 'checked' : ''} ${canEditPrefs ? '' : 'disabled'}><span>快速模式（先评估 5 个热门候选，大幅提速）</span></label>
      ${config.accessCodeRequired ? `<label class="field-label" for="access-code">${icon('shield')} 分享访问口令</label><input id="access-code" type="password" value="${h(accessCode)}" placeholder="请输入分享口令" autocomplete="off">` : ''}
      ${canEditPrefs ? `<label class="consent"><input id="plan-consent" type="checkbox" ${consent ? 'checked' : ''}><span>已征得同行成员同意，将本次出发坐标发送给高德地图进行地点与路线查询。</span></label><button class="primary calculate" data-action="${busy ? 'cancel' : 'calculate'}">${icon(busy ? 'close' : 'arrow')}${busy ? '正在逐人算路 · 取消' : '寻找对大家都刚好的地方'}</button>` : '<p class="muted room-wait">填写完位置后，等待发起人点击计算；结果出来后本页将自动同步。</p>'}<p class="privacy">${icon('shield')} ${roomId ? '房间数据仅存服务器内存 2 小时，成员互不可见起点。' : '精确位置只保留在本页内存，刷新即清除。'}</p>
      ${roomId ? '' : '<button class="text-button clear" data-action="clear">清除本次所有位置</button>'}
    </div></aside>
    <section class="content" aria-label="推荐结果"><div class="strategy-bar"><div class="strategy-tabs">${Object.entries(STRATEGIES).map(([id, s]) => `<button data-action="strategy" data-id="${id}" aria-pressed="${viewState.strategy === id}" class="${viewState.strategy === id ? 'active' : ''}" ${canEditPrefs ? '' : 'disabled'}>${icon(id === 'fair' ? 'scale' : id === 'fast' ? 'clock' : 'art')}${s.name}</button>`).join('')}</div><span>${activeData ? `${h(activeData.meta.city)} · 已查询` : '同城公共交通规划'}</span></div>
      ${!config.configured ? `<div class="service-notice">${icon('info')}<div><strong>${config.loading ? '正在检查地图服务' : '地图服务尚未连接'}</strong><p>${config.loading ? '检查本地服务端配置…' : config.error || '可先录入精确坐标或授权本机定位；真实地址搜索与算路需要服务端密钥。这里不会展示演示结果。'}</p></div><button data-action="about">查看接入</button></div>` : '<div class="connected">已配置地图密钥 · 接口可用性以实际查询为准</div>'}
      <div id="result-status" role="status" aria-live="polite">${message ? `<p class="error-message">${h(message)}</p>` : ''}${activeData?.meta?.degraded ? `<p class="error-message">部分路线未取到（${activeData.meta.failedRoutes + activeData.meta.failedDiscovery} 组），结果可能偏少，可稍后重新计算。</p>` : ''}${busy || room?.activePlanId ? `<p class="loading-message"><span class="spinner"></span> <span id="progress-label">${h(progressText || '正在核验城市、检索候选地点并逐人查询路线，通常需要几十秒。')}</span></p>` : ''}</div>
      <section class="map-card"><div class="map-heading"><div><span class="eyebrow">EVERY JOURNEY MATTERS</span><h2>${selected ? '相聚地点，落在真实路程之间' : '每个人的起点，都值得被看见'}</h2></div><div class="map-heading-side"><span class="map-note">${icon('pin')} ${mapMode === 'real' ? '真实路网静态图 · 入口与路况需核实' : '位置分布示意 · 非导航'}</span>${renderMapModes()}</div></div>${mapMode === 'real' ? renderStaticMap(selected) : renderMap(selected)}${mapError ? `<p class="map-error">${icon('info')} ${h(mapError)}<button class="text-button" data-action="map-retry">重试</button></p>` : ''}
      <div class="map-bottom">${selected ? `<div><span class="recommend-label">当前选中</span><strong>${h(selected.name)}</strong><small>${h(selected.entryKind)}</small></div><button class="primary" data-action="details" data-id="${h(selected.id)}">查看每个人的路线 ${icon('arrow')}</button>` : `<div class="flow"><span>${icon('target')} 确认精确起点</span><b>→</b><span>${icon('train')} 逐人查询全程</span><b>→</b><span>${icon('scale')} 比较公平成本</span></div>`}</div></section>
      <div class="results-heading"><div><h2>${activeData ? `找到 ${results.length} 个可比较的去处` : '不猜时间，认真计算每一程'}</h2><p>${activeData ? `${activeData.meta.discovered} 个检索结果中评估 ${activeData.meta.evaluated} 个地点 · ${activeData.meta.routePairs} 组起终点` : '先填写至少 2 人的出发位置，再用真实路线比较。'}</p></div>${activeData ? '<span class="result-source">数据来自高德地图</span>' : ''}</div>
      ${results.length ? `<div class="venue-grid">${results.map((v, i) => renderVenue(v, i, activeData?.members || viewState.members)).join('')}</div>` : `<div class="empty-state">${icon(activeData ? 'search' : 'scale')}<h3>${activeData ? '本次范围内没有符合条件的地点' : '好地点，不该让某个人走得太远'}</h3><p>${activeData ? (activeData.meta?.degraded ? '本次有部分路线未取到，可能因此没有结果；可稍后重新计算，或放宽通勤、步行与换乘条件。' : '可以放宽通勤、步行或换乘上限，或调整兴趣后重新计算。无路线的成员不会被当作零耗时。') : '我们会照顾路程最远的人，也会剔除让所有人都更慢的方案，而不是让大家一起绕远。'}</p></div>`}
      <div class="method-note">${icon('info')}<p>${methodSummary} 结果不代表全市最优；地图耗时已含候车与步行，不重复相加。营业时间、预约、无障碍条件及实际路况仍需核实。</p></div>
    </section></div><footer>碰个头 <span>让相聚的期待，多过赶路的疲惫。</span><button data-action="about">数据与隐私说明</button></footer></main>`;
  if (focusSelector) document.querySelector(focusSelector)?.focus();
  if (mapMode === 'real') syncStaticMap(selected);
}
const staticMapEntries = () => {
  if (roomId) {
    if (!room?.myOrigin) return [];
    const idx = Math.max(0, (room.members || []).findIndex(m => m.isMe));
    return [{ member: { name: room.members[idx]?.name || '我' }, index: idx, origin: room.myOrigin }];
  }
  return (data?.members || state.members).map((member, index) => ({ member, index, origin: member.origin })).filter(entry => entry.origin && (data ? true : entry.origin.system === 'gcj02' && entry.origin.citycode));
};
const mapOrigins = () => staticMapEntries().map(entry => entry.origin);
const mapAvailable = () => config.map?.staticAvailable === true && !mapStaticHidden && mapOrigins().length > 0;
const staticLabel = index => (index < 9 ? String(index + 1) : String.fromCharCode(65 + index - 9));
const staticColor = index => `0x${colors[index % colors.length].slice(1).toUpperCase()}`;
function renderMapModes() {
  if (!mapAvailable()) return '';
  return `<div class="map-modes" role="group" aria-label="地图模式">${[['schematic', '示意图', 'scale'], ['real', '真实地图', 'pin']].map(([mode, label, glyph]) => `<button type="button" data-action="map-mode" data-id="${mode}" class="${mapMode === mode ? 'active' : ''}" aria-pressed="${mapMode === mode}"${mapLoading ? ' disabled' : ''}>${icon(glyph)}${label}</button>`).join('')}</div>`;
}
const mapSignatureFor = selected => `${mapOrigins().map(p => `${p.lng},${p.lat}`).join('|')}#${selected?.id || ''}`;
function staticMapBody(selected) {
  const points = staticMapEntries().map(entry => ({ lng: entry.origin.lng, lat: entry.origin.lat, color: staticColor(entry.index), label: staticLabel(entry.index) }));
  const body = { points, consent: true };
  if (selected) body.venue = { lng: selected.location.lng, lat: selected.location.lat };
  return body;
}
function renderStaticMap(selected) {
  const legend = staticMapEntries().map(entry => `<span><i style="background:${colors[entry.index % colors.length]}"></i>${staticLabel(entry.index)} ${h(entry.member.name)}</span>`).join('');
  return `<div class="static-map">${mapLoading ? `<p class="static-map-loading">${icon('clock')} 正在经本地服务端生成真实地图…</p>` : staticMapUrl ? `<img class="static-map-img" src="${staticMapUrl}" alt="真实路网静态图：成员起点与聚会点，经本地服务端代理">` : ''}<p class="map-legend">${legend}${selected ? '<span class="meet"><i></i>M 聚会点</span>' : ''}</p><p class="map-proxy">${icon('shield')} 真实地图经本地服务端代理，浏览器不直连高德；静态图不含实时路况。</p></div>`;
}
const blobToDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('STATICMAP_DECODE_FAILED'));
  reader.readAsDataURL(blob);
});
async function loadStaticMap(selected, signature) {
  const sig = signature || mapSignatureFor(selected);
  if (staticMapCache.has(sig)) {
    staticMapEpoch++;
    staticMapUrl = staticMapCache.get(sig);
    staticMapSignature = sig;
    mapMode = 'real'; mapLoading = false; mapError = '';
    render();
    return;
  }
  const epoch = ++staticMapEpoch;
  mapLoading = true; mapError = ''; render();
  try {
    const response = await fetch('/api/staticmap', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(staticMapBody(selected)) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.code || body?.error || 'STATICMAP_FAILED');
    }
    const url = await blobToDataUrl(await response.blob());
    if (epoch !== staticMapEpoch) return;
    if (staticMapCache.size >= 24) staticMapCache.delete(staticMapCache.keys().next().value);
    staticMapCache.set(sig, url);
    staticMapUrl = url; staticMapSignature = sig;
    mapMode = 'real'; mapLoading = false; render();
  } catch (error) {
    if (epoch !== staticMapEpoch) return;
    mapLoading = false; mapStaticHidden = true; mapMode = 'schematic';
    mapError = `真实地图加载失败（${error.message || 'STATICMAP_FAILED'}），已保留示意图`;
    render(); toast(mapError);
  }
}
function syncStaticMap(selected) {
  if (mapLoading) return;
  const venue = selected || results.find(v => v.id === selectedId) || null, signature = mapSignatureFor(venue);
  if (signature === staticMapSignature && staticMapUrl) return;
  loadStaticMap(venue, signature);
}
function activateStaticMap() {
  if (mapLoading || !mapAvailable()) return;
  const venue = results.find(v => v.id === selectedId) || null;
  loadStaticMap(venue, mapSignatureFor(venue));
}
function backToSchematic() { staticMapEpoch++; mapMode = 'schematic'; staticMapUrl = ''; staticMapSignature = ''; render(); }
function renderMap(selected) {
  const origins = mapOrigins();
  const points = [...origins, ...(selected ? [selected.location] : [])];
  if (!points.length) return `<div class="map-empty"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="center-pin">${icon('pin')}</div><div class="orbit-person one">${icon('users')}</div><div class="orbit-person two">${icon('target')}</div><span class="empty-map-label">${state.members.some(m => m.origin) ? '起点已录入，连接地图核验坐标后显示' : '添加起点，让相聚有迹可循'}</span></div>`;
  const lngs = points.map(p => p.lng), lats = points.map(p => p.lat);
  const midLat = (Math.max(...lats) + Math.min(...lats)) / 2, cos = Math.cos(midLat * Math.PI / 180);
  const minX = Math.min(...lngs) * cos, maxX = Math.max(...lngs) * cos, minY = Math.min(...lats), maxY = Math.max(...lats);
  const scale = Math.min(580 / Math.max(maxX - minX, 0.004), 190 / Math.max(maxY - minY, 0.004));
  const place = p => ({ x: 400 + (p.lng * cos - (minX + maxX) / 2) * scale, y: 135 - (p.lat - (minY + maxY) / 2) * scale });
  const normalizedMembers = roomId ? (room?.myOrigin ? [{ name: room.members.find(m => m.isMe)?.name || '我', origin: room.myOrigin }] : []) : (data?.members || state.members);
  const groups = origins.filter((p, i) => origins.findIndex(o => o.lng === p.lng && o.lat === p.lat) === i);
  return `<svg class="position-map" viewBox="0 0 800 285" role="img" aria-label="已核验起点与当前目的地的相对位置，不是道路地图"><defs><pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#d9e1d8"/></pattern></defs><rect width="800" height="285" fill="url(#dots)"/>${groups.map(p => {
    const point = place(p), members = normalizedMembers.filter(m => m.origin?.lng === p.lng && m.origin?.lat === p.lat), i = normalizedMembers.indexOf(members[0]);
    return `<g transform="translate(${point.x},${point.y})" data-origin="true"><title>${h(members.map(m => m.name).join('、'))}</title><circle r="21" fill="${colors[Math.max(i, 0)]}" stroke="white" stroke-width="4"/><text text-anchor="middle" y="5" fill="white" font-size="13">${members.length > 1 ? members.length : h(members[0]?.name.slice(0, 1) || '人')}</text><text text-anchor="middle" y="39" fill="#48554a" font-size="13">${h(members.map(m => m.name).join('、').slice(0, 16))}</text></g>`;
  }).join('')}${selected ? `<g transform="translate(${place(selected.location).x},${place(selected.location).y})"><circle r="34" fill="#e9855f" opacity=".16"/><circle r="16" fill="#c96943" stroke="white" stroke-width="4"/><text text-anchor="middle" y="5" fill="white" font-size="13">聚</text><text text-anchor="middle" y="-40" fill="#944b2e" font-weight="600" font-size="14">${h(selected.name.slice(0, 18))}</text></g>` : ''}</svg>`;
}
function renderVenue(v, i, membersList = state.members) {
  return `<article class="venue-card ${v.id === selectedId ? 'selected' : ''}"><div class="venue-card-top"><span class="venue-number">${String(i + 1).padStart(2, '0')}</span><span class="tag">${h(v.matches.map(id => INTERESTS.find(x => x.id === id)?.name).join(' · ') || '兴趣不限')}</span></div><h3>${h(v.name)}</h3><p class="venue-address">${h(v.address || '地址未返回')}</p><div class="metrics"><div><strong>${Math.ceil(v.max)}</strong><span>最长 / 分钟</span></div><div><strong>${Math.ceil(v.spread)}</strong><span>相差 / 分钟</span></div><div><strong>${v.fairCost.toFixed(1)}</strong><span>公平成本</span></div></div><div class="mini-times">${membersList.map((m, j) => `<div title="${h(m.name)}"><span style="background:${colors[j % colors.length]}"></span>${h(m.name)}<b>${Math.ceil(v.times[j])} 分</b></div>`).join('')}</div><div class="card-actions"><button data-action="select" data-id="${h(v.id)}">${v.id === selectedId ? '已在示意图选中' : '在示意图查看'}</button><button data-action="details" data-id="${h(v.id)}">路线明细 ${icon('arrow')}</button></div></article>`;
}
function openModal(title, content, className = '') {
  dialogController?.abort(); dialogController = new AbortController(); dialogEpoch++; draftVersion++;
  focusReturn = document.activeElement?.dataset.action ? { ...document.activeElement.dataset } : focusReturn;
  modal.className = className;
  modal.innerHTML = `<div class="modal-heading"><h2 id="modal-title">${h(title)}</h2><button class="icon-button" data-action="close" aria-label="关闭">${icon('close')}</button></div>${content}`;
  if (!modal.open) modal.showModal();
}
function openMember(id, roomMode = false) {
  editingId = roomMode ? 'room' : id;
  const me = roomMode ? room?.members.find(m => m.isMe) : null;
  const member = roomMode ? { name: me?.name || (room?.isHost ? '发起人' : '朋友'), buffer: me?.buffer ?? 0, origin: room?.myOrigin || null } : state.members.find(m => m.id === id);
  draftInfo = member.origin ? { ...member.origin } : {}; searchResults = [];
  const defaultCity = member.origin?.city || (roomMode ? room?.members.find(m => m.city)?.city : state.members.find(m => m.origin?.city)?.origin.city) || localStorage.getItem('meet-halfway-city') || '';
  openModal('设置准确的出发位置', `<form id="member-form"><div class="two-fields"><label>成员姓名<input id="member-name" maxlength="12" value="${h(member.name)}" required autocomplete="off"></label><label>出门缓冲（分钟）<input id="member-buffer" type="number" min="0" max="30" step="1" value="${member.buffer}" required></label></div><p class="muted">缓冲用于下楼、走出小区等地图无法获知的时间，另加在路线耗时上。</p>
    <div class="origin-search"><div class="two-fields search-fields"><label>所在城市<input id="search-city" value="${h(defaultCity)}" placeholder="例如：上海" maxlength="30"></label><label>地址 / 地点 / 具体入口<input id="search-query" placeholder="例如：某小区东门、公司街道门牌" maxlength="120" autocomplete="off"></label></div><label class="consent"><input id="origin-consent" type="checkbox"><span>已获本人同意，允许将搜索文字或坐标发送至高德地图，用于本次地点核验与规划。</span></label><button type="button" class="outline" data-action="search">${icon('search')} 搜索地址和地点</button><div id="search-results" class="search-results" aria-live="polite"></div></div>
    <div class="locate-row"><button type="button" class="outline" data-action="locate">${icon('target')} 授权定位本机</button><p>只定位当前设备，不能自动获得朋友的位置。也可由朋友提供坐标后录入。</p></div>
    <div id="origin-status" class="origin-status" role="status">${member.origin ? h(member.origin.address || member.origin.label) : '选择搜索结果，或输入经纬度。定位精度取决于设备与环境。'}</div>
    <label>位置名称<input id="origin-label" maxlength="120" placeholder="例如：家门口、公司南门" value="${h(member.origin?.label || '')}" required></label><div class="two-fields"><label>经度<input id="origin-lng" type="number" min="-180" max="180" step="any" placeholder="经度" value="${member.origin?.lng ?? ''}" required></label><label>纬度<input id="origin-lat" type="number" min="-90" max="90" step="any" placeholder="纬度" value="${member.origin?.lat ?? ''}" required></label></div><label>坐标系<select id="origin-system"><option value="wgs84" ${member.origin?.system !== 'gcj02' ? 'selected' : ''}>GPS / 浏览器定位（WGS84）</option><option value="gcj02" ${member.origin?.system === 'gcj02' ? 'selected' : ''}>高德 / 腾讯地图（GCJ-02）</option></select></label>
    <p class="notice">务必核对实际可步行入口。搜索可能返回建筑中心、道路或街区，坐标小数位多不等于定位准确；浏览器定位误差较大时请改用入口地址。</p><label class="consent"><input id="point-confirm" type="checkbox" required><span>已核对坐标来源与坐标系，确认这是该成员本次使用的出发点。</span></label>
    <div id="member-error" class="error-message" role="alert"></div><div class="modal-actions">${!roomMode && state.members.length > 2 ? '<button type="button" class="text-button danger" data-action="remove">移除此成员</button>' : ''}<button type="button" class="outline" data-action="close">取消</button><button class="primary" id="save-member" type="submit">${config.configured ? '核验并保存起点' : '仅在本页保存，待地图核验'}</button></div></form>`, 'origin-modal');
}
async function searchAddress() {
  if (!document.querySelector('#origin-consent').checked) { document.querySelector('#origin-status').textContent = '请先同意将查询地点发送给高德地图。'; return; }
  if (!config.configured) { document.querySelector('#origin-status').textContent = '地图服务未配置；不会生成虚构的地址结果。可直接录入坐标。'; return; }
  const query = document.querySelector('#search-query').value.trim(), city = document.querySelector('#search-city').value.trim();
  const epoch = dialogEpoch, version = ++draftVersion, container = document.querySelector('#search-results');
  container.textContent = '正在搜索…';
  try {
    const response = await api('search', { query, city }, dialogController.signal);
    if (epoch !== dialogEpoch || version !== draftVersion || !modal.open) return;
    searchResults = response.results;
    container.innerHTML = searchResults.length ? searchResults.map((p, i) => `<button type="button" class="search-result" data-action="pick" data-index="${i}"><strong>${h(p.label)}</strong><span>${h(p.address)}</span><small>${h(p.entryKind)}</small></button>`).join('') : '<p>没有找到匹配地址。请补充街道门牌或录入入口坐标。</p>';
  } catch (error) { if (epoch === dialogEpoch && version === draftVersion && error.name !== 'AbortError') container.textContent = error.message; }
}
function fillPoint(point) {
  draftInfo = { ...point }; draftVersion++;
  document.querySelector('#origin-lng').value = point.lng; document.querySelector('#origin-lat').value = point.lat;
  document.querySelector('#origin-system').value = point.system; document.querySelector('#origin-label').value = point.label;
  document.querySelector('#point-confirm').checked = false;
  document.querySelector('#origin-status').textContent = `${point.address || point.label} · ${point.entryKind || '请核对入口'}${point.accuracy != null ? ` · 浏览器报告误差半径约 ${Math.ceil(point.accuracy)} 米${point.accuracy > 100 ? '，误差较大，建议改用具体入口地址' : ''}` : ''}`;
}
function locate() {
  const status = document.querySelector('#origin-status'), epoch = dialogEpoch, version = ++draftVersion;
  if (!navigator.geolocation) { status.textContent = '浏览器不支持定位，请搜索地址或输入坐标。'; return; }
  status.textContent = '正在请求高精度定位；此时坐标只留在本页，保存核验时才发送给地图服务。';
  navigator.geolocation.getCurrentPosition(position => {
    if (epoch !== dialogEpoch || version !== draftVersion || !modal.open) return;
    fillPoint({ lng: Number(position.coords.longitude.toFixed(6)), lat: Number(position.coords.latitude.toFixed(6)), system: 'wgs84', accuracy: position.coords.accuracy, label: '本机当前位置', entryKind: '浏览器定位，需核对入口' });
  }, error => {
    if (epoch === dialogEpoch && version === draftVersion && modal.open) status.textContent = error.code === 1 ? '定位权限被拒绝。可搜索地址或手动输入坐标。' : error.code === 3 ? '定位超时。可重试，或使用准确的入口地址。' : '定位暂不可用。可搜索地址或输入坐标。';
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
}
async function saveMember(event) {
  event.preventDefault();
  const epoch = dialogEpoch, version = ++draftVersion, errorBox = document.querySelector('#member-error'), save = document.querySelector('#save-member');
  try {
    const name = document.querySelector('#member-name').value.trim(), buffer = Number(document.querySelector('#member-buffer').value), label = document.querySelector('#origin-label').value.trim();
    if (!name || !label) throw new Error('姓名和位置名称不能只包含空格。');
    let origin = { ...validateCoordinate({ lng: Number(document.querySelector('#origin-lng').value), lat: Number(document.querySelector('#origin-lat').value), system: document.querySelector('#origin-system').value }), label, accuracy: draftInfo.accuracy ?? null, entryKind: draftInfo.entryKind || '手动坐标，用户已确认' };
    if (editingId === 'room') {
      if (!document.querySelector('#origin-consent').checked) throw new Error('请先同意将坐标发送给高德地图核验。');
      save.disabled = true; save.textContent = '正在核验并加入房间…';
      const joined = await api(`rooms/${encodeURIComponent(roomId)}/join`, { name, buffer, origin }, dialogController.signal);
      if (epoch !== dialogEpoch || version !== draftVersion || !modal.open) return;
      setRoomToken(roomId, 'member', joined.memberToken);
      room = joined.room;
      if (room.myOrigin?.city) { try { localStorage.setItem('meet-halfway-city', room.myOrigin.city); } catch {} }
      invalidate(); modal.close(); render(); toast('我的起点已核验并加入协作房间');
      return;
    }
    if (config.configured) {
      if (!document.querySelector('#origin-consent').checked) throw new Error('请先同意将坐标发送给高德地图核验。');
      save.disabled = true; save.textContent = '正在核验坐标与城市…';
      origin = await api('resolve', origin, dialogController.signal);
    }
    if (epoch !== dialogEpoch || version !== draftVersion || !modal.open) return;
    const member = state.members.find(m => m.id === editingId);
    Object.assign(member, { name, buffer, origin });
    if (origin.city) { try { localStorage.setItem('meet-halfway-city', origin.city); } catch {} }
    invalidate(); modal.close(); render(); toast(config.configured ? '精确起点已核验；旧推荐已清除' : '坐标仅保存在本页，尚未进行地图核验');
  } catch (error) { if (epoch === dialogEpoch && error.name !== 'AbortError') errorBox.textContent = error.message; }
  finally { if (epoch === dialogEpoch && save.isConnected) { save.disabled = false; save.textContent = config.configured ? '核验并保存起点' : '仅在本页保存，待地图核验'; } }
}
async function calculate() {
  message = '';
  const viewState = effectiveState();
  try {
    if (!config.configured) throw new Error('尚未配置地图服务，不能计算真实路线。已录入的位置会保留到本页关闭或刷新。');
    if (roomId) {
      if (!room?.isHost) throw new Error('只有房间发起人可以点击计算。');
      if (room.members.filter(m => m.ready).length < 2) throw new Error('至少需要 2 位成员填好出发位置才能计算。');
    } else if (state.members.some(m => !m.origin)) throw new Error('请先为每一位成员设置出发位置。');
    if (!consent) throw new Error('请先征得成员同意并勾选本次地图查询授权。');
    validatePreferences(viewState);
  } catch (error) { message = error.message; render(); return; }
  planController?.abort(); planController = new AbortController(); const version = ++revision;
  planId = newPlanId();
  busy = true; data = null; render();
  startProgress(version);
  try {
    if (roomId) {
      const response = await api(`rooms/${encodeURIComponent(roomId)}/plan`, { planId }, planController.signal);
      if (version !== revision) return;
      room = response.room; selectedId = null;
    } else {
      const response = await api('plan', { ...state, planId }, planController.signal);
      if (version !== revision) return;
      data = response; selectedId = null;
    }
  } catch (error) { if (version === revision && error.name !== 'AbortError') message = error.message; }
  finally { if (version === revision) { stopProgress(); busy = false; render(); } }
}
function openDetails(id) {
  const venue = results.find(v => v.id === id); if (!venue) return; detailVenue = venue;
  const viewState = effectiveState(), membersList = (roomId ? room?.result?.members : data?.members) || viewState.members;
  openModal(venue.name, `<p class="detail-address">${icon('pin')} ${h(venue.address)} · ${h(venue.entryKind)}<a class="marker-link" href="${h(amapMarkerUrl(venue))}" target="_blank" rel="noopener noreferrer">${icon('navigation')} 在高德地图中查看</a></p><div class="detail-summary"><div><strong>${Math.ceil(venue.max)}<small> 分钟</small></strong><span>最长门到门耗时</span></div><div><strong>${Math.ceil(venue.spread)}<small> 分钟</small></strong><span>最远与最近的差</span></div><div><strong>${venue.fairCost.toFixed(1)}</strong><span>公平成本</span></div></div><p class="notice">${h(viewState.departure.replace('T', ' '))} 一起出发（北京时间）。时间是地图估算，非实时到站承诺。</p><div class="routes">${venue.routes.map((r, i) => {
    const m = membersList[i], isMe = !roomId || m.id === room?.myMemberId, origin = roomId ? (isMe ? room.myOrigin : null) : (data?.members?.[i]?.origin || m.origin), arrival = beijingDateTime(new Date(parseDeparture(viewState.departure).getTime() + r.durationSeconds * 1000));
    const stepsHtml = r.steps?.length ? r.steps.map(s => `<li>${icon(s.mode === 'walk' ? 'walk' : 'train')} ${h(s.text)}${s.seconds != null ? `<small>约 ${minutes(s.seconds)} 分钟</small>` : ''}</li>`).join('') : `<li>${icon('shield')} 他人起点与上车站已隐藏，仅展示公平比较耗时</li>`;
    return `<section class="route-row"><div class="route-title">${avatar(m, i)}<strong>${h(m.name)}</strong><span>预计 ${minutes(r.durationSeconds)} 分钟</span>${origin ? `<a class="nav-link" href="${h(amapNavigationUrl(origin, venue, r.mode))}" target="_blank" rel="noopener noreferrer">${icon('navigation')}导航</a>` : ''}</div><div class="route-bar"><span style="width:${Math.max(2, r.durationSeconds / Math.max(...venue.routes.map(x => x.durationSeconds), 1) * 100)}%;background:${colors[i % colors.length]}"></span></div><p>地图全程 ${minutes(r.providerSeconds)} 分钟 + 个人缓冲 ${minutes(r.bufferSeconds)} 分钟 · 约 ${arrival.slice(5).replace('T', ' ')} 到达</p><p>全程步行 ${Math.ceil(r.walkingMeters)} 米 · ${r.transfers} 次换乘${r.mode === 'walk' ? ' · 步行比乘车更合适' : ''}</p><ol>${r.bufferSeconds ? `<li>出门缓冲 ${minutes(r.bufferSeconds)} 分钟（自填）</li>` : ''}${stepsHtml}</ol></section>`;
  }).join('')}</div><p class="muted">分段时间仅作说明，不能加总替代地图全程耗时；候车已含在全程中。路线只含市内公交、地铁与步行，不接受出租车和跨城火车。营业与入口开放情况未核实。</p><p class="muted nav-note">${icon('navigation')} 导航会打开高德地图，并发送本人起点；分享文本仍不含起点。</p><div class="modal-actions"><button class="outline" data-action="download">${icon('download')} 下载方案</button><button class="primary" data-action="copy">${icon('copy')} 复制不含起点的方案</button></div><div id="copy-fallback"></div>`, 'detail-modal');
}
function openFairness() {
  openModal('公平，不是让大家一起绕远', `<div class="explanation"><p>先从地图返回的最多 5 条公交备选及附近地点的步行方案中，为每个人选取符合限制的最快路线，再比较目的地。</p><div class="formula"><strong>60%</strong> 最长耗时 <b>＋</b><strong>30%</strong> 路程差 <b>＋</b><strong>10%</strong> 平均耗时</div><ol><li>所有耗时按秒计算、转分钟比较，显示时向上取整；不会用取整结果放宽上限。</li><li>地图全程已包含起终点步行、乘车与候车。仅额外加用户填写的出门缓冲，并相应推迟地图查询的出发时刻。</li><li>任何人无可用路线、步行或换乘超限，整个地点都不入选；任何人超出通勤上限也不入选。</li><li>若另一个地点对所有人都不更慢、且至少一人更快，则删除被全面超越的地点。兴趣优先时还要求另一个地点匹配数不更少。</li><li>先在多个地理检索中心各 5 公里范围找真实场所，最多评估 12 个地点。中心只是检索种子，不是通勤答案，不保证全市最优。</li></ol><p>60 / 30 / 10 是明确的产品权重，不是唯一的公平定义。兴趣优先只比较真实类别匹配，不伪造“好玩评分”。</p></div>`);
}
function openAbout() {
  openModal('地图接入与位置隐私', `<div class="explanation"><h3>${config.configured ? '服务端已设置密钥' : '当前没有地图服务密钥'}${config.map?.staticAvailable ? ' · 可生成真实路网静态图' : ''}</h3><p>服务端接入高德地点搜索、地理编码、坐标转换和公共交通路线接口。浏览器 GPS 坐标会先转换为高德坐标，不把地址吸附到演示地铁站。</p><h3>服务端接入方式</h3><p>由站点运营者在服务端环境变量中设置高德“Web 服务”类型密钥及相关接口权限，然后重启服务。真实路网静态图也由同一把密钥在服务端代理生成，不需要浏览器端密钥。</p><pre>AMAP_WEB_SERVICE_KEY=你的高德Web服务密钥</pre><p>密钥仅在服务端使用，不要粘贴到网页、聊天或公开仓库；地点搜索、路线与静态图调用可能消耗接口配额。静态图经本站服务代理，浏览器不直连高德，因此无需为高德配置域名白名单。</p><h3>真实地图与导航</h3><ul><li>默认只显示示意图；点击“真实地图”后由服务端向高德请求静态路网图，当前成员起点与选中地点坐标经服务端发送给高德。静态图不含实时路况，也不能拖拽缩放。</li><li>路线明细里的“导航”和“在高德地图中查看”会打开高德地图网页或 App，导航会发送该成员的起点；复制与下载的分享文本仍不含起点、坐标与路线细节。</li><li>没有配置密钥或静态图请求失败时不显示或自动隐藏切换控件，并保留示意图。</li></ul><h3>位置如何使用</h3><ul><li>不自动获取其他人的位置；需本人授权本机定位，或经同意录入朋友提供的位置。</li><li>点击搜索、核验或计算时，将查询文字、必要坐标与出发时间经本站服务发送给高德。服务器不把请求正文、姓名或坐标写入数据库或应用日志；为避免重复消耗配额，静态图会按坐标哈希缓存最多 7 天。第三方服务自身的数据处理规则仍适用。</li><li>刷新会清除成员位置。仅出行偏好与上次城市存入本地；分享文本去掉出发地址、站点、坐标和路线细节。</li><li>当前仅限同城、2–6 人。支持单人录入与<strong>临时匿名协作房间</strong>：协作房间仅在服务器内存暂存 2 小时（支持一键销毁），成员互不可见具体出发坐标与上车站。</li><li>示意图不是道路地图；真实地图为服务端代理的高德静态图，入口与路况仍需核实。定位误差、场所入口与开放状态会影响实际可达性。没有密钥或可用路线时，不给出虚构分钟数。</li></ul></div>`);
}
async function syncRoomPrefs(nextPrefs) {
  if (!roomId || !room?.isHost) return;
  const response = await api(`rooms/${encodeURIComponent(roomId)}/preferences`, { preferences: nextPrefs });
  room = response.room;
  render();
}
async function createRoom() {
  if (!config.configured) { toast('未配置地图服务，暂不可发起协作房间'); return; }
  const firstOrigin = state.members[0]?.origin || null;
  const body = { preferences: savedPreferences(state), hostName: state.members[0]?.name || '发起人', hostBuffer: state.members[0]?.buffer || 0, ...(firstOrigin ? { hostOrigin: firstOrigin } : {}) };
  const created = await api('rooms', body);
  roomId = created.roomId;
  room = created.room;
  setRoomToken(roomId, 'host', created.hostToken);
  setRoomToken(roomId, 'member', created.memberToken);
  const url = new URL(location.href); url.searchParams.set('room', roomId);
  history.pushState(null, '', url.pathname + url.search);
  startRoomPoll();
  invalidate();
  render();
  try { await navigator.clipboard.writeText(url.toString()); toast('匿名协作房间已创建，邀请链接已复制'); } catch { toast('匿名协作房间已创建，请复制顶部邀请链接'); }
}
async function action(button) {
  const { action: type, id } = button.dataset;
  if (type === 'close') modal.close();
  if (type === 'create-room') { await createRoom(); return; }
  if (type === 'join-room') { openMember(0, true); return; }
  if (type === 'copy-room') {
    try { await navigator.clipboard.writeText(button.dataset.url || location.href); toast('邀请链接已复制，成员各自填写起点互不可见'); }
    catch { toast('请复制浏览器地址栏链接分享给朋友'); }
    return;
  }
  if (type === 'close-room' && roomId) { await api(`rooms/${encodeURIComponent(roomId)}/close`, {}); leaveRoom('协作房间已销毁，相关位置已从内存清除'); return; }
  if (type === 'leave-room') { leaveRoom('已退出协作房间'); return; }
  if (type === 'member') openMember(Number(id));
  if (type === 'add' && state.members.length < 6) { const id = Math.max(...state.members.map(m => m.id)) + 1; state.members.push({ id, name: `朋友${state.members.length}`, origin: null, buffer: 0 }); invalidate(); render(); openMember(id); }
  if (type === 'remove' && state.members.length > 2) { state.members = state.members.filter(m => m.id !== editingId); invalidate(); modal.close(); render(); }
  if (type === 'toggle') { plannerExpanded = !plannerExpanded; render('[data-action="toggle"]'); }
  if (type === 'interest') {
    if (roomId && room?.isHost) {
      const next = room.preferences.interests.includes(id) ? room.preferences.interests.filter(x => x !== id) : [...room.preferences.interests, id];
      await syncRoomPrefs({ ...room.preferences, interests: next });
      return;
    }
    state.interests = state.interests.includes(id) ? state.interests.filter(x => x !== id) : [...state.interests, id]; invalidate(); render(`[data-action="interest"][data-id="${id}"]`);
  }
  if (type === 'strategy') {
    if (roomId && room?.isHost) { await syncRoomPrefs({ ...room.preferences, strategy: id }); return; }
    state.strategy = id; if (busy) invalidate(); persist(); render(`[data-action="strategy"][data-id="${id}"]`);
  }
  if (type === 'calculate') await calculate();
  if (type === 'cancel') { invalidate(); message = '已取消本次计算。'; render(); }
  if (type === 'select') { selectedId = id; render(); }
  if (type === 'details') openDetails(id);
  if (type === 'fairness') openFairness();
  if (type === 'about') openAbout();
  if (type === 'map-mode') { if (id === 'schematic') backToSchematic(); else activateStaticMap(); }
  if (type === 'map-retry') { mapError = ''; mapStaticHidden = false; activateStaticMap(); }
  if (type === 'search') await searchAddress();
  if (type === 'locate') locate();
  if (type === 'pick') fillPoint(searchResults[Number(button.dataset.index)]);
  if (type === 'clear') { state.members.forEach(m => { m.origin = null; }); consent = false; invalidate(); render(); toast('本次所有出发位置已清除'); }
  if (type === 'copy') {
    const shareState = roomId && room?.result ? { ...room.preferences, members: room.result.members } : state;
    try { await navigator.clipboard.writeText(planText(detailVenue, shareState)); toast('方案已复制，不含成员出发位置'); }
    catch { const box = document.querySelector('#copy-fallback'); if (box) { box.innerHTML = '<label>复制不可用，请选取方案文本<textarea id="share-text" readonly></textarea></label>'; const area = document.querySelector('#share-text'); area.value = planText(detailVenue, shareState); area.select(); } }
  }
  if (type === 'download') { const shareState = roomId && room?.result ? { ...room.preferences, members: room.result.members } : state; const url = URL.createObjectURL(new Blob(['\ufeff', planText(detailVenue, shareState)], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = '碰个头-会合方案.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
document.addEventListener('click', event => { const button = event.target.closest('button[data-action]'); if (button && !button.disabled) action(button).catch(error => toast(error.message)); });
document.addEventListener('submit', event => { if (event.target.id === 'member-form') saveMember(event); });
document.addEventListener('input', event => {
  if (event.target.id === 'access-code') {
    accessCode = event.target.value.trim();
    try { if (accessCode) sessionStorage.setItem('meet-halfway-access-code', accessCode); else sessionStorage.removeItem('meet-halfway-access-code'); } catch {}
    return;
  }
  if (event.target.id === 'limit') document.querySelector('#limit-value').innerHTML = `${event.target.value} <small>分钟</small>`;
  if (event.target.closest('#member-form')) draftVersion++;
  if (['origin-lng', 'origin-lat', 'origin-system'].includes(event.target.id)) { draftInfo = {}; document.querySelector('#point-confirm').checked = false; document.querySelector('#origin-status').textContent = '坐标已修改，请重新核对入口和坐标系；先前的定位精度不再适用。'; }
  if (['search-query', 'search-city'].includes(event.target.id)) document.querySelector('#search-results').textContent = '';
});
document.addEventListener('change', event => {
  const { id, value } = event.target;
  if (id === 'plan-consent') { consent = event.target.checked; if (!consent && busy) { invalidate(); render(); } return; }
  if (!['departure', 'limit', 'maxWalking', 'maxTransfers', 'fastMode'].includes(id)) return;
  const parsedValue = id === 'departure' ? value : id === 'fastMode' ? event.target.checked : Number(value);
  if (roomId && room?.isHost) {
    const nextPrefs = { ...room.preferences, [id]: parsedValue };
    try { validatePreferences(nextPrefs); syncRoomPrefs(nextPrefs).catch(err => toast(err.message)); }
    catch (error) { render(`#${id}`); toast(error.message); }
    return;
  }
  const next = { ...state, [id]: parsedValue };
  try {
    validatePreferences(next);
    state = next;
    if (id === 'limit' && !busy) { persist(); render(`#${id}`); }
    else { invalidate(); render(`#${id}`); }
  } catch (error) { render(`#${id}`); toast(error.message); }
});
modal.addEventListener('close', () => {
  if (modal.open) return;
  dialogController?.abort(); dialogEpoch++; draftVersion++; editingId = null; draftInfo = {}; searchResults = []; detailVenue = null; modal.replaceChildren();
  if (focusReturn?.action) { const target = [...document.querySelectorAll('button[data-action]')].find(b => b.dataset.action === focusReturn.action && b.dataset.id === focusReturn.id); target?.focus(); }
});
modal.addEventListener('click', event => { if (event.target === modal) { const r = modal.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) modal.close(); } });
render();
fetch('/api/config').then(async response => { if (!response.ok) throw new Error(); config = { ...await response.json(), loading: false }; }).catch(() => { config = { configured: false, loading: false, error: '本地服务连接失败，请检查启动状态。' }; }).finally(() => { render(); if (roomId && config.token) { loadRoom(); startRoomPoll(); } });
