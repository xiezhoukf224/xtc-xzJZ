const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ITEMS = 500;
const MAX_PER_USER = 100;

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

class NotificationStore {
  constructor(file) {
    this.file = path.resolve(file);
    this.data = readJson(this.file);
    if (!Array.isArray(this.data.items)) this.data.items = [];
    if (!this.data.settings || typeof this.data.settings !== 'object') this.data.settings = {};
  }

  add(userId, input) {
    const uid = String(userId || '');
    if (!uid) return null;
    const entry = input && typeof input === 'object' ? input : {};
    const key = text(entry.key, 120);
    if (key) {
      const duplicate = this.data.items.find((item) => item
        && item.userId === uid
        && item.key === key
        && Date.now() - Number(item.at) < 3600000);
      if (duplicate) return Object.assign({}, duplicate, { duplicate: true });
    }
    const item = {
      id: 'nt_' + crypto.randomBytes(8).toString('hex'),
      userId: uid,
      type: text(entry.type, 30) || 'system',
      title: text(entry.title, 120) || '通知',
      body: text(entry.body, 1000),
      url: text(entry.url, 300),
      key,
      at: Date.now(),
      readAt: 0,
    };
    this.data.items.unshift(item);
    const mine = this.data.items.filter((x) => x && x.userId === uid);
    if (mine.length > MAX_PER_USER) {
      const remove = new Set(mine.slice(MAX_PER_USER).map((x) => x.id));
      this.data.items = this.data.items.filter((x) => !remove.has(x.id));
    }
    if (this.data.items.length > MAX_ITEMS) this.data.items.length = MAX_ITEMS;
    this.persist();
    return item;
  }

  list(userId, limit) {
    const uid = String(userId || '');
    const max = Math.max(1, Math.min(100, Number(limit) || 30));
    const items = this.data.items.filter((item) => item && item.userId === uid).slice(0, max);
    return {
      items,
      unread: this.data.items.filter((item) => item && item.userId === uid && !item.readAt).length,
    };
  }

  read(userId, id, all) {
    const uid = String(userId || '');
    let changed = 0;
    this.data.items.forEach((item) => {
      if (!item || item.userId !== uid || item.readAt) return;
      if (!all && item.id !== String(id || '')) return;
      item.readAt = Date.now();
      changed += 1;
    });
    if (changed) this.persist();
    return changed;
  }

  settings(userId) {
    const value = this.data.settings[String(userId || '')] || {};
    return {
      webhookUrl: text(value.webhookUrl, 500),
      onebotKey: text(value.onebotKey, 160),
    };
  }

  saveSettings(userId, input) {
    const uid = String(userId || '');
    if (!uid) throw new Error('未登录');
    const value = input && typeof input === 'object' ? input : {};
    const webhookUrl = text(value.webhookUrl, 500);
    if (webhookUrl && !/^https?:\/\//i.test(webhookUrl)) throw new Error('Webhook 地址必须以 http:// 或 https:// 开头');
    const settings = {
      webhookUrl,
      onebotKey: text(value.onebotKey, 160),
    };
    this.data.settings[uid] = settings;
    this.persist();
    return settings;
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { NotificationStore };
