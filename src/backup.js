const fs = require('fs');
const path = require('path');

const KEEP = 20;

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function sizeOf(file) {
  try { return fs.statSync(file).size; } catch (e) { return 0; }
}

class BackupManager {
  constructor(options) {
    const opts = options || {};
    this.dataDir = path.resolve(opts.dataDir || '.');
    this.backupDir = path.resolve(opts.backupDir || path.join(this.dataDir, 'backups'));
    this.log = opts.log || null;
  }

  entries() {
    const names = ['config.json', 'users.json', 'announcements.json', 'plugin-errors.json',
      'notifications.json', 'user-themes.json', 'mail-queue.json', 'smtp-pass.txt',
      'instance-secret.txt', 'store', 'plugins', 'avatars'];
    return names.filter((name) => fs.existsSync(path.join(this.dataDir, name)));
  }

  list() {
    let dirs = [];
    try { dirs = fs.readdirSync(this.backupDir); } catch (e) { return []; }
    const out = [];
    dirs.forEach((name) => {
      const manifest = path.join(this.backupDir, name, 'manifest.json');
      try {
        const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        out.push(data);
      } catch (e) {
      }
    });
    return out.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  }

  create(options) {
    const opts = options || {};
    const id = stamp() + '-' + Math.random().toString(36).slice(2, 6);
    const dir = path.join(this.backupDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const files = [];
    this.entries().forEach((name) => {
      const src = path.join(this.dataDir, name);
      const dest = path.join(dir, name);
      fs.cpSync(src, dest, { recursive: true, force: true });
      files.push({ name, size: dirSize(dest) });
    });
    const manifest = {
      id,
      label: String(opts.label || '手动备份').slice(0, 80),
      reason: String(opts.reason || 'manual').slice(0, 40),
      createdAt: Date.now(),
      files,
      size: dirSize(dir),
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    this.prune();
    if (this.log) this.log.info('backup', '已创建备份 ' + id + '（' + manifest.files.length + ' 项）');
    return manifest;
  }

  restore(id, confirm) {
    const target = this.list().find((item) => item.id === String(id));
    if (!target) throw new Error('备份不存在');
    if (String(confirm || '') !== target.id) throw new Error('恢复确认值不正确');
    const safety = this.create({ label: '恢复前自动快照', reason: 'pre-restore' });
    const dir = path.join(this.backupDir, target.id);
    let restored = 0;
    (target.files || []).forEach((entry) => {
      const src = path.join(dir, entry.name);
      const dest = path.join(this.dataDir, entry.name);
      if (!fs.existsSync(src)) return;
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true, force: true });
      restored += 1;
    });
    if (this.log) this.log.warn('backup', '已从 ' + target.id + ' 恢复 ' + restored + ' 项，恢复前快照 ' + safety.id);
    return { restored, safety: safety.id };
  }

  remove(id) {
    const target = this.list().find((item) => item.id === String(id));
    if (!target) throw new Error('备份不存在');
    fs.rmSync(path.join(this.backupDir, target.id), { recursive: true, force: true });
    return true;
  }

  prune() {
    const list = this.list();
    list.slice(KEEP).forEach((item) => {
      try { fs.rmSync(path.join(this.backupDir, item.id), { recursive: true, force: true }); } catch (e) {}
    });
  }
}

function dirSize(dir) {
  let total = 0;
  try {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += dirSize(full);
      else total += sizeOf(full);
    });
  } catch (e) {
  }
  return total;
}

module.exports = { BackupManager };
