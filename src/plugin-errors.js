const fs = require('fs');
const path = require('path');

const MAX_ITEMS = 300;
const MAX_MESSAGE = 1200;
const MAX_STACK = 5000;

function str(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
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
      && old.message === item.message
      && Math.abs(Number(old.at) - at) < 60000);
    if (duplicate) return duplicate;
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
    this.items.forEach((item) => {
      if (!item) return;
      if (item.userId) users.add(item.userId);
      if (item.pluginId) plugins.add(item.pluginId);
    });
    return {
      total: this.items.length,
      users: users.size,
      plugins: plugins.size,
      updatedAt: this.items[0] ? this.items[0].at : 0,
    };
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
