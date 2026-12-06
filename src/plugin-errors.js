const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ITEMS = 300;
const MAX_MESSAGE = 1200;
const MAX_STACK = 5000;

function str(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function fingerprintOf(pluginId, message) {
  return crypto.createHash('sha256')
    .update(String(pluginId || '') + '\n' + String(message || '').replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 16);
}

function safeJson(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

class PluginErrorLog {
  constructor(file) {
    this.file = path.resolve(file);
    this.items = safeJson(this.file);
    this.saveTimer = null;
  }

  add(input) {
    const entry = input && typeof input === 'object' ? input : {};
    const at = Number(entry.at) || Date.now();
    const item = {
      id: str(entry.id, 40) || ('pe_' + Math.random().toString(36).slice(2, 12)),
      at,
      firstAt: at,
      lastAt: at,
      count: 1,
      fingerprint: str(entry.fingerprint, 32) || fingerprintOf(entry.pluginId, entry.message),
      userId: str(entry.userId, 60),
      userEmail: str(entry.userEmail, 120),
      pluginId: str(entry.pluginId, 80),
      pluginName: str(entry.pluginName, 80),
      version: str(entry.version, 30),
      event: str(entry.event, 40),
      message: str(entry.message, MAX_MESSAGE),
      stack: str(entry.stack, MAX_STACK),
    };
    if (!item.pluginId || !item.message) return null;
    const duplicate = this.items.find((old) => old
      && old.userId === item.userId
      && old.pluginId === item.pluginId
      && (old.fingerprint || fingerprintOf(old.pluginId, old.message)) === item.fingerprint
      && Math.abs(Number(old.at) - at) < 60000);
    if (duplicate) {
      duplicate.count = Number(duplicate.count || 1) + 1;
      duplicate.lastAt = Math.max(Number(duplicate.lastAt || duplicate.at || 0), at);
      if (item.stack) duplicate.stack = item.stack;
      if (item.version) duplicate.version = item.version;
      this.save();
      return Object.assign({}, duplicate, { duplicate: true });
    }
    this.items.unshift(item);
    if (this.items.length > MAX_ITEMS) this.items.length = MAX_ITEMS;
    this.save();
    return item;
  }

  list(query) {
    const q = query || {};
    const userId = str(q.userId, 60);
    const pluginId = str(q.pluginId, 80);
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 100));
    return this.items
      .filter((item) => item && (!userId || item.userId === userId) && (!pluginId || item.pluginId === pluginId))
      .slice(0, limit);
  }

  summary() {
    const users = new Set();
    const plugins = new Set();
    let today = 0;
    const since = Date.now() - 24 * 3600 * 1000;
    this.items.forEach((item) => {
      if (!item) return;
      if (item.userId) users.add(item.userId);
      if (item.pluginId) plugins.add(item.pluginId);
      if (Number(item.lastAt || item.at) >= since) today += Number(item.count || 1);
    });
    return {
      total: this.items.reduce((sum, item) => sum + Number(item && item.count || 1), 0),
      users: users.size,
      plugins: plugins.size,
      groups: this.groups({ since }).length,
      today,
      updatedAt: this.items[0] ? this.items[0].at : 0,
    };
  }

  groups(query) {
    const q = query || {};
    const since = Number(q.since) > 0 ? Number(q.since) : Date.now() - 24 * 3600 * 1000;
    const map = new Map();
    this.items.forEach((item) => {
      if (!item || Number(item.lastAt || item.at) < since) return;
      const key = item.fingerprint || fingerprintOf(item.pluginId, item.message);
      const g = map.get(key) || {
        fingerprint: key,
        pluginId: item.pluginId,
        pluginName: item.pluginName || item.pluginId,
        message: item.message,
        count: 0,
        users: new Set(),
        versions: new Set(),
        firstAt: item.firstAt || item.at,
        lastAt: item.lastAt || item.at,
        hourly: new Array(24).fill(0),
      };
      g.count += Number(item.count || 1);
      if (item.userId) g.users.add(item.userId);
      if (item.version) g.versions.add(item.version);
      g.firstAt = Math.min(g.firstAt, Number(item.firstAt || item.at));
      g.lastAt = Math.max(g.lastAt, Number(item.lastAt || item.at));
      const hour = Math.floor((Number(item.lastAt || item.at) - since) / 3600000);
      if (hour >= 0 && hour < 24) g.hourly[hour] += Number(item.count || 1);
      map.set(key, g);
    });
    return Array.from(map.values())
      .map((g) => Object.assign({}, g, {
        users: g.users.size,
        userIds: Array.from(g.users).slice(0, 20),
        versions: Array.from(g.versions),
      }))
      .sort((a, b) => b.count - a.count);
  }

  clear() {
    this.items = [];
    this.save();
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2), 'utf8');
      } catch (e) {
      }
    }, 80);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }
}

module.exports = { PluginErrorLog, MAX_ITEMS };
