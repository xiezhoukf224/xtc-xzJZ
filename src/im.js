//   启用加密后: 外层 cmd32, 载荷 tag10 = 内层帧 XOR 会话密钥(会话密钥为 32 字符串,循环复用)
//   cmd1 Regist -> cmd2 (tag10=registId，可选 tag11=registToken)，有 token 时登录带回
//   cmd25 SyncTrigger {tag10 imAccountId, tag11 accountToken, tag12 registId}；官方客户端在 IM 登录成功后发送
const tls = require('tls');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const site = require('./site');
const log = require('./logger');
const socks = require('./socks');

const IM_HOST = site.im.host;
const IM_PORT = site.im.port;
const APP_KEY = site.im.appKey;
const APP_VERSION_CODE = site.app.versionCode;
const APP_VERSION_NAME = site.app.versionName;
const PKG = site.app.packageName;

const CMD = {
  REGIST: 1, REGIST_RESP: 2,
  LOGIN: 3, LOGIN_RESP: 4,
  ACCOUNT: 5, ACCOUNT_RESP: 6,
  HEARTBEAT: 7, HEARTBEAT_RESP: 8,
  MESSAGE: 9, MESSAGE_RESP: 10,
  SYNC_INFORM: 11, SYNC: 12, SYNC_RESP: 13, SYNC_FINISH: 15,
  SYNC_TRIGGER: 25, SYNC_TRIGGER_RESP: 26,
  ENCRYPT_WRAPPER: 32,
  ENCRYPT_SET: 33, ENCRYPT_SET_RESP: 34,
  PUSH: 35,
  PUSH_ACK: 36,
  SINGLE_MESSAGE: 40,
  PUBLIC_KEY: 22, PUBLIC_KEY_RESP: 23,
};

function varint(n) {
  const o = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n);
  return Buffer.from(o);
}
class ImVarintError extends Error {}
function readVarint(b, o) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    if (o >= b.length) return null;
    const x = b[o++];
    v += (x & 0x7f) * (2 ** (7 * i));
    if (v > 0x7fffffff) throw new ImVarintError('IM varint 超出范围');
    if (!(x & 0x80)) return { val: v, next: o };
  }
  throw new ImVarintError('IM varint 过长');
}
function numBytes(n) {
  const a = [];
  do { a.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  return Buffer.from(a);
}
function tlv(tag, v) {
  const b = Buffer.isBuffer(v) ? v : Buffer.from(typeof v === 'number' ? numBytes(v) : String(v), 'utf8');
  return Buffer.concat([varint(tag), varint(b.length), b]);
}
function parseTLV(b) {
  const out = [];
  let o = 0;
  while (o < b.length) {
    const t = readVarint(b, o); if (!t) break; o = t.next;
    const l = readVarint(b, o); if (!l) break; o = l.next;
    if (l.val > b.length - o) break;
    out.push({ tag: t.val, value: b.slice(o, o + l.val) });
    o += l.val;
  }
  return out;
}
function tlvMap(b) {
  const m = new Map();
  for (const t of parseTLV(b)) m.set(t.tag, t.value);
  return m;
}
function toInt(buf) {
  let v = 0n;
  for (const x of buf) v = (v << 8n) | BigInt(x);
  return Number(v);
}
function xor(buf, key) {
  const o = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) o[i] = buf[i] ^ key[i % key.length];
  return o;
}
function buildFrame(cmd, payload) {
  const head = cmd <= 0x1f ? Buffer.from([0x20 | cmd]) : Buffer.from([0xa0, cmd]);
  return Buffer.concat([head, varint(payload.length), payload]);
}
function normPem(raw) {
  const s = raw.toString('utf8');
  const m = s.match(/-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/);
  const b64 = (m ? m[1] : raw.toString('base64')).replace(/\s+/g, '');
  return '-----BEGIN PUBLIC KEY-----\n' + b64.match(/.{1,64}/g).join('\n') + '\n-----END PUBLIC KEY-----';
}
function bjTime(ms) {
  return new Date((ms || Date.now()) + 8 * 3600e3).toISOString().replace('T', ' ').substring(0, 19);
}

function withVoiceGroup(obj, msgId) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  if (obj.vocTime === undefined) return obj;
  if (obj.groupId) return obj;
  return Object.assign({}, obj, { groupId: msgId });
}

// 2026-11-08 那次 extra 多包一层，日志里什么都没有，只能靠猜。
function voiceDigest(obj) {
  if (!obj || obj.vocTime === undefined) return '';
  let ex = obj.extra;
  try { ex = JSON.parse(obj.extra); } catch (e) {  }
  return JSON.stringify({
    vocTime: obj.vocTime,
    audioType: ex && ex.audioType,
    shareType: ex && ex.shareType,
    groupId: obj.groupId,
    resoureKey: String(obj.resoureKey || '').slice(0, 12),
    storeAddr: String(obj.storeAddr || '').slice(0, 60),
  });
}

class ImClient extends EventEmitter {
  constructor(cfg, opts = {}) {
    super();
    this.cfg = cfg;
    this.host = opts.host || IM_HOST;
    this.port = opts.port || IM_PORT;
    this.sock = null;
    this.rbuf = Buffer.alloc(0);
    this.key = null;
    this.encrypted = false;
    this.rid = 100000;
    this.pending = new Map();
    this.registId = 0;
    this.registToken = '';
    this.imAccountId = Number(cfg.imAccountId) || 0;
    this._configuredImAccountId = this.imAccountId;
    this.syncKey = this._syncKeyForAccount(this.imAccountId);
    this.accountToken = '';
    this.imDeviceId = cfg.imDeviceId || crypto.randomUUID().replace(/-/g, '').toUpperCase();
    this.connected = false;
    this._heartbeat = null;
    this._seen = new Map();
    this._seenLastSweep = 0;
    this.lastRecvAt = 0;
    this.lastMessageAt = 0;
    this.frames = 0;
    this._hbFail = 0;
    this._closed = false;
    this._ackTimer = null;
    this.lastSyncTriggerAt = 0;
    this.lastSyncTriggerResult = null;
    this.lastSyncAt = 0;
    this.lastSyncResult = null;
  }

  nextRid() { this.rid = (this.rid + 1) & 0x7fffffff; return this.rid; }

  alive() {
    if (!this.connected || !this.sock || this.sock.destroyed) return false;
    if (this._hbFail >= 3 && Date.now() - (this.lastRecvAt || 0) > 120000) return false;
    return true;
  }

  async connect() {
    log.debug('im', `连接 ${this.host}:${this.port}`);
    this._closed = false;
    this._hbFail = 0;
    this.lastRecvAt = Date.now();
    this.lastMessageAt = Date.now();
    await this._open();
    log.debug('im', 'TLS 已建立, 开始协议握手');
    await this._handshake();
    await this._regist();
    await this._login();
    await this._online();
    this.connected = true;
    this._startHeartbeat();
    await this.syncTrigger({ timeout: 5000 });
    log.debug('im', `上线完成 imAccountId=${this.imAccountId} registId=${this.registId}`);
    return this;
  }

  _syncKeyForAccount(accountId) {
    const id = Number(accountId) || 0;
    if (!id) return 0;
    const keys = this.cfg && this.cfg.imSyncKeys;
    if (keys && Object.prototype.hasOwnProperty.call(keys, String(id))) {
      return Number(keys[String(id)]) || 0;
    }
    return String(id) === String(this._configuredImAccountId)
      ? (Number(this.cfg && this.cfg.imSyncKey) || 0)
      : 0;
  }

  _open() {
    return new Promise((resolve, reject) => {
      const onErr = (e) => reject(e);
      const attach = (sock, alreadySecure) => {
        this.sock = sock;
        this.sock.once('error', onErr);
        const ready = () => {
          this.sock.removeListener('error', onErr);
          this.sock.on('error', (e) => this.emit('error', e));
          this.sock.on('close', () => {
            this.connected = false;
            this.stopHeartbeat();
            if (!this._closed) { this._closed = true; this.emit('close'); }
          });
          resolve();
        };
        if (alreadySecure) ready();
        else this.sock.once('secureConnect', ready);
        this.sock.on('data', (d) => { this.rbuf = Buffer.concat([this.rbuf, d]); this._pump(); });
      };
      if (socks.enabled()) {
        if (socks.shouldBypass(`https://${this.host}:${this.port}/`)) {
          attach(tls.connect({
            host: this.host, port: this.port, servername: this.host, rejectUnauthorized: false,
          }), false);
        } else {
          socks.connectTls({
            host: this.host, port: this.port, servername: this.host, rejectUnauthorized: false,
          }, 20000).then((sock) => attach(sock, true)).catch((e) => reject(e));
        }
      } else {
        attach(tls.connect({
          host: this.host, port: this.port, servername: this.host, rejectUnauthorized: false,
        }), false);
      }
    });
  }

  _pump() {
    for (;;) {
      if (this.rbuf.length < 2) return;
      let cmd, lo;
      if (this.rbuf[0] === 0xa0) { cmd = this.rbuf[1]; lo = 2; } else { cmd = this.rbuf[0] & 0x1f; lo = 1; }
      try {
        const L = readVarint(this.rbuf, lo);
        if (!L) return;
        const total = L.next + L.val;
        if (this.rbuf.length < total) return;
        const payload = this.rbuf.slice(L.next, total);
        this.rbuf = this.rbuf.slice(total);
        this._onFrame(cmd, payload);
      } catch (e) {
        if (!(e instanceof ImVarintError)) throw e;
        this.rbuf = Buffer.alloc(0);
        log.warn('im', '收到畸形 IM 帧，断开连接并重连');
        this._die();
        return;
      }
    }
  }

  _onFrame(cmd, payload) {
    this.lastRecvAt = Date.now();
    this.frames++;
    this._hbFail = 0;
    if (this.encrypted && cmd === CMD.ENCRYPT_WRAPPER) {
      const w = tlvMap(payload).get(10);
      if (!w) return;
      const inner = xor(w, this.key);
      let c2, lo2;
      if (inner[0] === 0xa0) { c2 = inner[1]; lo2 = 2; } else { c2 = inner[0] & 0x1f; lo2 = 1; }
      const L2 = readVarint(inner, lo2);
      if (!L2 || L2.val > inner.length - L2.next) return;
      this._dispatch(c2, inner.slice(L2.next, L2.next + L2.val));
      return;
    }
    this._dispatch(cmd, payload);
  }

  _dispatch(cmd, payload) {
    const map = tlvMap(payload);
    if (cmd === CMD.SYNC_RESP || cmd === CMD.PUSH) {
      this._emitMessage(cmd, map);
      if (map.has(15)) {
        const sk = toInt(map.get(15));
        if (sk > this.syncKey) this.syncKey = sk;
      }
      if (cmd === CMD.PUSH) this._pushAck(map.has(10) ? toInt(map.get(10)) : 0);
      this._ackSoon();
    } else if (cmd === CMD.SYNC_INFORM) {
      this.sync().catch(() => {});
    }
    if (map.has(1)) {
      const rid = toInt(map.get(1));
      const p = this.pending.get(rid);
      if (p) {
        this.pending.delete(rid);
        clearTimeout(p.timer);
        p.resolve({ cmd, payload, tags: map });
        return;
      }
    }
    if (cmd === CMD.SYNC_RESP || cmd === CMD.PUSH || cmd === CMD.SYNC_INFORM) return;
    this.emit('frame', { cmd, tags: map, payload });
  }

  _emitMessage(cmd, map) {
    const msgRaw = map.get(14) || Buffer.alloc(0);
    if (msgRaw.length) this.lastMessageAt = Date.now();
    const msgId = map.has(16) ? map.get(16).toString('utf8') : '';
    const dialogId = map.has(10) ? toInt(map.get(10)) : 0;
    const imAccountId = map.has(11) ? toInt(map.get(11)) : 0;
    const msgType = map.has(13) ? toInt(map.get(13)) : 0;
    const createTime = map.has(17) ? toInt(map.get(17)) : 0;
    // 否则用户会看到每张图片都发了两遍。
    const key = msgId
      ? ('m:' + msgId)
      : ('h:' + dialogId + ':' + imAccountId + ':' + msgType + ':' + createTime + ':'
        + crypto.createHash('sha1').update(msgRaw).digest('hex').slice(0, 16));
    const now = Date.now();
    // 有 msgId 时窗口给足(服务端补发可能很晚); 只靠内容指纹时窗口必须短,
    // 否则孩子连发两条「在吗」会被当成重复吞掉一条
    const ttl = msgId ? 300000 : 10000;
    const prev = this._seen.get(key);
    if (prev !== undefined && now - prev < ttl) {
      log.debug('im', '收到重复下行消息，已按去重窗口跳过（不记录正文或会话标识）');
      return;
    }
    this._seen.delete(key);
    this._seen.set(key, now);
    if (this._seen.size > 10000) {
      if (!this._seenLastSweep || now - this._seenLastSweep >= 1000 || now < this._seenLastSweep) {
        for (const [k, t] of this._seen) {
          if (now - t >= (k.startsWith('m:') ? 300000 : 10000)) this._seen.delete(k);
        }
        this._seenLastSweep = now;
      }
      while (this._seen.size > 10000) this._seen.delete(this._seen.keys().next().value);
    }
    let body = null;
    try { body = JSON.parse(msgRaw.toString('utf8')); } catch (e) {  }
    this.emit('message', {
      source: cmd === CMD.PUSH ? 'push' : 'sync',
      dialogId,
      imAccountId,
      registId: map.has(12) ? toInt(map.get(12)) : 0,
      msgType,
      contentType: map.has(18) ? toInt(map.get(18)) : 0,
      msgId,
      createTime,
      syncKey: map.has(15) ? toInt(map.get(15)) : 0,
      raw: msgRaw,
      body,
    });
  }

  _ackSoon() {
    if (this._ackTimer) return;
    this._ackTimer = setTimeout(() => {
      this._ackTimer = null;
      this._syncFinish();
    }, 800);
    if (this._ackTimer.unref) this._ackTimer.unref();
  }

  _syncFinish() {
    if (!this.imAccountId) return;
    try {
      const rid = this.nextRid();
      this._request(CMD.SYNC_FINISH, Buffer.concat([
        tlv(1, rid),
        tlv(11, this.imAccountId),
        tlv(12, this.registId),
        tlv(13, this.syncKey),
      ]), rid, 4000)
        .then((r) => {
          if (this._ackLogged) return;
          this._ackLogged = true;
          const code = r && r.tags && r.tags.has(2) ? toInt(r.tags.get(2)) : 0;
          log.debug('im', '同步完成回执 cmd15 → ' + (code || 'ok'));
        })
        .catch(() => {
          if (this._ackLogged) return;
          this._ackLogged = true;
          log.debug('im', '同步完成回执 cmd15 无响应（服务端可能不认，不影响收消息）');
        });
    } catch (e) {  }
  }

  _pushAck(dialogId) {
    if (!this.imAccountId) return;
    try {
      const rid = this.nextRid();
      this._send(CMD.PUSH_ACK, Buffer.concat([
        tlv(1, rid),
        tlv(10, Number(dialogId) || 0),
        tlv(11, this.imAccountId),
        tlv(12, this.registId),
        tlv(13, this.syncKey),
      ]));
      if (!this._pushAckLogged) {
        this._pushAckLogged = true;
        log.debug('im', '已开始对下行推送回执 cmd36');
      }
    } catch (e) {  }
  }

  _send(cmd, payload) {
    if (!this.sock) throw new Error('IM 未连接');
    let out;
    if (this.encrypted && cmd !== CMD.ENCRYPT_SET && cmd !== CMD.PUBLIC_KEY) {
      out = buildFrame(CMD.ENCRYPT_WRAPPER, tlv(10, xor(buildFrame(cmd, payload), this.key)));
    } else {
      out = buildFrame(cmd, payload);
    }
    this.sock.write(out);
  }

  _request(cmd, payload, rid, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error(`IM 等待命令 ${cmd} 响应超时`));
      }, timeout);
      this.pending.set(rid, { resolve, reject, timer });
      try { this._send(cmd, payload); } catch (e) { clearTimeout(timer); this.pending.delete(rid); reject(e); }
    });
  }

  async _handshake() {
    const rid = this.nextRid();
    const resp = await this._request(CMD.PUBLIC_KEY, tlv(1, rid), rid);
    const pemRaw = resp.tags.get(10);
    if (!pemRaw) throw new Error('IM 未获取到 RSA 公钥');
    const pem = normPem(pemRaw);

    this.key = Buffer.from(crypto.randomUUID().replace(/-/g, ''), 'ascii');
    const enc = crypto.publicEncrypt({ key: pem, padding: crypto.constants.RSA_PKCS1_PADDING }, this.key);
    const rid2 = this.nextRid();
    const r2 = await this._request(CMD.ENCRYPT_SET, Buffer.concat([tlv(1, rid2), tlv(10, 1), tlv(11, enc)]), rid2);
    if (r2.tags.has(2) && toInt(r2.tags.get(2)) !== 200) throw new Error('IM 加密协商失败');
    this.encrypted = true;
    log.debug('im', '加密协商完成');
  }

  async _regist() {
    const rid = this.nextRid();
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(25, this.cfg.token || ''),
      tlv(11, APP_KEY),
      tlv(22, 'sdk_gphone64_arm64-userdebug 15 AE3A.240806.043 12960925 dev-keys'),
      tlv(24, this.cfg.mobileId || ''),
      tlv(13, this.imDeviceId),
      tlv(26, APP_VERSION_CODE),
      tlv(20, 'sdk_gphone64_arm64'),
      tlv(12, PKG),
      tlv(10, 1),
      tlv(23, '1080*2400'),
      tlv(14, 35),
      tlv(15, 'sdk_gphone64_arm64 15'),
      tlv(16, '15'),
    ]);
    const resp = await this._request(CMD.REGIST, body, rid);
    const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
    if (code !== 200) {
      const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '未知错误';
      throw new Error(`IM 注册失败(${code}): ${desc}`);
    }
    this.registId = toInt(resp.tags.get(10) || Buffer.alloc(0));
    this.registToken = resp.tags.has(11) ? resp.tags.get(11).toString('utf8') : '';
    if (!this.registToken) log.debug('im', '注册响应未返回 registToken，使用兼容登录参数');
    log.debug('im', `注册成功 registId=${this.registId}`);
  }

  _baseParam() {
    return JSON.stringify({
      accountId: this.cfg.mobileId,
      appId: '0',
      deviceId: this.cfg.bizDeviceId,
      imFlag: '1',
      mac: this.cfg.bizMac,
      machineId: this.cfg.bizMachineId,
      program: 'android',
      registId: this.registId,
      timestamp: bjTime(),
      token: this.cfg.token,
      stability: 0,
    });
  }

  async _login() {
    const rid = this.nextRid();
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(24, this._baseParam()),
      tlv(26, this.imDeviceId),
      tlv(18, APP_VERSION_NAME),
      tlv(20, 1),
      tlv(10, this.registId),
      tlv(11, this.registToken || 'null'),
      tlv(12, APP_VERSION_CODE),
      tlv(21, Buffer.from(Date.now().toString(16).padStart(16, '0'), 'hex')),
    ]);
    const resp = await this._request(CMD.LOGIN, body, rid);
    const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
    if (code !== 200) {
      const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '未知错误';
      throw new Error(`IM 登录失败(${code}): ${desc}`);
    }
    log.debug('im', '登录成功');
  }

  async _online() {
    const rid = this.nextRid();
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(15, APP_KEY),
      tlv(12, this.cfg.mobileId || ''),
      tlv(13, this.cfg.token || ''),
      tlv(11, 1),
      tlv(10, this.registId),
      tlv(14, 2),
    ]);
    const resp = await this._request(CMD.ACCOUNT, body, rid);
    const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
    if (code !== 200) {
      const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '未知错误';
      throw new Error(`IM 上线失败(${code}): ${desc}`);
    }
    const previousImAccountId = this.imAccountId;
    if (resp.tags.has(10)) this.imAccountId = toInt(resp.tags.get(10));
    // accountToken 是 IM 自己发的专用 token，不能用 SSO 的 cfg.token 代替。
    this.accountToken = resp.tags.has(11) ? resp.tags.get(11).toString('utf8') : '';
    this.syncKey = this._syncKeyForAccount(this.imAccountId);
    if (previousImAccountId && String(previousImAccountId) !== String(this.imAccountId)) {
      log.info('im', `IM 账号已切换(${previousImAccountId} → ${this.imAccountId})，改用该账号的同步游标 ${this.syncKey}`);
    }
    if (!this.accountToken) log.warn('im', 'IM 上线响应未返回 accountToken，同步触发可能被服务端拒绝');
    return this.imAccountId;
  }

  async syncTrigger(options = {}) {
    if (!this.connected || !this.imAccountId) return null;
    if (this._syncTriggering) return this._syncTriggering;
    const rid = this.nextRid();
    const timeout = Number(options.timeout) || 5000;
    this.lastSyncTriggerAt = Date.now();
    this.lastSyncTriggerResult = 'pending';
    const parts = [
      tlv(1, rid),
      tlv(10, this.imAccountId),
      tlv(12, this.registId),
    ];
    if (this.accountToken) parts.push(tlv(11, this.accountToken));
    const shared = this._request(CMD.SYNC_TRIGGER, Buffer.concat(parts), rid, timeout)
      .then((resp) => {
        const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
        const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '';
        this.lastSyncTriggerResult = code || 'ok';
        log.debug('im', `同步触发 cmd25 → ${code || 'ok'}${desc ? ' ' + desc : ''}`);
        return { ok: code === 200, code, desc };
      })
      .catch((e) => {
        this.lastSyncTriggerResult = 'timeout';
        log.debug('im', '同步触发 cmd25 无响应: ' + (e && e.message ? e.message : e));
        return null;
      });
    const active = shared.finally(() => {
      if (this._syncTriggering === active) this._syncTriggering = null;
    });
    this._syncTriggering = active;
    return active;
  }

  _startHeartbeat() {
    this.stopHeartbeat();
    this._heartbeat = setInterval(() => {
      try {
        const rid = this.nextRid();
        this._request(CMD.HEARTBEAT, tlv(1, rid), rid, 8000)
          .then(() => { this._hbFail = 0; })
          .catch(() => {
            this._hbFail++;
            if (this._hbFail >= 3 && Date.now() - (this.lastRecvAt || 0) > 120000) {
              log.warn('im', `心跳连续 ${this._hbFail} 次无响应且 ${Math.round((Date.now() - this.lastRecvAt) / 1000)} 秒没有入帧，判定连接失效，主动重连`);
              this._die();
            }
          });
      } catch (e) {  }
    }, 30000);
    this._heartbeat.unref && this._heartbeat.unref();
  }

  _die() {
    this.connected = false;
    this.stopHeartbeat();
    if (this.sock) { try { this.sock.destroy(); } catch (e) {  } }
    if (!this._closed) { this._closed = true; this.emit('close'); }
  }

  stopHeartbeat() {
    if (this._heartbeat) { clearInterval(this._heartbeat); this._heartbeat = null; }
  }

  async sync(options = {}) {
    if (!this.connected || !this.imAccountId) return null;
    if (this._syncTriggering) await this._syncTriggering;
    if (this._syncing) return this._syncing;
    const rid = this.nextRid();
    const timeout = Number(options.timeout) || 8000;
    this.lastSyncAt = Date.now();
    this.lastSyncResult = 'pending';
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(11, this.imAccountId),
      tlv(12, this.registId),
      tlv(13, this.syncKey),
      tlv(14, 20),
    ]);
    const shared = this._request(CMD.SYNC, body, rid, timeout)
      .then((resp) => {
        const code = resp && resp.tags && resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
        this.lastSyncResult = code || 'ok';
        return resp;
      })
      .catch(() => {
        this.lastSyncResult = 'timeout';
        return null;
      });
    const active = shared.finally(() => {
      if (this._syncing === active) this._syncing = null;
    });
    this._syncing = active;
    return active;
  }

  _textBody(text) {
    return {
      content: text, hintType: -1, isSensitive: false, msgNewContent: '',
      msgNewType: 0, showType: 0, text, textMsgType: 0,
    };
  }

  async sendSinglePayload(receiverId, obj, msgType = 1) {
    const t0 = Date.now();
    const rid = this.nextRid();
    const msgId = crypto.randomUUID().replace(/-/g, '');
    const voice = withVoiceGroup(obj, msgId);
    const vd = voiceDigest(voice);
    if (vd) log.debug('im', `语音载荷 ${vd}`);
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(2, 0),
      tlv(16, 3),
      tlv(14, Buffer.from(JSON.stringify(voice), 'utf8')),
      tlv(15, msgId),
      tlv(13, msgType),
      tlv(11, this.imAccountId),
      tlv(10, Number(receiverId)),
      tlv(12, this.registId),
    ]);
    const resp = await this._request(CMD.SINGLE_MESSAGE, body, rid, 10000);
    const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
    const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '';
    log.debug('im', `单聊发送 → ${receiverId} msgType=${msgType} ${code === 200 ? 'OK' : code} ${Date.now() - t0}ms${desc ? ' ' + desc : ''}`);
    return { ok: code === 200, code, desc };
  }

  async sendGroupPayload(dialogId, imAccountId, obj, msgType = 1) {
    const t0 = Date.now();
    const rid = this.nextRid();
    const msgId = crypto.randomUUID().replace(/-/g, '');
    const voice = withVoiceGroup(obj, msgId);
    const vd = voiceDigest(voice);
    if (vd) log.debug('im', `语音载荷(群) ${vd}`);
    const body = Buffer.concat([
      tlv(1, rid),
      tlv(2, 0),
      tlv(18, 4),
      tlv(14, Buffer.from(JSON.stringify(voice), 'utf8')),
      tlv(15, msgId),
      tlv(13, msgType),
      tlv(11, Number(imAccountId)),
      tlv(10, Number(dialogId)),
      tlv(12, this.registId),
    ]);
    const resp = await this._request(CMD.MESSAGE, body, rid, 10000);
    const code = resp.tags.has(2) ? toInt(resp.tags.get(2)) : 0;
    const desc = resp.tags.has(3) ? resp.tags.get(3).toString('utf8') : '';
    log.debug('im', `群聊发送 → dialog ${dialogId} msgType=${msgType} ${code === 200 ? 'OK' : code} ${Date.now() - t0}ms${desc ? ' ' + desc : ''}`);
    return { ok: code === 200, code, desc };
  }

  sendText(receiverId, text) {
    return this.sendSinglePayload(receiverId, this._textBody(text));
  }

  sendGroupText(dialogId, imAccountId, text) {
    return this.sendGroupPayload(dialogId, imAccountId, this._textBody(text));
  }

  sendSingleVoice(receiverId, voice) {
    return this.sendSinglePayload(receiverId, voice, 2);
  }

  sendGroupVoice(dialogId, imAccountId, voice) {
    return this.sendGroupPayload(dialogId, imAccountId, voice, 2);
  }

  close() {
    this.stopHeartbeat();
    if (this._ackTimer) { clearTimeout(this._ackTimer); this._ackTimer = null; }
    if (this.sock) { try { this.sock.destroy(); } catch (e) {  } }
    this.sock = null;
    this.connected = false;
    this._closed = true;
  }
}

module.exports = { ImClient, IM_HOST, IM_PORT, APP_KEY, withVoiceGroup, voiceDigest };
