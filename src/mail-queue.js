const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ITEMS = 100;
const MAX_ATTEMPTS = 5;

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

class MailQueue {
  constructor(file) {
    this.file = path.resolve(file);
    this.items = readJson(this.file);
    this.timer = null;
  }

  add(payload, error) {
    const item = payload && typeof payload === 'object' ? payload : {};
    if (!String(item.to || '').trim()) return null;
    const entry = {
      id: 'mq_' + crypto.randomBytes(8).toString('hex'),
      to: String(item.to).trim().slice(0, 200),
      subject: String(item.subject || '').slice(0, 300),
      text: String(item.text || '').slice(0, 20000),
      attempts: 0,
      nextAt: Date.now(),
      lastError: String(error && error.message || error || '').slice(0, 500),
      createdAt: Date.now(),
    };
    this.items.unshift(entry);
    if (this.items.length > MAX_ITEMS) this.items.length = MAX_ITEMS;
    this.persist();
    return entry;
  }

  list(limit) {
    return this.items.slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  }

  async run(sendMail) {
    if (this.running) return { skipped: true };
    this.running = true;
    let sent = 0;
    let failed = 0;
    try {
      const due = this.items.filter((item) => item && Number(item.nextAt || 0) <= Date.now());
      for (const item of due) {
        try {
          await sendMail({ to: item.to, subject: item.subject, text: item.text });
          this.items = this.items.filter((x) => x.id !== item.id);
          sent += 1;
        } catch (e) {
          item.attempts = Number(item.attempts || 0) + 1;
          item.lastError = String(e && e.message || e || '').slice(0, 500);
          item.nextAt = Date.now() + Math.min(3600000, 60000 * Math.pow(2, item.attempts));
          if (item.attempts >= MAX_ATTEMPTS) {
            this.items = this.items.filter((x) => x.id !== item.id);
          }
          failed += 1;
        }
      }
      if (due.length) this.persist();
      return { sent, failed, pending: this.items.length };
    } finally {
      this.running = false;
    }
  }

  start(sendMail, intervalMs) {
    this.stop();
    const tick = () => { this.run(sendMail).catch(() => {}); };
    this.timer = setInterval(tick, Math.max(30000, Number(intervalMs) || 60000));
    if (this.timer.unref) this.timer.unref();
    const warm = setTimeout(tick, 3000);
    if (warm.unref) warm.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { MailQueue, MAX_ATTEMPTS };
