'use strict';

let timer = null;

function schedule(jz) {
  if (timer) jz.timers.clear(timer);
  const at = String(jz.config.get('time') || '08:00');
  if (!/^\d{1,2}:\d{2}$/.test(at)) {
    jz.log.warn('发送时间「' + at + '」格式不对，跳过定时任务（要像 08:00 这样）');
    timer = null;
    return;
  }
  timer = jz.timers.daily(at, async () => {
    const r = await sendDaily(jz);
    jz.log.info('定时日报：' + (r.ok ? '已发送' : '跳过（' + r.error + '）'));
  });
  jz.log.info('定时任务已排好：每天 ' + at);
}

async function pickTarget(jz) {
  const saved = String(jz.store.get('targetKey', '') || '');
  const targets = await jz.chat.targets();
  if (saved && targets.some((t) => t.key === saved)) return saved;
  const first = targets.find((t) => t.type === 'single') || targets[0];
  return first ? first.key : '';
}

function fmtBattery(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return '电量未知';
  return '电量 ' + Math.round(n) + '%';
}

function fmtTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || !n) return '';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  const p = (x) => String(x).padStart(2, '0');
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function sendDaily(jz, key) {
  const target = key || (await pickTarget(jz));
  if (!target) return { ok: false, error: '还没有可用的会话，先在管理界面里选一个' };

  const watches = await jz.watches.list();
  if (!watches.length) return { ok: false, error: '没有已绑定的手表' };

  const wantBattery = jz.config.get('includeBattery') !== false;
  const wantLoc = jz.config.get('includeLocation') !== false;

  const lines = [];
  for (const w of watches) {
    const bits = [];
    if (wantBattery) bits.push(fmtBattery(w.battery));
    bits.push(w.online === false ? '离线' : '在线');

    if (wantLoc) {
      try {
        const loc = await jz.watches.location(w.watchId);
        if (loc && loc.address) {
          bits.push(loc.address + (loc.time ? '（' + fmtTime(loc.time) + '）' : ''));
        } else {
          bits.push('暂无定位');
        }
      } catch (e) {
        bits.push('定位获取失败');
      }
    }
    lines.push('· ' + (w.name || w.watchId) + '：' + bits.join(' · '));
  }

  const text = (String(jz.config.get('prefix') || '今天的日报来了')).trim() + '\n' + lines.join('\n');
  await jz.chat.send({ key: target, kind: 'text', text });
  return { ok: true, key: target, text };
}

async function snapshot(jz) {
  const [watches, targets] = await Promise.all([
    jz.watches.list().catch(() => []),
    jz.chat.targets().catch(() => []),
  ]);
  return {
    watches: watches.map((w) => ({
      watchId: String(w.watchId),
      name: w.name || '',
      model: w.model || '',
      battery: w.battery == null ? null : Number(w.battery),
      online: w.online !== false,
      lastLocation: w.lastLocation || null,
    })),
    targets: targets.map((t) => ({ key: t.key, type: t.type, name: t.name, sub: t.sub || '' })),
    config: jz.config.all(),
    targetKey: String(jz.store.get('targetKey', '') || ''),
    lastSentAt: Number(jz.store.get('lastSentAt', 0)) || 0,
    lastText: String(jz.store.get('lastText', '') || ''),
  };
}

module.exports = {
  async onLoad(jz) {
    schedule(jz);
    jz.log.info('已启动，版本 ' + jz.info().version);
  },

  onConfig(jz) {
    schedule(jz);
  },

  async onMessage(jz, msg) {
    const text = String(msg.text || '').trim();
    if (!/^\/?(手表)?日报$/.test(text)) return;
    const r = await sendDaily(jz, msg.key);
    if (r.ok) {
      jz.store.set('lastSentAt', Date.now());
      jz.store.set('lastText', r.text);
    } else {
      jz.log.warn('孩子要日报没发出去：' + r.error);
    }
  },

  async onRequest(jz, req) {
    const p = req.path.replace(/^\/+/, '');

    if (req.method === 'GET' && (p === '' || p === 'status')) {
      return snapshot(jz);
    }

    if (req.method === 'POST' && p === 'send') {
      const r = await sendDaily(jz);
      if (r.ok) {
        jz.store.set('lastSentAt', Date.now());
        jz.store.set('lastText', r.text);
      }
      return Object.assign({ ok: r.ok, error: r.error || '' }, await snapshot(jz));
    }

    if (req.method === 'POST' && p === 'save') {
      const body = req.body || {};
      const patch = {};
      ['time', 'prefix', 'includeBattery', 'includeLocation'].forEach((k) => {
        if (body[k] !== undefined) patch[k] = body[k];
      });
      if (Object.keys(patch).length) {
        Object.keys(patch).forEach((k) => jz.config.set(k, patch[k]));
      }
      if (body.targetKey !== undefined) jz.store.set('targetKey', String(body.targetKey || ''));
      schedule(jz);
      return { ok: true, config: jz.config.all(), targetKey: String(jz.store.get('targetKey', '') || '') };
    }

    throw new Error('没有这个接口: ' + req.method + ' /' + p);
  },

  onUnload(jz) {
    if (timer) jz.timers.clear(timer);
    timer = null;
  },
};
