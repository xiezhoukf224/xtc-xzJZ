'use strict';

const { fmtDuration } = require('./bilibili');

const MAX_RESULTS = 10;
const SEARCH_TTL = 30 * 60 * 1000;

const HELP = [
  'B 站点播用法：',
  '/搜索 关键词 —— 找视频，回前 10 条并标上序号（默认回一张带封面的图；/点歌 也行，不带斜杠也行）',
  '/播放 序号 —— 把上一条搜索结果里的第 N 条发过来（单聊里直接回个数字也行）',
  '/评论 —— 把刚点播的那个视频的评论区画成长图发过来（/评论 序号 也行）',
  '例：先发「/搜索 小猪佩奇」，再发「/播放 2」',
].join('\n');

const OUT_OF_SCOPE = '这条会话没开点播。去「我的 → B 站点播」把本会话也勾上'
  + '（单聊和家庭群是两个会话，要各勾一次），再发一次。';

function parseCommand(text) {
  const raw = String(text || '').trim().replace(/^／/, '/');
  if (!raw) return null;
  const slash = raw.charAt(0) === '/';
  const body = slash ? raw.slice(1) : raw;

  if (slash) {
    let m = body.match(/^(?:搜索|搜|点歌|search|s)(?:[\s:：]+([\s\S]*))?$/i);
    if (m) return { kind: 'search', arg: String(m[1] || '').trim() };
    m = body.match(/^(?:播放|点播|play|p)(?:[\s:：]+([\s\S]*))?$/i);
    if (m) return { kind: 'play', arg: String(m[1] || '').trim() };
    m = body.match(/^(?:评论|评论区|comment|cmt)(?:[\s:：]+([\s\S]*))?$/i);
    if (m) return { kind: 'comments', arg: String(m[1] || '').trim() };
    if (/^(?:b站|bili|点播帮助|help)$/i.test(body)) return { kind: 'help' };
    return null;
  }

  // 不带斜杠：必须「词 + 空格 + 参数」，播放还要参数是数字
  let m = body.match(/^(?:搜索|搜|点歌)[\s:：]+([\s\S]+)$/);
  if (m) return { kind: 'search', arg: m[1].trim() };
  m = body.match(/^(?:播放|点播)[\s:：]+(\d+)[\s\S]*$/);
  if (m) return { kind: 'play', arg: m[1] };
  return null;
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function formatList(keyword, list) {
  const arr = Array.isArray(list) ? list : [];
  const head = '[点播]「' + clip(keyword, 20) + '」找到 ' + arr.length + ' 条，回复 /播放 序号 观看';
  const lines = arr.map((x) => x.index + '. ' + clip(x.title, 30)
    + ' · ' + (clip(x.author, 12) || '未知') + ' · ' + fmtDuration(x.duration));
  return head + '\n' + lines.join('\n');
}

function todayKey(now) {
  const d = now instanceof Date ? now : new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// store 是 Map<watchId, { day, n }>，跨天时直接把计数重置成 1
function takeQuota(store, wid, limit, now) {
  const cap = Number(limit) || 0;
  if (!cap) return true;
  const day = todayKey(now);
  const cur = store.get(String(wid));
  const n = (cur && cur.day === day) ? Number(cur.n) || 0 : 0;
  if (n >= cap) return false;
  store.set(String(wid), { day, n: n + 1 });
  return true;
}

function refundQuota(store, wid, now) {
  const day = todayKey(now);
  const cur = store.get(String(wid));
  if (!cur || cur.day !== day) return false;
  const n = Math.max(0, (Number(cur.n) || 0) - 1);
  store.set(String(wid), { day, n });
  return true;
}

module.exports = {
  MAX_RESULTS, SEARCH_TTL, HELP, OUT_OF_SCOPE,
  parseCommand, clip, formatList, todayKey, takeQuota, refundQuota,
};
