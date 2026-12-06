'use strict';

function batteryValue(value) {
  if (typeof value === 'string') {
    if (!/^\s*\d+(?:\.\d+)?\s*$/.test(value)) return null;
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

// 时间必须由调用者明确标注为设备采样时间或本机接收时间，不能混作一谈。
function timestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function candidate(value, source, at, timeKind) {
  const battery = batteryValue(value);
  if (battery === null) return null;
  const time = timestamp(at);
  const kind = time && (timeKind === 'observed' || timeKind === 'received') ? timeKind : null;
  return { battery, batterySource: source, batteryAt: kind ? time : null, batteryTimeKind: kind };
}

function selectBattery({ apiValue, apiAt, apiTimeKind, pushValue, pushAt, pushTimeKind } = {}) {
  const api = candidate(apiValue, 'api', apiAt, apiTimeKind);
  const push = candidate(pushValue, 'push', pushAt, pushTimeKind);
  if (!api) return push || { battery: null, batterySource: null, batteryAt: null, batteryTimeKind: null };
  if (!push) return api;
  if (api.batteryTimeKind === 'observed' && push.batteryTimeKind === 'observed' && push.batteryAt > api.batteryAt) return push;
  return api;
}

function selectOnline(online, watchOnline) {
  const values = [online, watchOnline].filter((v) => typeof v === 'boolean');
  if (!values.length || (values.includes(true) && values.includes(false))) return null;
  return values[0];
}

module.exports = { batteryValue, selectBattery, selectOnline };
