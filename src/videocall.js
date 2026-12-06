//   · RTC 凭证（appId / token / uid / channelName / providers）**在推送里**，
const log = require('./logger');
const site = require('./site.config');

const RTE_HOST = site.api.contactHost;

const TYPES = {
  470: 'in',
  471: 'response',
  473: 'cancel',
  474: 'hangup',
  12470: 'in',
  12471: 'response',
  12473: 'cancel',
  12474: 'hangup',
};

const VOICE = new Set([12470, 12471, 12473, 12474]);

const PROVIDER_NAME = { 1: '网易云信', 2: 'Agora', 3: '腾讯 TRTC' };

let api = null;
let cfg = null;

let caption = null;

const st = {
  phase: 'idle',
  call: null,
  events: [],
  lastError: '',
  startedAt: 0,
};

let viewerAt = 0;

function note(text, level) {
  const item = { at: Date.now(), text: String(text) };
  st.events.push(item);
  if (st.events.length > 20) st.events.shift();
  if (level === 'error') st.lastError = item.text;
  return item;
}

// token 只在内存里存，日志一律打码：前 6 位 + 长度
function maskToken(t) {
  const s = String(t || '');
  if (!s) return '';
  return s.slice(0, 6) + '…(' + s.length + ')';
}

function botEnabled(watchId) {
  const id = String(watchId || '');
  if (!id || !cfg || !cfg.biliBots) return false;
  const w = cfg.biliBots[id];
  return !!(w && w.callBot);
}

function viewerAlive() {
  return viewerAt > 0 && (Date.now() - viewerAt) < 20000;
}

// 外部挂钩：webui 用它把"起/停无头页面"接进来（videocall 不该知道端口和 token）
let hooks = { onAutoAnswer: null, onCallEnd: null };

function configure(opts) {
  api = (opts && opts.api) || null;
  cfg = (opts && opts.cfg) || null;
  if (opts && opts.hooks) hooks = Object.assign({}, hooks, opts.hooks);
}

function typeOf(m, b) {
  const cands = [b.type, m.contentType, b.msgNewType];
  for (let i = 0; i < cands.length; i++) {
    const n = Number(cands[i]);
    if (n && TYPES[n]) return n;
  }
  return 0;
}

function payloadOf(b) {
  let c = b.content;
  if (typeof c === 'string') {
    try { c = JSON.parse(c); } catch (e) { return null; }
  }
  if (c && typeof c === 'object' && typeof c.content === 'string') {
    try {
      const inner = JSON.parse(c.content);
      if (inner && typeof inner === 'object') c = inner;
    } catch (e) {  }
  }
  return (c && typeof c === 'object') ? c : null;
}

function buildCall(type, p) {
  const voice = VOICE.has(type);
  return {
    type,
    callType: Number(p.callType) || (voice ? 2 : 1),
    channelName: String(p.channelName || ''),
    token: String(p.token || ''),
    uid: Number(p.uid) || 0,
    appId: String(p.appId || ''),
    providers: Number(p.providers) || 0,
    callerId: String(p.callerId || ''),
    otherId: String(p.otherId || ''),
    callTime: Number(p.callTime) || 0,
    resolution: p.resolution || null,
    receivedAt: Date.now(),
  };
}

function handleFrame(m) {
  if (!m || !m.body || typeof m.body !== 'object') return false;
  const b = m.body;
  let type = typeOf(m, b);

  // 兜底：类型号没命中，但内容一看就是来电（channelName + token/uid）。
  // 不至于"来电静默丢失"这种最难查的现象。
  if (!type) {
    const probe = payloadOf(b);
    if (probe && probe.channelName && (probe.token || probe.uid)) {
      type = Number(probe.callType) === 2 ? 12470 : 470;
      log.warn('call', `未识别的帧但内容像来电（body.type=${b.type}`
        + ` contentType=${m.contentType}），按 ${type} 处理`);
    } else {
      return false;
    }
  }

  const kind = TYPES[type];

  if (kind === 'in') {
    const p = payloadOf(b);
    if (!p || !p.channelName) {
      note(`收到通话来电帧（${type}）但内容无法解析`, 'error');
      log.warn('call', `来电帧 ${type} 缺少 channelName，已忽略`);
      return true;
    }
    const call = buildCall(type, p);
    if (st.phase === 'ringing' && st.call && st.call.channelName === call.channelName) {
      return true;
    }
    // 否则服务端会一直挂着一个没人用的 ASR 任务。
    if (st.call && st.call.channelName && st.call.channelName !== call.channelName) {
      log.info('call', '新来电覆盖未结束的旧通话，停掉旧字幕任务');
      stopCaptions().catch(() => {});
    }
    st.phase = 'ringing';
    st.call = call;
    st.startedAt = 0;
    st.lastError = '';
    note(`来电 channel=${call.channelName}`);
    if (botEnabled(call.callerId)) {
      autoAnswer(call);
    }
    log.info('call', `来电：${call.callType === 2 ? '语音' : '视频'}`
      + ` 频道 ${call.channelName} uid=${call.uid}`
      + ` 厂商=${PROVIDER_NAME[call.providers] || call.providers}`
      + ` token=${maskToken(call.token)} appId=${call.appId || '（空，用内置回退）'}`);
    return true;
  }

  const p = payloadOf(b);
  const ch = p && p.channelName ? String(p.channelName) : '';
  const mine = st.call ? st.call.channelName : '';
  if (mine && ch && ch !== mine) {
    log.debug('call', `忽略无关通话帧 ${type}（频道 ${ch} ≠ 当前 ${mine}）`);
    return true;
  }

  if (kind === 'cancel' || kind === 'hangup') {
    const was = st.phase;
    // 对端挂断也要把字幕任务停掉，否则服务端那台 ASR 会一直挂在频道里跑
    // （stopCaptions 同步段就读 st.call，所以必须在清空之前调）
    stopCaptions().catch(() => {});
    endHooks('对端' + (kind === 'cancel' ? '取消呼叫' : '挂断'));
    st.phase = 'idle';
    st.call = null;
    st.startedAt = 0;
    caption = null;
    note(kind === 'cancel' ? '对方取消了呼叫' : '对方挂断了通话');
    log.info('call', (kind === 'cancel' ? '主叫取消' : '对端挂断')
      + `（原状态 ${was}，频道 ${ch || mine || '-'}）`);
    return true;
  }

  if (kind === 'response') {
    note(`通话应答：responseType=${p ? p.responseType : '?'}`);
    log.debug('call', `收到应答帧 ${JSON.stringify(p || {}).slice(0, 200)}`);
    return true;
  }

  return true;
}

function endHooks(reason) {
  if (typeof hooks.onCallEnd === 'function') {
    try { hooks.onCallEnd(reason); } catch (e) {  }
  }
}

async function autoAnswer(call) {
  let headlessOk = false;
  let why = '';
  if (typeof hooks.onAutoAnswer === 'function') {
    try {
      const r = await hooks.onAutoAnswer(call);
      headlessOk = !!(r && r.ok);
      why = (r && r.reason) || '';
    } catch (e) {
      why = e.message;
    }
  }
  const byBrowser = viewerAlive();
  if (!headlessOk && !byBrowser) {
    note('B站 bot 已开启，但没有可用的页面（浏览器没开、无头也没起来），改为正常响铃');
    log.warn('call', `手表 ${call.callerId} 开了 B站 bot，但没有页面可用（${why || '前端未轮询'}），不自动接听`);
    return { ok: false, reason: why || 'no-page' };
  }
  note(headlessOk ? '无头页面接管，自动接听' : 'B站 bot 已开启，自动接听');
  log.info('call', `手表 ${call.callerId} 开了 B站 bot，自动接听（${headlessOk ? '无头页面' : '浏览器页面'}）`);
  setTimeout(() => {
    answer().catch((e) => {
      note('自动接听失败：' + e.message, 'error');
      log.warn('call', '自动接听失败: ' + e.message);
    });
  }, 300);
  return { ok: true, headless: headlessOk };
}

function needCall() {  if (!st.call) throw new Error('当前没有正在响铃的通话');
  if (st.phase !== 'ringing') throw new Error('通话状态不对（' + st.phase + '），不能应答');
  return st.call;
}

function responseBody(c, responseType) {
  return {
    callerId: c.callerId,
    calleeId: String((cfg && cfg.mobileId) || ''),
    watchId: c.callerId,
    channelName: c.channelName,
    responseType,
    calleeNetStatus: 1,
    callType: c.callType || 1,
  };
}

function respPath(c) {
  return (c.callType === 2)
    ? '/videocall-service/voicecall/callresponse'
    : '/videocall/callresponse';
}

function ensure(rs) {
  const code = rs && rs.json ? String(rs.json.code || '') : '';
  if (!rs || rs.status !== 200 || (code && code !== '000001')) {
    const msg = (rs && rs.json && (rs.json.desc || rs.json.message)) || code || ('HTTP ' + (rs ? rs.status : '?'));
    throw new Error('接口失败：' + msg);
  }
  return rs.json ? rs.json.data : null;
}

async function answer() {
  const c = needCall();
  if (!api) throw new Error('api 尚未注入');
  const body = responseBody(c, 1);
  const data = ensure(await api.request('POST', respPath(c), body));
  if (data && data.callerClosed) {
    st.phase = 'idle';
    st.call = null;
    note('接听时主叫已挂断');
    throw new Error('主叫已经挂断了');
  }
  st.phase = 'talking';
  st.startedAt = Date.now();
  note('已接听');
  log.info('call', `已接听 频道 ${c.channelName}（providers=${c.providers}）`);
  // 必须回完整状态：前端靠 bot.enabled 决定要不要起待机画面和语音识别。
  return Object.assign({ ok: true }, status());
}

async function reject(reason) {
  const c = needCall();
  if (!api) throw new Error('api 尚未注入');
  const rt = Number(reason) || 2;
  ensure(await api.request('POST', respPath(c), responseBody(c, rt)));
  st.phase = 'idle';
  st.call = null;
  note('已拒接');
  endHooks('本端拒接');
  log.info('call', `已拒接 频道 ${c.channelName} responseType=${rt}`);
  return { ok: true, phase: st.phase };
}

async function hangup() {
  const c = st.call;
  if (!c) throw new Error('当前没有通话');
  if (!api) throw new Error('api 尚未注入');
  await stopCaptions().catch(() => {});
  const mobileId = String((cfg && cfg.mobileId) || '');
  const body = {
    watchId: c.callerId,
    callerId: c.callerId,
    calleeId: mobileId,
    channelName: c.channelName,
    hangupId: mobileId,
    type: 1,
    callType: c.callType || 1,
  };
  const path = (c.callType === 2) ? '/videocall-service/voicecall/finish' : '/videocall/finish';
  ensure(await api.request('POST', path, body));
  st.phase = 'idle';
  st.call = null;
  st.startedAt = 0;
  note('已挂断');
  endHooks('本端挂断');
  log.info('call', `已挂断 频道 ${c.channelName}`);
  return { ok: true, phase: st.phase };
}

// ⚠️ subScribeId 是**手表的 watchId**，不是 Agora 的 uid。
async function startCaptions() {
  const c = st.call;
  if (!c) throw new Error('当前没有通话');
  if (!api) throw new Error('api 尚未注入');
  if (caption && caption.pubBotUid && caption.channelName === c.channelName) {
    log.info('call', '字幕任务已存在，复用 taskId=' + caption.taskId);
    return { ok: true, taskId: caption.taskId, pubBotUid: caption.pubBotUid, reused: true };
  }
  const body = { channelName: c.channelName, subScribeId: String(c.callerId || '') };
  if (!body.subScribeId) throw new Error('不知道手表的 watchId，无法指定转写哪一路');
  const resp = await api.request('POST', '/videocall-service/rtestt/startRteTask', body, { host: RTE_HOST });
  if (resp && resp.json && resp.json.code !== '000001') {
    log.warn('call', 'startRteTask 失败 ' + JSON.stringify(resp.json).slice(0, 240));
  }
  const data = ensure(resp);
  if (!data || !data.pubBotUid) {
    log.warn('call', '启动字幕失败：' + JSON.stringify(data || {}).slice(0, 200));
    return { ok: false, data: data || null };
  }
  if (data.subScribeIdSupportFlag === false) {
    log.warn('call', '字幕任务是起来了，但服务端说这块表的 subScribeId 不支持：'
      + JSON.stringify(data).slice(0, 160));
  }
  caption = {
    taskId: String(data.taskId || ''),
    pubBotUid: String(data.pubBotUid),
    channelName: c.channelName,
    at: Date.now(),
  };
  note('语音识别已就绪，说话就能下指令');
  log.info('call', `字幕任务已启动 taskId=${caption.taskId} pubBotUid=${caption.pubBotUid}`
    + ` subScribeId=${body.subScribeId.slice(0, 12)}…`);
  return { ok: true, taskId: caption.taskId, pubBotUid: caption.pubBotUid };
}

async function stopCaptions() {
  const task = caption;
  caption = null;
  if (!task || !st.call || !api) return { ok: true };
  try {
    ensure(await api.request('POST', '/videocall-service/rtestt/stopRteTask', {
      channelName: st.call.channelName,
      subScribeId: String(st.call.callerId || ''),
      taskId: task.taskId,
    }, { host: RTE_HOST }));
    log.info('call', '字幕任务已停止 ' + (task.taskId || ''));
  } catch (e) {
    log.warn('call', '停止字幕失败（不影响挂断）: ' + e.message);
  }
  return { ok: true };
}

function publicCall() {
  if (!st.call) return null;
  const c = st.call;
  return {
    callType: c.callType,
    channelName: c.channelName,
    // token 要给前端做 Agora 入房用，所以这里返回完整值；
    // 但**日志里必须打码**（见 maskToken 的用法）
    token: c.token,
    uid: c.uid,
    appId: c.appId,
    providers: c.providers,
    providerName: PROVIDER_NAME[c.providers] || String(c.providers || ''),
    callerId: c.callerId,
    receivedAt: c.receivedAt,
  };
}

function status() {
  viewerAt = Date.now();
  return {
    phase: st.phase,
    call: publicCall(),
    startedAt: st.startedAt,
    duration: st.startedAt ? Date.now() - st.startedAt : 0,
    lastError: st.lastError,
    bot: {
      enabled: st.call ? botEnabled(st.call.callerId) : false,
      pubBotUid: caption ? caption.pubBotUid : '',
      taskId: caption ? caption.taskId : '',
    },
    events: st.events.slice(-8),
    // 无头页面在跑时浏览器页必须让位，否则同 uid 两路会互踢。
    ...((typeof hooks.statusExtra === 'function' ? hooks.statusExtra() : null) || {}),
  };
}

// 进程启动时可能还挂着上一次的通话状态，重置一下
function reset() {
  st.phase = 'idle';
  st.call = null;
  st.startedAt = 0;
  st.lastError = '';
}

module.exports = {
  configure, handleFrame, status, answer, reject, hangup, reset,
  startCaptions, stopCaptions, botEnabled,
  TYPES, PROVIDER_NAME,
};
