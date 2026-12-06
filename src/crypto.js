//    body = base64(AES-128/ECB/PKCS5(gzip(明文JSON))), 密钥通过 RSA 加密后放入请求头
const crypto = require('crypto');
const site = require('./site');

const SSO_SALT = site.app.ssoSalt;

function md5(data) {
  return crypto.createHash('md5').update(data, 'utf8').digest('hex');
}

function ssoSign(url, params) {
  const items = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined) continue;
    items.push(`${k}=${v}`);
  }
  items.sort();
  const sb = url + items.join('##') + SSO_SALT;
  return md5(sb).toLowerCase();
}

function aesEcbEncrypt(plainText, keyHex16) {
  const key = Buffer.from(keyHex16, 'utf8');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  const input = Buffer.isBuffer(plainText) ? plainText : Buffer.from(plainText, 'utf8');
  return Buffer.concat([cipher.update(input), cipher.final()]).toString('base64');
}

function aesEcbDecrypt(b64, keyHex16) {
  const key = Buffer.from(keyHex16, 'utf8');
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]).toString('utf8');
}

function rsaPkcs1Encrypt(data, publicKeyPem) {
  const enc = crypto.publicEncrypt(
    {
      key: publicKeyPem,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(data, 'utf8')
  );
  return enc.toString('base64');
}

function bizSign(url, baseParamJson, body, aesKey) {
  return md5(url + baseParamJson + (body || '') + aesKey).toUpperCase();
}

function genAesKey() {
  return crypto.randomUUID().replace(/-/g, '').substring(0, 16);
}

function derToPem(b64) {
  if (b64.includes('BEGIN')) return b64;
  const lines = b64.match(/.{1,64}/g).join('\n');
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

module.exports = {
  SSO_SALT,
  md5,
  ssoSign,
  aesEcbEncrypt,
  aesEcbDecrypt,
  rsaPkcs1Encrypt,
  bizSign,
  genAesKey,
  derToPem,
};
