//   WebSocket 服务器(正向)  ws://host:port/?access_token=xxx
// 令牌: HTTP 用 Authorization: Bearer <token> 或 ?access_token=<token>;
//       WS 必须用 ?access_token=<token>(浏览器握手指令带不了自定义头)。
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const log = require('./logger');
const device = require('./device');
const { describe, mediaUrl, EMOJI_PRESET } = require('./message');
const {
  resolveMediaSrc, cleanupMediaSrc, downloadToTmp, probeDuration, splitAudio, cleanupSplit,
} = require('./upload');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const RC = { OK: 0, BAD: 1400, AUTH: 1403, NOTFOUND: 1404, INTERNAL: 1500 };

const EMOJI_COUNT = ((EMOJI_PRESET && EMOJI_PRESET.emojis) || []).length;

function genToken() {
  return 'jz_' + crypto.randomBytes(16).toString('hex');
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function wsAccept(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

function wsEncode(opcode, payload, mask) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = body.length;
  const maskBit = mask ? 0x80 : 0;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = maskBit | len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = maskBit | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = maskBit | 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  head[0] = 0x80 | opcode;
  if (!mask) return Buffer.concat([head, body]);
  const key = crypto.randomBytes(4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) masked[i] = body[i] ^ key[i & 3];
  return Buffer.concat([head, key, masked]);
}

function wsDecode(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let off = 2;

  if (len === 126) {
    if (buf.length < off + 2) return null;
    len = buf.readUInt16BE(off);
    off += 2;
  } else if (len === 127) {
    if (buf.length < off + 8) return null;
    const hi = buf.readUInt32BE(off);
    const lo = buf.readUInt32BE(off + 4);
    len = hi * 4294967296 + lo;
    off += 8;
  }

  let mask = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    mask = buf.slice(off, off + 4);
    off += 4;
  }
  if (buf.length < off + len) return null;

  let payload = Buffer.from(buf.slice(off, off + len));
  if (mask) {
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
  }
  return { frame: { fin, opcode, payload }, used: off + len };
}

function mediaSrcOf(data) {
  const cands = [data && data.url, data && data.path, data && data.file];
  for (const c of cands) {
    const s = String(c == null ? '' : c).trim();
    if (!s) continue;
    if (/^(https?|base64|data|file):/i.test(s)) return s;
    if (fs.existsSync(s)) return s;
  }
  for (const c of cands) {
    const s = String(c == null ? '' : c).trim();
    if (s) return s;
  }
  return '';
}

// onSave:可选, 令牌自动生成后的落盘回调。不传则写回 cfg.onebot(全局实例的老行为)
async function startOneBot({ cfg, ctx, conf: rawConf, onSave }) {
  const base = rawConf || cfg.onebot || {};
  const conf = Object.assign(
    { enabled: false, heartbeat: 30, qqCompat: true },
    base,
    {
      http: Object.assign({ enabled: true, host: '0.0.0.0', port: 5700, token: '' }, base.http || {}, {
        port: (base.http && base.http.port) || 5700,
      }),
      ws: Object.assign({ enabled: true, host: '0.0.0.0', port: 5701, token: '' }, base.ws || {}, {
        port: (base.ws && base.ws.port) || 5701,
      }),
      wsClient: Object.assign({ enabled: false, url: '', token: '', reconnect: 5 }, base.wsClient || {}),
    }
  );

  // 令牌为空时生成并写回配置, 避免"裸奔"的服务。
  // ⚠️ 不能直接 device.save(cfg): 调用方传进来的 cfg 可能只是片段(测试脚本、CLI 局部调用),
  // 那样会把磁盘上完整的登录票据 / 设备指纹 / 手表状态整份覆盖掉。所以先读完整配置再只改 onebot 这一段。
  let dirty = false;
  if (!conf.http.token) { conf.http.token = genToken(); dirty = true; }
  if (!conf.ws.token) { conf.ws.token = genToken(); dirty = true; }
  if (dirty) {
    if (typeof onSave === 'function') {
      try { onSave(conf); } catch (e) { log.warn('onebot', '令牌保存失败(每次启动会变): ' + e.message); }
    } else {
      cfg.onebot = conf;
      try {
        const full = device.load();
        full.onebot = conf;
        device.save(full);
      } catch (e) {
        log.warn('onebot', '令牌保存失败(每次启动会变): ' + e.message);
      }
    }
  }

  const sockets = new Set();
  const msgStore = new Map();
  const histMap = new Map();
  const forwardStore = new Map();
  const HIST_MAX = 200;
  const MSG_MAX = 800;
  const stats = { message_received: 0, message_sent: 0 };
  let msgSeq = 0;
  let heartbeatTimer = null;
  let httpServer = null;
  let wsServer = null;

  function nextMsgId() {
    msgSeq = msgSeq % 2000000000 + 1;
    return msgSeq;
  }

  function remember(rec) {
    msgStore.set(rec.message_id, rec);
    while (msgStore.size > MSG_MAX) {
      const k = msgStore.keys().next();
      if (k.done) break;
      msgStore.delete(k.value);
    }
    const arr = histMap.get(rec.targetKey) || [];
    arr.push(rec);
    if (arr.length > HIST_MAX) arr.splice(0, arr.length - HIST_MAX);
    histMap.set(rec.targetKey, arr);
  }

  function historyOf(key, count) {
    const arr = histMap.get(key) || [];
    const n = Math.max(1, Math.min(HIST_MAX, toInt(count) || 20));
    return arr.slice(Math.max(0, arr.length - n));
  }

  function msgEventOf(rec) {
    const evt = {
      post_type: 'message',
      message_type: rec.type === 'group' ? 'group' : 'private',
      sub_type: rec.type === 'group' ? 'normal' : 'friend',
      message_id: rec.message_id,
      message_seq: rec.message_id,
      user_id: toInt(rec.userId),
      message: rec.segments,
      raw_message: rec.text || '',
      font: 0,
      sender: {
        user_id: toInt(rec.userId),
        nickname: rec.senderName || String(rec.userId || ''),
        card: rec.type === 'group' ? (rec.senderName || '') : '',
        sex: 'unknown',
        age: 0,
        area: '',
        level: '',
        title: '',
        role: rec.role || 'member',
      },
      anonymous: null,
      self_id: selfId(),
      time: rec.time,
    };
    if (rec.type === 'group') evt.group_id = toInt(rec.groupId);
    return evt;
  }

  function selfId() {
    try { return toInt(ctx.selfId && ctx.selfId()); } catch (e) { return 0; }
  }

  function isOnline() {
    try { return !!(ctx.online && ctx.online()); } catch (e) { return false; }
  }

  // ===== 令牌校验 =====
  function tokenOk(req, url, token) {
    if (!token) return true; // 未配置令牌则不校验(不推荐)
    const q = url.searchParams.get('access_token');
    if (q && safeEqual(q, token)) return true;
    const auth = String(req.headers.authorization || '');
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (m && safeEqual(m[1].trim(), token)) return true;
    const t = String(req.headers['x-onebot-token'] || '');
    if (t && safeEqual(t, token)) return true;
    return false;
  }

  async function findTarget(kind, id) {
    const list = (await ctx.targets()) || [];
    if (kind === 'private') {
      return list.find((t) => t.type === 'single' && String(t.receiverId) === String(id)) || null;
    }
    return list.find((t) => t.type === 'group' && String(t.dialogId) === String(id)) || null;
  }

  // CQ 码里的字符转义(QQ 标准)。顺序不能变: &amp; 必须最后还原
  function cqUnescape(s) {
    return String(s)
      .replace(/&#91;/g, '[')
      .replace(/&#93;/g, ']')
      .replace(/&#44;/g, ',')
      .replace(/&amp;/g, '&');
  }

  function normSegments(msg, autoEscape) {
    if (Array.isArray(msg)) return msg;
    if (msg && typeof msg === 'object' && msg.type) return [msg];
    const s = String(msg == null ? '' : msg);
    if (!s) return [];
    if (autoEscape) return [{ type: 'text', data: { text: s } }];

    const out = [];
    const re = /\[CQ:([a-zA-Z_]+)((?:,[^\]]*)?)\]/g;
    let last = 0;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push({ type: 'text', data: { text: cqUnescape(s.slice(last, m.index)) } });
      const attrs = {};
      String(m[2] || '').replace(/^,/, '').split(',').forEach((kv) => {
        const i = kv.indexOf('=');
        if (i > 0) attrs[kv.slice(0, i)] = cqUnescape(kv.slice(i + 1));
      });
      out.push({ type: m[1].toLowerCase(), data: attrs });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ type: 'text', data: { text: cqUnescape(s.slice(last)) } });
    return out;
  }

  function atName(data, peers) {
    const qq = String(data.qq == null ? '' : data.qq);
    if (qq === 'all') return '全体成员';
    if (data.name) return String(data.name);
    const p = (peers || []).find((a) => String(a.imAccountId) === qq);
    return (p && p.name) || qq;
  }

  function nodeText(d) {
    const c = d.content;
    if (typeof c === 'string') return c;
    if (!Array.isArray(c)) return '';
    return c.map((s) => {
      if (!s || !s.type) return '';
      const dd = s.data || {};
      if (s.type === 'text') return String(dd.text || '');
      if (s.type === 'image') return '[图片]';
      if (s.type === 'face') return '[表情]';
      if (s.type === 'record') return '[语音]';
      if (s.type === 'video') return '[视频]';
      if (s.type === 'at') return '@' + atName(dd);
      return '';
    }).join('');
  }

  function flattenNodes(messages) {
    const out = [];
    const walk = (arr, depth) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((n) => {
        if (!n) return;
        const d = n.data || n;
        if (d.id && d.content === undefined) {
          const cached = forwardStore.get(String(d.id));
          if (cached) walk(cached, depth + 1);
          return;
        }
        const name = d.name || d.nickname || d.uin || d.user_id || '';
        const txt = nodeText(d);
        if (!name && !txt) return;
        out.push('　'.repeat(depth) + (name ? name + '：' : '') + txt);
      });
    };
    walk(messages, 0);
    return out;
  }

  async function emit(target, body, label, segments) {
    await ctx.send(target.key, body);
    stats.message_sent += 1;
    const id = nextMsgId();
    remember({
      message_id: id,
      targetKey: target.key,
      type: target.type,
      groupId: target.type === 'group' ? target.dialogId : null,
      userId: selfId(),
      senderName: (ctx.nickname && ctx.nickname()) || 'JZClientForNode',
      role: 'member',
      segments: segments || [{ type: 'text', data: { text: label } }],
      text: label,
      time: nowSec(),
      self: true,
    });
    return id;
  }

  async function sendForward(target, messages) {
    const lines = flattenNodes(messages);
    if (!lines.length) throw new Error('转发内容为空');
    const chunks = [];
    let buf = '';
    lines.forEach((l) => {
      if (buf && buf.length + l.length + 1 > 1500) { chunks.push(buf); buf = ''; }
      buf += (buf ? '\n' : '') + l;
    });
    if (buf) chunks.push(buf);

    let last = 0;
    for (const c of chunks) last = await emit(target, { kind: 'text', text: c }, c);

    const fid = 'fwd_' + crypto.randomBytes(6).toString('hex');
    forwardStore.set(fid, messages);
    while (forwardStore.size > 50) {
      const k = forwardStore.keys().next();
      if (k.done) break;
      forwardStore.delete(k.value);
    }
    return { message_id: last, forward_id: fid };
  }

  async function sendSegments(target, segments) {
    const ids = [];
    let buf = '';
    let needSpace = false;

    const flush = async () => {
      const text = buf.trim();
      buf = '';
      needSpace = false;
      if (!text) return;
      ids.push(await emit(target, { kind: 'text', text }, text));
    };

    const sendMedia = async (data, kind, label, extra) => {
      const raw = mediaSrcOf(data);
      const hint = kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'voice';
      const m = resolveMediaSrc(raw, hint);
      if (m.tmp) log.debug('onebot', `媒体段 ${kind} 已解码到临时文件 ${m.src.split(/[\\/]/).pop()}`);
      try {
        ids.push(await emit(target, Object.assign({ kind, src: m.src }, extra || {}), label));
      } finally {
        cleanupMediaSrc(m);
      }
    };

    const VOICE_MAX_SEC = 58;
    const VOICE_MAX_SEG = 20;
    const sendVoice = async (data) => {
      const m = resolveMediaSrc(mediaSrcOf(data), 'voice');
      let file = m.src;
      let downloaded = '';
      try {
        if (!m.tmp && /^https?:\/\//i.test(file)) {
          downloaded = await downloadToTmp(file, 'voice');
          file = downloaded;
        }
        const dur = probeDuration(file);
        if (!dur || dur <= VOICE_MAX_SEC) {
          ids.push(await emit(target, { kind: 'voice', src: file }, '[语音]'));
          return;
        }
        const seg = splitAudio(file, VOICE_MAX_SEC);
        try {
          if (!seg.files.length) throw new Error('音频切分失败(需要 ffmpeg)');
          if (seg.files.length > VOICE_MAX_SEG) {
            throw new Error(`语音 ${Math.round(dur)} 秒, 切分后 ${seg.files.length} 段超过上限 ${VOICE_MAX_SEG} 段, 换短一点的音频`);
          }
          log.info('onebot', `语音 ${Math.round(dur)} 秒超过 ${VOICE_MAX_SEC} 秒上限, 切成 ${seg.files.length} 段发送`);
          for (let i = 0; i < seg.files.length; i++) {
            if (i) await new Promise((r) => setTimeout(r, 350));
            ids.push(await emit(target, { kind: 'voice', src: seg.files[i] }, `[语音 ${i + 1}/${seg.files.length}]`));
          }
        } finally {
          cleanupSplit(seg);
        }
      } finally {
        if (downloaded) { try { fs.unlinkSync(downloaded); } catch (e) {  } }
        cleanupMediaSrc(m);
      }
    };

    if (segments.length && segments.every((s) => s && String(s.type || '').toLowerCase() === 'node')) {
      return (await sendForward(target, segments)).message_id;
    }

    for (const seg of segments) {
      const type = String((seg && seg.type) || '').toLowerCase();
      const data = (seg && seg.data) || {};

      if (type === 'text') {
        let t = String(data.text || '');
        if (needSpace && /^\s/.test(t)) t = t.replace(/^\s+/, '');
        needSpace = false;
        buf += t;
        continue;
      }
      if (type === 'at') { buf += '@' + atName(data, target.peers) + ' '; needSpace = true; continue; }
      if (type === 'reply') continue;
      if (type === 'face') {
        const idx = toInt(data.id) || 0;
        if (idx >= 1 && idx <= EMOJI_COUNT) {
          await flush();
          ids.push(await emit(target, { kind: 'emoji', index: idx }, '[表情]'));
        } else {
          buf += '[表情]';
        }
        continue;
      }
      if (type === 'mface' || type === 'bface') {
        await flush();
        const u = String(data.url || '');
        if (/^https?:\/\//i.test(u)) await sendMedia({ url: u }, 'image', '[表情]');
        else buf += '[表情]';
        continue;
      }
      if (type === 'image') {
        await flush();
        await sendMedia(data, 'image', '[图片]');
        continue;
      }
      if (type === 'record' || type === 'voice') {
        await flush();
        await sendVoice(data);
        continue;
      }
      if (type === 'video') {
        await flush();
        await sendMedia(data, 'video', '[视频]', { duration: Number(data.duration) || 0 });
        continue;
      }
      if (type === 'file') {
        await flush();
        const name = String(data.name || data.file || data.url || '');
        const ext = (name.toLowerCase().match(/\.(amr|mp3|m4a|aac|wav|ogg|oga|opus|flac|webm|mp4|mov|m4v|3gp|mkv|avi|jpe?g|png|gif|webp)(?:[?#]|$)/) || [])[1] || '';
        if (/^(amr|mp3|m4a|aac|wav|ogg|oga|opus|flac)$/.test(ext)) { await sendVoice(data); continue; }
        if (/^(mp4|mov|m4v|3gp|mkv|avi|webm)$/.test(ext)) { await sendMedia(data, 'video', '[视频]', { duration: Number(data.duration) || 0 }); continue; }
        if (/^(jpe?g|png|gif|webp)$/.test(ext)) { await sendMedia(data, 'image', '[图片]'); continue; }
        buf += (buf ? ' ' : '') + '[文件] ' + name;
        continue;
      }
      if (type === 'location') {
        await flush();
        const lat = Number(data.lat);
        const lng = Number(data.lon != null ? data.lon : data.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('位置段的经纬度不正确');
        ids.push(await emit(target, { kind: 'location', latitude: lat, longitude: lng, poi: String(data.title || '') }, '[位置]'));
        continue;
      }
      if (type === 'share') {
        const u = String(data.url || '');
        if (/^https?:\/\//i.test(u)) buf += (buf ? ' ' : '') + (data.title ? data.title + ' ' : '') + u;
        continue;
      }
      if (type === 'forward') {
        await flush();
        const nodes = forwardStore.get(String(data.id || ''));
        if (!nodes) throw new Error('转发内容不存在或已过期');
        ids.push((await sendForward(target, nodes)).message_id);
        continue;
      }
      if (type === 'json' || type === 'xml' || type === 'ark' || type === 'light_app') {
        const m = /"(?:prompt|title|desc)"\s*:\s*"([^"]{1,80})"/.exec(String(data.data || data.content || ''));
        if (m) buf += (buf ? ' ' : '') + m[1];
        continue;
      }
      if (type === 'poke' || type === 'shake' || type === 'dice' || type === 'rps') {
        const label = { poke: '[戳一戳]', shake: '[窗口抖动]', dice: '[骰子]', rps: '[猜拳]' }[type];
        buf += (buf ? ' ' : '') + label;
        continue;
      }
      if (type === 'node') {
        const line = flattenNodes([seg])[0];
        if (line) buf += (buf ? ' ' : '') + line;
        continue;
      }
      if (conf.qqCompat !== false) {
        log.debug('onebot', '忽略不支持的消息段: ' + type);
        continue;
      }
      throw new Error('暂不支持的消息段类型: ' + type);
    }
    await flush();
    if (!ids.length) throw new Error('消息内容为空');
    return ids[ids.length - 1];
  }

  //   3) 明确拒绝 —— 危险操作(踢人 / 退群 / 删好友)直接报错, 绝不静默

  const NOOP_ACTIONS = [
    'delete_msg',
    'set_group_ban', 'set_group_whole_ban', 'set_group_anonymous_ban',
    'set_group_card', 'set_group_name', 'set_group_special_title', 'set_group_remark',
    'set_group_anonymous',
    'send_like', 'send_poke', 'set_msg_emoji_like', 'set_input_status',
    'mark_msg_as_read', 'mark_group_msg_as_read', 'mark_private_msg_as_read', 'mark_all_as_read',
    'send_group_notice', '_send_group_notice', 'send_group_sign',
    'set_online_status', 'set_diy_online_status',
    'set_qq_profile', 'set_qq_avatar',
    'set_friend_add_request', 'set_group_add_request',
  ];

  const EMPTY_ACTIONS = {
    get_group_honor_info: (p) => ({
      group_id: toInt(p.group_id), current_talkative: null,
      talkative_list: [], performer_list: [], legend_list: [], strong_newbie_list: [], emotion_list: [],
    }),
    get_group_shut_list: () => [],
    get_group_at_all_remain: () => ({ can_at_all: false, remain_at_all_count_for_group: 0, remain_at_all_count_for_uin: 0 }),
    get_group_system_msg: () => ({ invited_requests: [], join_requests: [] }),
    get_group_file_system_info: () => ({ file_count: 0, limit_count: 0 }),
    get_group_root_files: () => ({ files: [], folders: [] }),
    get_group_files_by_folder: () => ({ files: [], folders: [] }),
    get_essence_msg_list: () => [],
    get_group_notice: () => [],
    _get_group_notice: () => [],
    get_group_ignore_add_request: () => [],
    get_doubt_friends_add_request: () => [],
    get_unidirectional_friend_list: () => [],
    get_online_clients: () => ({ clients: [] }),
    get_cookies: () => ({ cookies: '' }),
    get_csrf_token: () => ({ token: 0 }),
    get_credentials: () => ({ cookies: '', csrf_token: 0 }),
    get_clientkey: () => '',
    get_robot_uin_range: () => [],
    get_model_show: () => ({ variants: [] }),
    _get_model_show: () => ({ variants: [] }),
    get_profile_like: () => ({ uid: '', time: 0, favorite_count: 0, vote_count: 0, favorite_user_count: 0, vote_user_count: 0 }),
    fetch_custom_face: () => [],
    get_group_info_ex: () => ({}),
    get_group_detail_info: () => ({}),
    get_mini_app_ark: () => ({}),
    get_ai_characters: () => [],
    get_group_album_media_list: () => ({ media_list: [] }),
    '.get_word_slices': () => ({ slices: [] }),
  };

  const DENY_ACTIONS = {
    ocr_image: '微聊没有图片文字识别能力',
    send_packet: '不支持发送原始数据包',
    get_ai_record: '微聊没有 AI 语音合成能力',
    send_group_ai_record: '微聊没有 AI 语音合成能力',
    set_group_leave: '退出家庭群会破坏手表绑定, 已禁用',
    set_group_kick: '踢人会破坏手表绑定, 已禁用',
    delete_friend: '删除好友会破坏手表绑定, 已禁用',
  };

  const actions = {
    get_login_info: async () => ({
      user_id: selfId(),
      nickname: (ctx.nickname && ctx.nickname()) || 'JZClientForNode',
    }),

    get_status: async () => {
      const online = isOnline();
      return {
        online,
        good: online,
        app_initialized: true,
        app_enabled: true,
        plugins_good: true,
        stat: {
          packet_received: 0, packet_sent: 0, packet_lost: 0,
          message_received: stats.message_received, message_sent: stats.message_sent,
        },
      };
    },

    get_version_info: async () => ({
      app_name: 'JZClientForNode',
      app_version: '0.1.0',
      protocol_version: 'v11',
      app_full_name: 'JZClientForNode OneBot v11',
    }),

    get_friend_list: async () => {
      const list = (await ctx.targets()) || [];
      return list.filter((t) => t.type === 'single').map((t) => ({
        user_id: toInt(t.receiverId),
        nickname: t.name || '手表',
        remark: t.name || '',
      }));
    },

    get_group_list: async () => {
      const list = (await ctx.targets()) || [];
      return list.filter((t) => t.type === 'group').map((t) => ({
        group_id: toInt(t.dialogId),
        group_name: t.name || '家庭群',
        member_count: (t.peers || []).length,
        max_member_count: (t.peers || []).length,
        group_create_time: 0,
        group_level: 0,
      }));
    },

    get_group_info: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('群不存在');
      return {
        group_id: toInt(t.dialogId),
        group_name: t.name || '家庭群',
        member_count: (t.peers || []).length,
        max_member_count: (t.peers || []).length,
        group_create_time: 0,
        group_level: 0,
      };
    },

    get_group_member_list: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('群不存在');
      return (t.peers || []).map((a) => ({
        group_id: toInt(t.dialogId),
        user_id: toInt(a.imAccountId),
        nickname: a.name || '',
        card: a.name || '',
        sex: 'unknown',
        age: 0,
        area: '',
        join_time: 0,
        last_sent_time: 0,
        level: '1',
        role: a.accountType === 1 ? 'member' : 'owner',
        unfriendly: false,
        title: '',
        title_expire_time: 0,
        card_changeable: false,
      }));
    },

    get_group_member_info: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('群不存在');
      const a = (t.peers || []).find((x) => String(x.imAccountId) === String(p.user_id));
      if (!a) throw new Error('该成员不在这个群里');
      return {
        group_id: toInt(t.dialogId),
        user_id: toInt(a.imAccountId),
        nickname: a.name || '',
        card: a.name || '',
        sex: 'unknown',
        age: 0,
        area: '',
        join_time: 0,
        last_sent_time: 0,
        level: '1',
        role: a.accountType === 1 ? 'member' : 'owner',
        unfriendly: false,
        title: '',
        title_expire_time: 0,
        card_changeable: false,
      };
    },

    get_stranger_info: async (p) => {
      const t = await findTarget('private', p.user_id);
      return {
        user_id: toInt(p.user_id),
        nickname: (t && t.name) || String(p.user_id),
        sex: 'unknown',
        age: 0,
        qid: '',
        level: 0,
        login_days: 0,
      };
    },

    send_private_msg: async (p) => {
      const t = await findTarget('private', p.user_id);
      if (!t) throw new Error('没有这个私聊会话(手表未绑定或 ID 不对)');
      const id = await sendSegments(t, normSegments(p.message, p.auto_escape));
      return { message_id: id };
    },

    send_group_msg: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('没有这个群会话(家庭群 ID 不对)');
      const id = await sendSegments(t, normSegments(p.message, p.auto_escape));
      return { message_id: id };
    },

    send_msg: async (p) => {
      if (p.message_type === 'group' || (p.group_id != null && p.user_id == null)) {
        return actions.send_group_msg(p);
      }
      if (p.user_id != null) return actions.send_private_msg(p);
      if (p.group_id != null) return actions.send_group_msg(p);
      throw new Error('send_msg 需要 user_id 或 group_id');
    },

    send_group_forward_msg: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('没有这个群会话(家庭群 ID 不对)');
      return sendForward(t, p.messages);
    },

    send_private_forward_msg: async (p) => {
      const t = await findTarget('private', p.user_id);
      if (!t) throw new Error('没有这个私聊会话(手表未绑定或 ID 不对)');
      return sendForward(t, p.messages);
    },

    send_forward_msg: async (p) => {
      if (p.group_id != null) return actions.send_group_forward_msg(p);
      if (p.user_id != null) return actions.send_private_forward_msg(p);
      throw new Error('send_forward_msg 需要 user_id 或 group_id');
    },

    get_forward_msg: async (p) => {
      const nodes = forwardStore.get(String(p.id || p.message_id || ''));
      if (!nodes) throw new Error('转发内容不存在或已过期');
      return { messages: nodes };
    },

    get_msg: async (p) => {
      const rec = msgStore.get(toInt(p.message_id));
      if (!rec) throw new Error('消息不存在或已过期');
      return msgEventOf(rec);
    },

    get_group_msg_history: async (p) => {
      const t = await findTarget('group', p.group_id);
      if (!t) throw new Error('群不存在');
      return { messages: historyOf(t.key, p.count).map((r) => msgEventOf(r)) };
    },

    get_friend_msg_history: async (p) => {
      const t = await findTarget('private', p.user_id);
      if (!t) throw new Error('没有这个私聊会话');
      return { messages: historyOf(t.key, p.count).map((r) => msgEventOf(r)) };
    },

    get_recent_contact: async (p) => {
      const list = (await ctx.targets()) || [];
      const n = Math.max(1, Math.min(50, toInt(p.count) || 10));
      const out = [];
      list.forEach((t) => {
        const arr = histMap.get(t.key) || [];
        const last = arr[arr.length - 1];
        if (!last) return;
        out.push({
          lastest_msg: msgEventOf(last),
          peer_id: toInt(t.type === 'group' ? t.dialogId : t.receiverId),
          peer_name: t.name || '',
          peer_remark: t.name || '',
          remark: t.name || '',
          msg_time: last.time,
          msg_seq: last.message_id,
          chat_type: t.type === 'group' ? 2 : 1,
          sender_id: toInt(last.userId),
        });
      });
      return out.slice(0, n);
    },

    get_image: async (p) => ({ file: String(p.file || ''), url: String(p.url || p.file || '') }),
    get_record: async (p) => ({ file: String(p.file || ''), url: String(p.url || p.file || '') }),
    get_file: async (p) => ({ file: String(p.file || ''), url: String(p.url || p.file || ''), file_size: '0' }),

    can_send_image: async () => ({ yes: true }),
    can_send_record: async () => ({ yes: true }),

    '.handle_quick_operation': async () => ({}),
    set_restart: async () => { throw new Error('不支持重启'); },
    clean_cache: async () => ({}),
  };

  NOOP_ACTIONS.forEach((name) => {
    if (actions[name]) return;
    actions[name] = async () => {
      if (conf.qqCompat === false) {
        const e = new Error('不支持的 action: ' + name + '(微聊没有对应能力, QQ 兼容模式已关闭)');
        e.retcode = RC.NOTFOUND;
        throw e;
      }
      log.debug('onebot', `QQ 兼容: ${name} 在微聊没有对应能力, 已忽略`);
      return {};
    };
  });
  Object.keys(EMPTY_ACTIONS).forEach((name) => {
    if (!actions[name]) actions[name] = EMPTY_ACTIONS[name];
  });
  Object.keys(DENY_ACTIONS).forEach((name) => {
    if (actions[name]) return;
    actions[name] = async () => {
      const e = new Error(DENY_ACTIONS[name]);
      e.retcode = RC.BAD;
      throw e;
    };
  });

  async function dispatch(action, params) {
    const fn = actions[action];
    if (!fn) {
      log.debug('onebot', '未实现的 action: ' + action);
      const e = new Error('不支持的 action: ' + action);
      e.retcode = RC.NOTFOUND;
      throw e;
    }
    return fn(params || {});
  }

  async function runAction(action, params) {
    try {
      const data = await dispatch(action, params);
      return { status: 'ok', retcode: RC.OK, data };
    } catch (e) {
      const rc = e && e.retcode ? e.retcode : RC.BAD;
      return { status: 'failed', retcode: rc, data: null, message: String((e && e.message) || e), wording: String((e && e.message) || e) };
    }
  }

  function broadcast(obj) {
    if (!sockets.size) return;
    const text = JSON.stringify(obj);
    sockets.forEach((c) => {
      try { c.socket.write(wsEncode(0x1, text, c.masked)); } catch (e) {  }
    });
  }

  function lifecycle(subType) {
    broadcast({
      post_type: 'meta_event',
      meta_event_type: 'lifecycle',
      sub_type: subType,
      self_id: selfId(),
      time: nowSec(),
    });
  }

  function heartbeat() {
    const online = isOnline();
    broadcast({
      post_type: 'meta_event',
      meta_event_type: 'heartbeat',
      self_id: selfId(),
      time: nowSec(),
      interval: Math.max(1, Number(conf.heartbeat) || 30) * 1000,
      status: { online, good: online },
    });
  }

  function faceIdOf(parsed) {
    const i = parsed.inner || {};
    const code = i.code || i.name || '';
    const desc = i.desc || '';
    const list = (EMOJI_PRESET && EMOJI_PRESET.emojis) || [];
    for (let k = 0; k < list.length; k++) {
      const e = list[k];
      if ((code && e.code === code) || (desc && e.desc === desc)) return k + 1;
    }
    return 0;
  }

  function toSegments(parsed, fallbackText) {
    const segs = [];
    const kind = parsed && parsed.kind;
    const i = (parsed && parsed.inner) || {};

    if (kind === 'text') {
      if (parsed.text) segs.push({ type: 'text', data: { text: parsed.text } });
      return segs;
    }
    if (kind === 'emoji') {
      const id = faceIdOf(parsed);
      if (id) segs.push({ type: 'face', data: { id: String(id) } });
      else segs.push({ type: 'text', data: { text: fallbackText || '[表情]' } });
      return segs;
    }
    if (kind === 'photo') {
      const url = mediaUrl(parsed) || '';
      if (url) segs.push({ type: 'image', data: { file: url, url, summary: '[图片]' } });
      else segs.push({ type: 'text', data: { text: fallbackText || '[图片]' } });
      return segs;
    }
    if (kind === 'voice' || kind === 'voice_file') {
      const url = mediaUrl(parsed) || '';
      segs.push({ type: 'record', data: { file: url, url, magic: false } });
      if (!url) segs.push({ type: 'text', data: { text: fallbackText || '[语音]' } });
      return segs;
    }
    if (kind === 'video' || kind === 'relay_video') {
      const url = mediaUrl(parsed) || '';
      if (url) segs.push({ type: 'video', data: { file: url, url } });
      else segs.push({ type: 'text', data: { text: fallbackText || '[视频]' } });
      return segs;
    }
    if (kind === 'location') {
      const lat = Number(i.goalLatitude);
      const lng = Number(i.goalLongitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        segs.push({ type: 'location', data: { lat: String(lat), lon: String(lng), title: i.goalPoi || '' } });
        return segs;
      }
    }
    segs.push({ type: 'text', data: { text: fallbackText || describe(parsed) || '' } });
    return segs;
  }

  function pushMessage({ type, userId, groupId, senderName, parsed, text, time }) {
    const at = time ? Math.floor(Number(time) / 1000) : nowSec();

    // 手表侧不知道被撤回的是哪条, message_id 只能给 0
    if (parsed && parsed.kind === 'withdraw') {
      if (!sockets.size) return;
      const evt = {
        post_type: 'notice',
        notice_type: type === 'group' ? 'group_recall' : 'friend_recall',
        sub_type: 'withdraw',
        self_id: selfId(),
        time: at,
        user_id: toInt(userId),
        operator_id: toInt(userId),
        message_id: 0,
      };
      if (type === 'group') evt.group_id = toInt(groupId);
      broadcast(evt);
      return;
    }

    const segments = toSegments(parsed, text);
    if (!segments.length) return;

    const rec = {
      message_id: nextMsgId(),
      targetKey: type === 'group' ? 'g:' + groupId : 's:' + userId,
      type,
      groupId: type === 'group' ? groupId : null,
      userId: toInt(userId),
      senderName: senderName || String(userId || ''),
      role: 'member',
      segments,
      text: text || describe(parsed) || '',
      time: at,
      self: false,
    };
    remember(rec);
    stats.message_received += 1;
    if (!sockets.size) return;
    broadcast(msgEventOf(rec));
  }

  function pumpFrames(client, chunk) {
    const socket = client.socket;
    const send = (obj) => {
      try { socket.write(wsEncode(0x1, JSON.stringify(obj), client.masked)); } catch (e) {  }
    };

    client.buf = Buffer.concat([client.buf, chunk]);
    for (;;) {
      const r = wsDecode(client.buf);
      if (!r) break;
      client.buf = client.buf.slice(r.used);
      const f = r.frame;

      if (f.opcode === 0x8) {
        try { socket.write(wsEncode(0x8, f.payload.slice(0, 2), client.masked)); } catch (e) {  }
        if (client.onDrop) client.onDrop();
        try { socket.destroy(); } catch (e) {  }
        return;
      }
      if (f.opcode === 0x9) {
        try { socket.write(wsEncode(0xA, f.payload, client.masked)); } catch (e) {  }
        continue;
      }
      if (f.opcode === 0xA) continue;

      let payload = f.payload;
      if (f.opcode === 0x0) {
        if (!client.frag) continue;
        client.frag = Buffer.concat([client.frag, payload]);
        if (!f.fin) continue;
        payload = client.frag;
        const op = client.fragOp;
        client.frag = null;
        client.fragOp = 0;
        if (op !== 0x1) continue;
      } else if (f.opcode === 0x1 || f.opcode === 0x2) {
        if (!f.fin) {
          client.frag = payload;
          client.fragOp = f.opcode;
          continue;
        }
        if (f.opcode !== 0x1) continue;
      } else {
        continue;
      }

      let req;
      try { req = JSON.parse(payload.toString('utf8')); } catch (e) {
        send({ status: 'failed', retcode: RC.BAD, data: null, echo: null, message: 'JSON 解析失败' });
        continue;
      }
      const action = req.action;
      const echo = req.echo;
      if (!action) {
        send({ status: 'failed', retcode: RC.BAD, data: null, echo: echo === undefined ? null : echo, message: '缺少 action' });
        continue;
      }
      runAction(action, req.params || {}).then((out) => {
        send(Object.assign(out, { echo: echo === undefined ? null : echo }));
      }).catch(() => {  });
    }
  }

  function listenOn(srv, port, host, label) {
    return new Promise((resolve) => {
      let settled = false;
      srv.on('error', (e) => {
        if (!settled) {
          settled = true;
          log.error('onebot', `${label} 启动失败 :${port} ${e && e.message ? e.message : e}`);
          resolve(false);
        } else {
          log.warn('onebot', `${label} 运行错误: ${e && e.message ? e.message : e}`);
        }
      });
      srv.listen(port, host, () => {
        if (settled) return;
        settled = true;
        resolve(true);
      });
    });
  }

  async function startHttp() {
    if (!conf.http.enabled) return false;
    const srv = http.createServer((req, res) => {
      const sendJson = (status, obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      };

      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      } catch (e) {
        return sendJson(400, { status: 'failed', retcode: RC.BAD, data: null, message: '请求地址不合法' });
      }

      if (!tokenOk(req, url, conf.http.token)) {
        log.warn('onebot', `HTTP 令牌无效 ip=${(req.socket && req.socket.remoteAddress) || '-'}`);
        return sendJson(401, { status: 'failed', retcode: RC.AUTH, data: null, message: '令牌无效' });
      }

      const done = async (action, params, echo) => {
        const out = await runAction(action, params);
        sendJson(200, Object.assign(out, { echo: echo === undefined ? null : echo }));
      };

      if (req.method === 'GET') {
        const action = url.searchParams.get('action');
        if (!action) {
          return sendJson(200, { status: 'ok', retcode: RC.OK, data: { app: 'JZClientForNode OneBot v11', ws: conf.ws.enabled ? `ws://0.0.0.0:${conf.ws.port}` : null } });
        }
        const params = {};
        url.searchParams.forEach((v, k) => { if (k !== 'action' && k !== 'access_token') params[k] = v; });
        return done(action, params, url.searchParams.get('echo'));
      }

      if (req.method === 'POST') {
        // 以前这里 4MB 就 req.destroy(), 客户端只看到连接被重置、根本不知道原因;
        const MAX_BODY = 32 * 1024 * 1024;
        const chunks = [];
        let size = 0;
        let tooBig = false;
        req.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY) { tooBig = true; chunks.length = 0; return; }
          if (!tooBig) chunks.push(c);
        });
        req.on('end', () => {
          if (tooBig) {
            return sendJson(400, {
              status: 'failed', retcode: RC.BAD, data: null,
              message: `请求体超过 ${MAX_BODY / 1048576}MB 上限（多半是 base64:// 的媒体太大），改用 http(s) 地址或降低码率`,
            });
          }
          let body = {};
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { body = {}; }
          const action = body.action || url.searchParams.get('action');
          if (!action) return sendJson(400, { status: 'failed', retcode: RC.BAD, data: null, message: '缺少 action' });
          done(action, body.params || {}, body.echo);
        });
        return;
      }

      sendJson(405, { status: 'failed', retcode: RC.BAD, data: null, message: '只支持 GET/POST' });
    });

    httpServer = srv;
    const ok = await listenOn(srv, conf.http.port, conf.http.host, 'HTTP API');
    if (ok) log.info('onebot', `HTTP API  http://${conf.http.host}:${conf.http.port}`);
    return ok;
  }

  async function startWs() {
    if (!conf.ws.enabled) return false;
    const srv = http.createServer((req, res) => {
      res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('This endpoint speaks WebSocket only. Connect with ws://');
    });

    srv.on('upgrade', (req, socket) => {
      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      } catch (e) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      if (!tokenOk(req, url, conf.ws.token)) {
        log.warn('onebot', `WS 令牌无效 ip=${(socket.remoteAddress) || '-'}`);
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`
      );
      socket.setNoDelay(true);

      const client = { socket, buf: Buffer.alloc(0), frag: null, fragOp: 0, masked: false, ip: socket.remoteAddress || '-' };
      sockets.add(client);
      log.info('onebot', `WS 客户端接入 ip=${client.ip} 当前 ${sockets.size} 个`);

      try {
        socket.write(wsEncode(0x1, JSON.stringify({
          post_type: 'meta_event',
          meta_event_type: 'lifecycle',
          sub_type: 'connect',
          self_id: selfId(),
          time: nowSec(),
        })));
      } catch (e) {  }

      const drop = () => {
        if (sockets.delete(client)) log.info('onebot', `WS 客户端断开 ip=${client.ip} 剩余 ${sockets.size} 个`);
      };
      client.onDrop = drop;

      socket.on('data', (chunk) => pumpFrames(client, chunk));
      socket.on('close', drop);
      socket.on('error', () => { drop(); try { socket.destroy(); } catch (e) {  } });
    });

    wsServer = srv;
    const ok = await listenOn(srv, conf.ws.port, conf.ws.host, 'WS 服务');
    if (ok) log.info('onebot', `WS 服务  ws://${conf.ws.host}:${conf.ws.port}`);
    return ok;
  }

  let revTimer = null;
  let revSock = null;
  let revState = 'idle';
  let revClosed = false;

  function revConf() {
    return Object.assign({ enabled: false, url: '', token: '', reconnect: 5 }, conf.wsClient || {});
  }

  function revSchedule() {
    if (revClosed) return;
    const c = revConf();
    if (!c.enabled || !c.url) return;
    const ms = Math.max(1, Number(c.reconnect) || 5) * 1000;
    if (revTimer) clearTimeout(revTimer);
    revTimer = setTimeout(revConnect, ms);
    if (revTimer.unref) revTimer.unref();
  }

  function revConnect() {
    if (revClosed) return;
    const c = revConf();
    if (!c.enabled || !c.url) return;

    let u;
    try { u = new URL(c.url); } catch (e) {
      log.error('onebot', '反向 WS 地址不合法: ' + c.url);
      return;
    }
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
      log.error('onebot', '反向 WS 只支持 ws:// 或 wss://: ' + c.url);
      return;
    }

    revState = 'connecting';
    const key = crypto.randomBytes(16).toString('base64');
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13',
      'X-Self-ID': String(selfId()),
      'X-Client-Role': 'Universal',
    };
    if (c.token) headers.Authorization = 'Bearer ' + c.token;

    let p = u.pathname || '/';
    const qs = [];
    if (u.search) qs.push(u.search.replace(/^\?/, ''));
    if (c.token) qs.push('access_token=' + encodeURIComponent(c.token));
    if (qs.length) p += '?' + qs.join('&');

    const mod = u.protocol === 'wss:' ? require('https') : require('http');
    const req = mod.request({
      host: u.hostname,
      port: u.port || (u.protocol === 'wss:' ? 443 : 80),
      path: p,
      headers,
    });

    req.on('upgrade', (res, socket) => {
      if (String(res.headers['sec-websocket-accept'] || '') !== wsAccept(key)) {
        log.error('onebot', '反向 WS 握手校验失败(对方不是标准 WebSocket 服务)');
        try { socket.destroy(); } catch (e) {  }
        revState = 'idle';
        revSchedule();
        return;
      }
      revSock = socket;
      revState = 'connected';
      socket.setNoDelay(true);

      const client = { socket, buf: Buffer.alloc(0), frag: null, fragOp: 0, masked: true, ip: u.host, reverse: true };
      sockets.add(client);
      log.info('onebot', `反向 WS 已连接 ${c.url}`);

      try {
        socket.write(wsEncode(0x1, JSON.stringify({
          post_type: 'meta_event',
          meta_event_type: 'lifecycle',
          sub_type: 'connect',
          self_id: selfId(),
          time: nowSec(),
        }), true));
      } catch (e) {  }

      let dropped = false;
      const drop = () => {
        if (dropped) return;
        dropped = true;
        sockets.delete(client);
        revSock = null;
        if (revState === 'connected') {
          log.warn('onebot', `反向 WS 断开，${Math.max(1, Number(c.reconnect) || 5)} 秒后重连`);
        }
        revState = 'idle';
        revSchedule();
      };
      client.onDrop = drop;

      socket.on('data', (chunk) => pumpFrames(client, chunk));
      socket.on('close', drop);
      socket.on('error', () => { try { socket.destroy(); } catch (e) {  } });
    });

    req.on('response', (res) => {
      log.error('onebot', `反向 WS 连接被拒绝 HTTP ${res.statusCode}`);
      res.resume();
      revState = 'idle';
      revSchedule();
    });

    req.on('error', (e) => {
      revState = 'idle';
      log.warn('onebot', `反向 WS 连接失败: ${e && e.message ? e.message : e}（稍后重试）`);
      revSchedule();
    });

    req.end();
  }

  const httpOk = await startHttp();
  const wsOk = await startWs();
  if (revConf().enabled && revConf().url) revConnect();

  const hb = Number(conf.heartbeat) || 0;
  if (hb > 0) {
    heartbeatTimer = setInterval(heartbeat, hb * 1000);
    if (heartbeatTimer.unref) heartbeatTimer.unref();
  }

  return {
    // 归一化后的配置(含自动生成的令牌), 调用方据此回写 cfg 与展示
    conf,
    http: { enabled: !!conf.http.enabled, running: httpOk, host: conf.http.host, port: conf.http.port, token: conf.http.token },
    ws: { enabled: !!conf.ws.enabled, running: wsOk, host: conf.ws.host, port: conf.ws.port, token: conf.ws.token },
    wsClient: {
      get enabled() { return !!revConf().enabled; },
      get url() { return revConf().url || ''; },
      get token() { return revConf().token || ''; },
      get connected() { return revState === 'connected'; },
      get state() { return revState; },
    },
    clients: () => sockets.size,
    pushMessage,
    broadcast,
    close: () => new Promise((resolve) => {
      revClosed = true;
      if (revTimer) { clearTimeout(revTimer); revTimer = null; }
      try { if (revSock) revSock.destroy(); } catch (e) {  }
      revSock = null;
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
      try { lifecycle('disable'); } catch (e) {  }
      sockets.forEach((c) => { try { c.socket.destroy(); } catch (e) {  } });
      sockets.clear();
      let n = 0;
      const done = () => { n += 1; if (n >= 2) resolve(); };
      const closeOne = (s) => {
        if (!s) { done(); return; }
        try { s.close(done); } catch (e) { done(); }
        setTimeout(done, 300);
      };
      closeOne(httpServer);
      closeOne(wsServer);
      setTimeout(resolve, 500);
    }),
  };
}

module.exports = { startOneBot, genToken };
