#!/usr/bin/env node
// 所以这里在 port+1 上单独起一个小 HTTP 服务，只认 token 的 POST /__exit。
'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const PORT = Number(arg('port', process.env.JZ_PORT || 8788)) || 8788;
const HOST = arg('host', '127.0.0.1');
const EXIT_TOKEN = process.env.JZ_EXIT_TOKEN || crypto.randomBytes(16).toString('hex');

const ERR_FILE = path.join(ROOT, 'daemon-error.log');
const READY_FILE = path.join(ROOT, 'daemon-ready.json');

function recordErr(kind, e) {
  try {
    const detail = e && e.stack ? e.stack : String(e);
    fs.appendFileSync(ERR_FILE, `[${new Date().toISOString()}] ${kind}: ${detail}\n`);
  } catch (_) {  }
}

process.on('uncaughtException', (e) => { recordErr('uncaughtException', e); process.exit(1); });
process.on('unhandledRejection', (e) => { recordErr('unhandledRejection', e); });

(async () => {
  let srv;
  try {
    // 每次启动先清掉上一轮的痕迹，否则 App 可能读到过期的 ready/error
    try { fs.unlinkSync(ERR_FILE); } catch (_) {}
    try { fs.unlinkSync(READY_FILE); } catch (_) {}

    const device = require('../src/device');
    const { startWebUI } = require('../src/webui');

    // 必须先 ensureIdentity 再起 WebUI：
    const cfg = device.ensureIdentity(device.load());
    cfg.webui = Object.assign({}, cfg.webui, { port: PORT, host: HOST });
    device.save(cfg);

    srv = await startWebUI({ cfg, port: PORT, host: HOST });

    fs.writeFileSync(READY_FILE, JSON.stringify({
      ok: true,
      port: PORT,
      url: srv.url,
      // WebView 要用它换登录态：/?token=<token>
      token: srv.token,
      exitPort: PORT + 1,
      exitToken: EXIT_TOKEN,
      at: Date.now(),
    }));
    console.log('[daemon] WebUI 已就绪 ' + srv.url);
  } catch (e) {
    recordErr('startup', e);
    process.exit(1);
  }

  const exitSrv = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/__exit') {
      res.writeHead(404);
      return res.end();
    }
    if (req.headers['x-jz-token'] !== EXIT_TOKEN) {
      res.writeHead(403);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    setTimeout(async () => {
      try { await srv.close(); } catch (_) {}
      process.exit(0);
    }, 80);
  });
  exitSrv.on('error', (e) => recordErr('exit-server', e));
  exitSrv.listen(PORT + 1, '127.0.0.1', () => {
    console.log('[daemon] 退出端点 127.0.0.1:' + (PORT + 1));
  });
})();
