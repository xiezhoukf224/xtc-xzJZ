'use strict';

const ZERO_WIDTH = /[\u200B-\u200F\u2060\uFEFF]/g;
const ODD_SPACE = /[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;

//   - 小写化，英文关键词大小写不敏感
function normText(input) {
  return String(input == null ? '' : input)
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(ODD_SPACE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function splitKeywords(input) {
  const raw = Array.isArray(input) ? input.map((x) => String(x == null ? '' : x)).join(',') : String(input == null ? '' : input);
  const out = [];
  const seen = new Set();
  raw.split(/[,，、;；|/\n\r\t\s]+/).forEach((part) => {
    const k = normText(part);
    if (!k || k.length > 64) return;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(k);
  });
  return out;
}

function isAsciiWord(s) {
  return /^[\x20-\x7e]+$/.test(s);
}

// 词边界包含：关键词必须在「行首」或「非字母数字字符之后」出现
function boundaryContains(text, kw) {
  if (!isAsciiWord(kw)) return text.indexOf(kw) >= 0;
  let i = text.indexOf(kw);
  while (i >= 0) {
    const before = i === 0 ? '' : text.charAt(i - 1);
    if (!before || !/[a-z0-9]/.test(before)) return true;
    i = text.indexOf(kw, i + 1);
  }
  return false;
}

function idEq(a, b) {
  const x = String(a == null ? '' : a).trim();
  const y = String(b == null ? '' : b).trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
    try { return BigInt(x) === BigInt(y); } catch (e) { return false; }
  }
  return false;
}

//   mode = 'prefix'   ：必须以关键词开头（用户要的「前缀触发」）
function matchKeyword(text, keywords, mode) {
  const m = (mode === 'prefix' || mode === 'contains') ? mode : 'auto';
  const t = normText(text);
  const list = Array.isArray(keywords) ? keywords : splitKeywords(keywords);
  if (!t || !list.length) return { hit: false, keyword: null, how: '', text: t };

  for (let i = 0; i < list.length; i++) {
    const k = normText(list[i]);
    if (!k) continue;
    if (t === k) return { hit: true, keyword: k, how: 'exact', text: t };
    if (m !== 'contains' && t.indexOf(k) === 0) return { hit: true, keyword: k, how: 'prefix', text: t };
    if (m === 'contains' && t.indexOf(k) >= 0) return { hit: true, keyword: k, how: 'contains', text: t };
    if (m === 'auto' && boundaryContains(t, k)) return { hit: true, keyword: k, how: 'contains', text: t };
  }
  return { hit: false, keyword: null, how: '', text: t };
}

const AI_TEXT_KINDS = ['text', 'relay_text', 'hint', 'text_hint', 'kaomoji', 'unknown', 'raw'];

const AI_IMAGE_KINDS = ['photo', 'live_photo', 'video_call_photo', 'relay_live_photo'];

function isImageKind(kind) {
  return AI_IMAGE_KINDS.indexOf(String(kind == null ? '' : kind)) >= 0;
}

const DISPLAY_PREFIX = /^\[(?:转发|转发文本|提示|颜文字|文字提示|原始消息|消息\s*[-\d]*)\]\s*/;

const READABLE_KEYS = ['content', 'text', 'msg', 'desc', 'message', 'contentText'];
function isSystemJson(s) {
  const t = String(s == null ? '' : s).trim();
  if (t.length < 2 || t.charAt(0) !== '{' || t.charAt(t.length - 1) !== '}') return false;
  let o;
  try { o = JSON.parse(t); } catch (e) { return false; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  if (!Object.keys(o).length) return false;
  for (let i = 0; i < READABLE_KEYS.length; i++) {
    if (Object.prototype.hasOwnProperty.call(o, READABLE_KEYS[i])) return false;
  }
  return true;
}

function aiTextOf(parsed, described) {
  const out = pickAiText(parsed, described);
  return isSystemJson(out) ? '' : out;
}

function pickAiText(parsed, described) {
  if (!parsed || typeof parsed !== 'object') return '';
  const kind = String(parsed.kind || '');
  if (AI_TEXT_KINDS.indexOf(kind) < 0) return '';
  const inner = parsed.inner || parsed.body || {};

  const clean = (v) => String(v == null ? '' : v).replace(DISPLAY_PREFIX, '').trim();
  const pick = (v) => String(v == null ? '' : v).trim();

  const shown = clean(described);
  if (shown) return shown;

  const candidates = [
    parsed.text,
    inner.content,
    inner.text,
    inner.msg,
    inner.desc,
    inner.contentText,
    inner.message,
  ];
  for (let i = 0; i < candidates.length; i++) {
    const v = pick(candidates[i]);
    if (v) return clean(v);
  }
  if (inner.msgNewContent) {
    try {
      const nested = typeof inner.msgNewContent === 'string'
        ? JSON.parse(inner.msgNewContent) : inner.msgNewContent;
      if (nested && typeof nested === 'object') {
        const v = pick(nested.content) || pick(nested.text) || pick(nested.msg) || pick(nested.desc);
        if (v) return clean(v);
      }
    } catch (e) {  }
  }
  return clean(parsed.text);
}

function sessionKeyOf(sess) {
  if (!sess || typeof sess !== 'object') return '';
  if (sess.type === 'group' && sess.dialogId != null && sess.dialogId !== '') return 'g:' + String(sess.dialogId);
  if (sess.type === 'single' && sess.receiverId != null && sess.receiverId !== '') return 's:' + String(sess.receiverId);
  const k = String(sess.key || '');
  if (k.indexOf('single:') === 0) return 's:' + k.slice(7);
  if (k.indexOf('group:') === 0) return 'g:' + k.slice(6);
  return k;
}

function peerIdCandidates(ctx) {
  const out = [];
  const push = (v) => {
    if (v == null) return;
    const s = String(v).trim();
    if (!s || s === '0' || s === 'undefined' || s === 'null') return;
    if (out.indexOf(s) < 0) out.push(s);
  };
  push(ctx.imAccountId);
  push(ctx.dialogId);
  (Array.isArray(ctx.peers) ? ctx.peers : []).forEach((p) => push(p && p.imAccountId));
  const self = ctx.selfId == null ? '' : String(ctx.selfId).trim();
  return self ? out.filter((x) => !idEq(x, self)) : out;
}

function matchSession(sessions, ctx) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (!list.length) return null;
  const c = ctx || {};
  const chatKey = String(c.chatKey || '').trim();

  if (chatKey) {
    const hit = list.find((s) => idEq(sessionKeyOf(s), chatKey) || idEq(s && s.key || '', chatKey));
    return hit || null;
  }

  const ids = peerIdCandidates(c);
  if (!ids.length) return null;

  const dialogId = c.dialogId == null ? '' : String(c.dialogId).trim();
  if (dialogId && dialogId !== '0') {
    const group = list.find((s) => s && s.type === 'group' && idEq(s.dialogId, dialogId));
    if (group) return group;
  }
  const single = list.find((s) => s && s.type === 'single'
    && s.receiverId != null && ids.some((id) => idEq(s.receiverId, id)));
  return single || null;
}

// 表现是「AI 生成了回复但一直发送失败」。所以发消息前必须还原成 number。
function toImId(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v == null ? '' : v).trim();
  if (!/^\d+$/.test(s)) return s;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : s;
}

module.exports = {
  normText,
  splitKeywords,
  matchKeyword,
  aiTextOf,
  sessionKeyOf,
  matchSession,
  toImId,
  isImageKind,
  AI_TEXT_KINDS,
  AI_IMAGE_KINDS,
};
