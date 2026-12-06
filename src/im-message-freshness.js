'use strict';

const MAX_AGE_MS = 10 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;

function timestampMs(value) {
  if (!Number.isSafeInteger(value)) return null;
  if (value >= 1_000_000_000 && value <= 9_999_999_999) return value * 1000;
  if (value >= 1_000_000_000_000 && value <= 9_999_999_999_999) return value;
  return null;
}

function allowMessageSideEffects(message, now) {
  if (!message || (message.source !== 'push' && message.source !== 'sync')) return false;
  if (!Number.isSafeInteger(now) || now <= 0) return false;
  const value = message.createTime;
  if (value === undefined || value === null || value === 0) return message.source === 'push';
  const time = timestampMs(value);
  if (time === null) return false;
  return time >= now - MAX_AGE_MS && time <= now + MAX_FUTURE_SKEW_MS;
}

module.exports = { allowMessageSideEffects, MAX_AGE_MS, MAX_FUTURE_SKEW_MS };
