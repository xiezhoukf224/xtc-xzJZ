// 数据存在 ~/.watch-parent-cli/users.json，密码用 scrypt 加盐哈希
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const log = require('./logger');

const DIR = path.join(os.homedir(), '.watch-parent-cli');
const FILE = path.join(DIR, 'users.json');
const AVATAR_DIR = path.join(DIR, 'avatars');
const SUPER_EMAIL = '3276987565@qq.com';
const NICKNAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_.\-· ]{2,20}$/;

let cache = null;

function roleOf(u) {
  if (!u) return 'user';
  if (String(u.email || '').toLowerCase() === SUPER_EMAIL) return 'super';
  if (u.role === 'super' || u.role === 'admin' || u.owner) return u.role === 'super' ? 'super' : 'admin';
  return 'user';
}

function defaultNickname(email) {
  const base = String(email || '').split('@')[0].replace(/[^\u4e00-\u9fa5A-Za-z0-9_.\-]/g, '').slice(0, 16);
  return (base.length >= 2 ? base : '用户' + String(email || '').slice(0, 2)) || '用户';
}

function normalizeUser(u) {
  if (!u || typeof u !== 'object') return u;
  u.email = String(u.email || '').trim().toLowerCase();
  const role = roleOf(u);
  u.role = role;
  u.owner = role !== 'user';
  if (role === 'super') u.banned = false;
  if (!u.nickname) u.nickname = defaultNickname(u.email);
  u.nickname = String(u.nickname || '').trim().slice(0, 20);
  u.avatar = String(u.avatar || '');
  u.avatarVersion = Number(u.avatarVersion || 0) || 0;
  return u;
}

function load() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = Array.isArray(raw) ? raw.map(normalizeUser) : [];
  } catch (e) {
    cache = [];
  }
  return cache;
}

function save(list) {
  fs.mkdirSync(DIR, { recursive: true });
  cache = list.map(normalizeUser);
  fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32).toString('hex');
  return { salt: s, hash };
}

function verifyPassword(user, password) {
  if (!user || !user.salt || !user.hash) return false;
  const hash = crypto.scryptSync(String(password), user.salt, 32).toString('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'));
  } catch (e) {
    return false;
  }
}

function publicUser(u) {
  const role = roleOf(u);
  return {
    id: u.id,
    email: u.email,
    qq: u.qq || '',
    nickname: u.nickname || defaultNickname(u.email),
    avatarUrl: u.avatar ? '/api/user/avatar/' + encodeURIComponent(u.id) + '?v=' + (u.avatarVersion || u.avatar) : '',
    role,
    roleLabel: role === 'super' ? '超管' : role === 'admin' ? '管理员' : '',
    banned: !!u.banned,
    owner: role !== 'user',
    hasSecret: !!u.token,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || 0,
  };
}

function validateNickname(nickname) {
  const s = String(nickname || '').trim();
  if (s.length < 2 || s.length > 20) throw new Error('昵称需要 2–20 个字');
  if (!NICKNAME_RE.test(s)) throw new Error('昵称只能使用中文、字母、数字、空格、点、下划线、短横线');
  if (/管理员|超管|官方|系统/.test(s)) throw new Error('昵称不能包含“管理员 / 超管 / 官方 / 系统”等冒充词');
  return s;
}

function nicknameTaken(nickname, exceptId) {
  const key = String(nickname || '').trim().toLowerCase();
  return load().some((u) => String(u.id) !== String(exceptId || '') && String(u.nickname || '').toLowerCase() === key);
}

function uniqueNickname(base, exceptId) {
  const clean = String(base || '').trim().slice(0, 20) || '用户';
  if (!nicknameTaken(clean, exceptId)) return clean;
  for (let i = 2; i < 10000; i += 1) {
    const suffix = '·' + i;
    const next = clean.slice(0, 20 - suffix.length) + suffix;
    if (!nicknameTaken(next, exceptId)) return next;
  }
  return clean.slice(0, 14) + '·' + crypto.randomBytes(2).toString('hex');
}

function setNickname(user, nickname) {
  const value = validateNickname(nickname);
  if (nicknameTaken(value, user.id)) throw new Error('这个昵称已经被用了，换一个');
  const updated = update(Object.assign({}, user, { nickname: value }));
  return updated;
}

function avatarFile(user) {
  if (!user || !user.avatar) return '';
  const ext = user.avatar === 'png' ? '.png' : user.avatar === 'jpg' ? '.jpg' : '';
  if (!ext) return '';
  return path.join(AVATAR_DIR, String(user.id) + ext);
}

function setAvatar(user, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('没有收到图片');
  if (buf.length > 2 * 1024 * 1024) throw new Error('头像不能超过 2MB');
  let ext = '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ext = 'png';
  else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = 'jpg';
  else throw new Error('头像只支持 JPG / PNG');
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  const old = avatarFile(user);
  if (old && fs.existsSync(old)) { try { fs.unlinkSync(old); } catch (e) {  } }
  const next = path.join(AVATAR_DIR, String(user.id) + '.' + ext);
  fs.writeFileSync(next, buf);
  return update(Object.assign({}, user, { avatar: ext, avatarVersion: Date.now() }));
}

function clearAvatar(user) {
  const old = avatarFile(user);
  if (old && fs.existsSync(old)) { try { fs.unlinkSync(old); } catch (e) {  } }
  return update(Object.assign({}, user, { avatar: '', avatarVersion: Date.now() }));
}

function create({ email, password, qq }) {
  const list = load();
  const e = String(email).trim().toLowerCase();
  if (list.some((u) => String(u.email).toLowerCase() === e)) throw new Error('这个邮箱已经注册过了');
  const { salt, hash } = hashPassword(password);
  const role = e === SUPER_EMAIL ? 'super' : 'user';
  const user = normalizeUser({
    id: crypto.randomBytes(8).toString('hex'),
    email: e,
    qq: String(qq || '').trim().slice(0, 32),
    nickname: uniqueNickname(defaultNickname(e)),
    avatar: '',
    avatarVersion: 0,
    salt,
    hash,
    token: '',
    role,
    banned: false,
    owner: role !== 'user',
    createdAt: Date.now(),
    lastLoginAt: 0,
  });
  list.push(user);
  save(list);
  return user;
}

function update(user) {
  const list = load();
  const idx = list.findIndex((u) => String(u.id) === String(user.id));
  if (idx < 0) throw new Error('用户不存在');
  if (String(user.email || '').toLowerCase() === SUPER_EMAIL) {
    user.role = 'super';
    user.owner = true;
    user.banned = false;
  } else if (user.role === 'super') {
    user.role = 'admin';
    user.owner = true;
  }
  list[idx] = normalizeUser(Object.assign({}, list[idx], user));
  save(list);
  return list[idx];
}

function remove(id) {
  const list = load();
  const user = list.find((u) => String(u.id) === String(id));
  if (user && roleOf(user) === 'super') throw new Error('超级管理员账号不能删除');
  save(list.filter((u) => String(u.id) !== String(id)));
}

function findByEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return load().find((u) => String(u.email).toLowerCase() === e) || null;
}

function findById(id) {
  return load().find((u) => String(u.id) === String(id)) || null;
}

const codes = new Map();
const CODE_TTL = 10 * 60 * 1000;

function issueCode(email) {
  const e = String(email || '').trim().toLowerCase();
  const prev = codes.get(e);
  if (prev && Date.now() - prev.sentAt < 60 * 1000) {
    const wait = Math.ceil((60 * 1000 - (Date.now() - prev.sentAt)) / 1000);
    throw new Error(`发送太频繁，${wait} 秒后再试`);
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  codes.set(e, { code, at: Date.now() + CODE_TTL, tries: 0, sentAt: Date.now() });
  return code;
}

function checkCode(email, code) {
  const e = String(email || '').trim().toLowerCase();
  const rec = codes.get(e);
  if (!rec) throw new Error('请先获取验证码');
  if (rec.at < Date.now()) { codes.delete(e); throw new Error('验证码已过期，请重新获取'); }
  if (rec.tries >= 5) { codes.delete(e); throw new Error('错误次数过多，请重新获取验证码'); }
  if (String(code).trim() !== rec.code) { rec.tries += 1; throw new Error('验证码不正确（请用最新一封邮件里的 6 位数字，旧验证码会失效）'); }
  codes.delete(e);
  return true;
}

function smtpConfigured() {
  return !!(process.env.JZ_SMTP_HOST && process.env.JZ_SMTP_USER && process.env.JZ_SMTP_PASS);
}

function smtpSend({ to, subject, text }) {
  const host = process.env.JZ_SMTP_HOST;
  const port = Number(process.env.JZ_SMTP_PORT || 465);
  const user = process.env.JZ_SMTP_USER;
  const pass = process.env.JZ_SMTP_PASS;
  const from = process.env.JZ_SMTP_FROM || user;
  const implicit = port !== 587;

  return new Promise((resolve, reject) => {
    let socket = implicit ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '';
    const lines = [];
    const waiting = [];

    function onData(chunk) {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (/^\d{3}-/.test(line)) continue;
        const m = /^(\d{3})/.exec(line);
        if (!m) continue;
        const item = { code: Number(m[1]), line };
        const p = waiting.shift();
        if (p) p(item); else lines.push(item);
      }
    }

    function attach(s) {
      s.on('data', onData);
      s.setTimeout(15000, () => {
        const p = waiting.shift();
        if (p) p({ code: 0, line: 'SMTP 连接超时' });
        reject(new Error('SMTP 连接超时（15 秒没有响应）'));
        try { s.destroy(); } catch (e) {  }
      });
      s.on('error', (err) => {
        const p = waiting.shift();
        if (p) p({ code: 0, line: String(err && err.message || err) });
        reject(err);
      });
    }

    const read = () => (lines.length ? Promise.resolve(lines.shift())
      : new Promise((res) => waiting.push(res)));

    const write = (line) => new Promise((res) => socket.write(line + '\r\n', () => res()));

    attach(socket);

    (async () => {
      try {
        await read();
        await write('EHLO jzclient');
        await read();
        if (!implicit) {
          await write('STARTTLS');
          await read();
          socket = tls.connect({ socket, servername: host });
          attach(socket);
          await write('EHLO jzclient');
          await read();
        }
        await write('AUTH LOGIN');
        await read();
        await write(Buffer.from(user).toString('base64'));
        await read();
        await write(Buffer.from(pass).toString('base64'));
        const auth = await read();
        if (auth.code !== 235) throw new Error('SMTP 认证失败（检查账号/授权码）: ' + auth.line);
        await write(`MAIL FROM:<${from}>`);
        const mailFrom = await read();
        if (mailFrom.code !== 250) throw new Error('SMTP 发件人被拒绝: ' + mailFrom.line);
        await write(`RCPT TO:<${to}>`);
        const rcpt = await read();
        if (rcpt.code !== 250 && rcpt.code !== 251) throw new Error('SMTP 收件人被拒绝: ' + rcpt.line);
        await write('DATA');
        const data = await read();
        if (data.code !== 354) throw new Error('SMTP 无法开始投递: ' + data.line);
        const body = [
          `From: ${from}`,
          `To: ${to}`,
          `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=UTF-8',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
          '.',
        ].join('\r\n');
        await write(body);
        const done = await read();
        if (done.code !== 250) throw new Error('SMTP 投递失败: ' + done.line);
        await write('QUIT');
        try { socket.end(); } catch (e) {  }
        resolve(true);
      } catch (e) {
        try { socket.destroy(); } catch (err) {  }
        reject(e);
      }
    })();
  });
}

async function sendMail({ to, subject, text }) {
  if (!smtpConfigured()) {
    throw new Error('邮箱服务还没配置：请设置 JZ_SMTP_HOST / JZ_SMTP_USER / JZ_SMTP_PASS 环境变量');
  }
  const email = String(to || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('收件邮箱格式不对');
  const mailSubject = String(subject || '').trim();
  if (!mailSubject) throw new Error('邮件标题不能为空');
  await smtpSend({ to: email, subject: mailSubject, text: String(text || '') });
  log.info('account', '邮件已发送: ' + email);
}

async function sendCodeMail(email, code) {
  if (!smtpConfigured()) {
    throw new Error('邮箱服务还没配置：请设置 JZ_SMTP_HOST / JZ_SMTP_USER / JZ_SMTP_PASS 环境变量');
  }
  const d = new Date();
  const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const subject = 'JZClient 注册验证码 ' + hhmm;
  const text = `你的验证码是：${code}\n\n10 分钟内有效。如果不是你本人操作，请忽略这封邮件。`;
  await smtpSend({ to: email, subject, text });
  log.info('account', '验证码邮件已发送: ' + email);
}

function pendingCodes() {
  const now = Date.now();
  return [...codes.entries()]
    .map(([email, r]) => ({ email, code: r.code, expiresAt: r.at, tries: r.tries }))
    .filter((x) => x.expiresAt > now);
}

module.exports = {
  load,
  save,
  findByEmail,
  findById,
  create,
  update,
  remove,
  hashPassword,
  verifyPassword,
  publicUser,
  roleOf,
  validateNickname,
  setNickname,
  setAvatar,
  clearAvatar,
  avatarFile,
  AVATAR_DIR,
  SUPER_EMAIL,
  issueCode,
  checkCode,
  pendingCodes,
  sendCodeMail,
  sendMail,
  smtpConfigured,
};