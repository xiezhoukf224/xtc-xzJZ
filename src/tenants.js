const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const log = require('./logger');

const BASE_DIR = path.join(os.homedir(), '.watch-parent-cli', 'tenants');
const PORT_BASE = Number(process.env.JZ_TENANT_PORT_BASE || 9100);
const IDLE_MS = Number(process.env.JZ_TENANT_IDLE_MIN || 60) * 60000;

const tenants = new Map(); // userId -> { port, token, proc, startedAt, lastUsed }
let idleSweep = null;

function tenantHome(userId) {
  return path.join(BASE_DIR, String(userId));
}

function pickPort() {
  const used = new Set([...tenants.values()].map((t) => t.port));
  let port = PORT_BASE;
  while (used.has(port)) port += 1;
  return port;
}

// 预置一个最小配置：端口 + 访问令牌。租户自己再往里填家长账号。
function seedConfig(home, port, token) {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { cfg = {}; }
  cfg.webui = Object.assign({ port: 8787, host: '127.0.0.1', token: '' }, cfg.webui || {});
  cfg.webui.port = port;
  cfg.webui.host = '127.0.0.1';
  if (!cfg.webui.token) cfg.webui.token = token;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
  return cfg.webui.token;
}

function waitPort(port, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  return new Promise((resolve) => {
    const attempt = () => {
      const sock = net.connect({ host: '127.0.0.1', port });
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function startIdleSweep() {
  if (idleSweep) return;
  idleSweep = setInterval(() => {
    const now = Date.now();
    for (const [id, t] of tenants) {
      if (now - t.lastUsed > IDLE_MS) {
        log.info('tenant', '空闲回收 user=' + id);
        stop(id);
      }
    }
  }, 10 * 60000);
  if (idleSweep.unref) idleSweep.unref();
}

async function ensure(userId, opts) {
  const id = String(userId);
  const o = opts || {};
  const cur = tenants.get(id);
  if (cur && cur.proc && cur.proc.exitCode === null) {
    cur.lastUsed = Date.now();
    return cur;
  }
  const port = pickPort();
  const token = 'jz_' + crypto.randomBytes(16).toString('hex');
  const home = tenantHome(id);
  const finalToken = seedConfig(home, port, token);
  const bin = path.join(__dirname, '..', 'bin', 'webui.js');
  const platformUrl = String(o.platformUrl || process.env.JZ_PLATFORM_URL || '').trim();
  const proc = spawn(process.execPath, [bin, '--host', '127.0.0.1', '--port', String(port)], {
    env: Object.assign({}, process.env, {
      WATCH_HOME: home,
      WP_LOG: process.env.WP_LOG || 'warn',
      JZ_TENANT_USER: id,
      ...(platformUrl ? { JZ_PLATFORM_URL: platformUrl } : {}),
    }),
    stdio: 'ignore',
    windowsHide: true,
  });
  const rec = { port, token: finalToken, proc, startedAt: Date.now(), lastUsed: Date.now() };
  tenants.set(id, rec);
  proc.on('exit', (code) => {
    const now = tenants.get(id);
    if (now && now.proc === proc) tenants.delete(id);
    log.info('tenant', '实例退出 user=' + id + ' code=' + code);
  });
  proc.on('error', (err) => log.warn('tenant', '实例启动失败 user=' + id + ': ' + err.message));
  log.info('tenant', '已拉起实例 user=' + id + ' port=' + port);
  await waitPort(port, 20000);
  startIdleSweep();
  return rec;
}

function get(userId) {
  const rec = tenants.get(String(userId));
  return rec && rec.proc && rec.proc.exitCode === null ? rec : null;
}

function stop(userId) {
  const rec = tenants.get(String(userId));
  if (!rec) return;
  try { rec.proc.kill(); } catch (e) {  }
  tenants.delete(String(userId));
}

function stopAll() {
  for (const id of [...tenants.keys()]) stop(id);
}

function status() {
  return [...tenants.entries()].map(([id, t]) => ({
    userId: id,
    port: t.port,
    startedAt: t.startedAt,
    lastUsed: t.lastUsed,
    alive: !!t.proc && t.proc.exitCode === null,
  }));
}

function removeHome(userId) {
  try { fs.rmSync(tenantHome(userId), { recursive: true, force: true }); } catch (e) {  }
}

module.exports = { ensure, get, stop, stopAll, status, tenantHome, startIdleSweep, removeHome };
