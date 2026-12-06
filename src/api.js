//   密钥头            = base64(RSA/PKCS1(key, /rsa 公钥))
const https = require('https');
const socks = require('./socks');
const zlib = require('zlib');
const crypto = require('crypto');
const { md5, aesEcbEncrypt, rsaPkcs1Encrypt, derToPem, genAesKey } = require('./crypto');
const site = require('./site');
const log = require('./logger');
const { buildDangerAreaDetail } = require('./guard-area');

const API_HOST = site.api.mainHost;
const CONTACT_HOST = site.api.contactHost;
const LOCATION_HOST = site.api.locationHost;
const SPORT_HOST = site.api.sportHost;
const STORE_HOST = site.api.storeHost;
const APP_VERSION = site.app.version;
const DEVICE_NAME = site.app.deviceName;
const APP_CHECKSUM = site.app.checksum;

const MODULES = {
  nfc: 2410,
  wifi: 2513,
  wifi5g: 3789,
  videoCall: 73,
  voiceCall: 2499,
  findWatch: 2592,
  dataFlow: 61,
  health: 2642,
  appMall: 72,
  appManager: 3171,
  watchLanguage: 240,
  timeZone: 241,
  timeZoneNew: 2699,
  multiClassMode: 2872,
  classModeCall: 25,
  sleepMode: 2757,
  autoCall: 13,
  aiAssistant: 3886,
};

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function requestUuid() { return crypto.randomBytes(16).toString('hex'); }
function timestamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function todayStart(ts) {
  const d = ts ? new Date(ts) : new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

class ApiClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.host = cfg.apiHost || API_HOST;
    this._expiredToken = null;
  }

  get sessionExpired() { return !!this.cfg.token && this._expiredToken === this.cfg.token; }

  get authId() {
    if (this.cfg.authId) return String(this.cfg.authId);
    try { return String(JSON.parse(this.cfg.token).accountId); } catch (e) { return ''; }
  }

  buildBaseParam(accountId) {
    return JSON.stringify({
      accountId: accountId || this.cfg.mobileId,
      appId: '0',
      deviceId: this.cfg.bizDeviceId || this.cfg.deviceId,
      imFlag: '1',
      mac: this.cfg.bizMac || this.cfg.deviceId,
      machineId: this.cfg.bizMachineId || this.cfg.machineId,
      nDeviceId: this.cfg.nDeviceId || this.cfg.deviceId,
      program: 'android',
      registId: this.cfg.registId || 0,
      timestamp: timestamp(),
      token: this.cfg.token || '',
    });
  }

  async fetchRsaKey() {
    let resp = await this.send('GET', '/rsa', '', null, true);
    let key = resp.json && resp.json.data && resp.json.data.publicKey;
    if (!key && this.host !== API_HOST) {
      resp = await this.send('GET', '/rsa', '', null, true, API_HOST);
      key = resp.json && resp.json.data && resp.json.data.publicKey;
    }
    if (key) this.cfg.bizRsaKey = key;
    return key;
  }

  async ensureRsaKey() {
    if (this.cfg.bizRsaKey) return this.cfg.bizRsaKey;
    const key = await this.fetchRsaKey();
    if (!key) throw new Error('获取业务 RSA 公钥失败');
    return key;
  }

  async request(method, urlPath, bodyObj, opts = {}) {
    const sessionToken = this.cfg.token;
    const bodyPlain = bodyObj ? JSON.stringify(bodyObj) : '';
    let resp = await this.send(method, urlPath, bodyPlain, opts.accountId, false, opts.host);
    if (resp.json && resp.json.code === '000003' && /rsaKey/i.test(resp.json.desc || '')) {
      this.cfg.bizRsaKey = null;
      await this.ensureRsaKey();
      resp = await this.send(method, urlPath, bodyPlain, opts.accountId, false, opts.host);
    }
    const desc = String(resp.json?.desc || '');
    const sessionProbe = method === 'GET' && ['/dialogaccount/merge/accounts', '/mobileinit/authid'].includes(String(urlPath).split('?')[0]);
    const expired = /token\s+(?:is\s+)?(?:invalid|expired)|(?:登录|票据|会话).*(?:失效|过期)|未登录/i.test(desc)
      || (sessionProbe && resp.json?.code === '000003' && /request parameter is invalid|token/i.test(desc) && !/rsaKey/i.test(desc));
    if (sessionToken && this.cfg.token === sessionToken && expired) {
      this._expiredToken = sessionToken;
      resp.parentSessionExpired = true;
    }
    return resp;
  }

  async send(method, urlPath, bodyPlain, accountId, skipCrypto, hostOverride) {
    const t0 = Date.now();
    const host = hostOverride || this.host;
    const pathOnly = String(urlPath).split('?')[0];
    const rsaKey = skipCrypto ? null : await this.ensureRsaKey();
    const aesKey = genAesKey();
    const baseJson = this.buildBaseParam(accountId);
    const url = `https://${host}${urlPath}`;
    // 带 query 的请求, 签名只覆盖不含 query 的 URL
    const sign = md5(url.split('?')[0] + baseJson + bodyPlain + aesKey).toUpperCase();

    const headers = {
      'Content-Type': 'application/json;charset=UTF-8',
      'Base-Request-Param': skipCrypto ? baseJson : aesEcbEncrypt(baseJson, aesKey),
      [site.app.signHeader]: sign,
      [site.app.keyHeader]: skipCrypto ? aesKey : rsaPkcs1Encrypt(aesKey, derToPem(rsaKey)),
      program: 'android',
      'Device-Name': DEVICE_NAME,
      Version: APP_VERSION,
      'Accept-Language': 'zh-CN',
      'App-Brand': site.app.brand,
      ApkType: site.app.apkType,
      dataCenterCode: 'CN_BJ',
      APPGlobeZoneTime: 'Asia/Shanghai',
      'Content-Encoding': 'gzip',
      'App-Checksum': APP_CHECKSUM,
      authId: this.authId,
      Grey: '0',
    };
    if (!skipCrypto) headers.encrypted = 'encrypted';

    const body = bodyPlain ? aesEcbEncrypt(zlib.gzipSync(Buffer.from(bodyPlain, 'utf8')), aesKey) : '';
    headers['Content-Length'] = Buffer.byteLength(body);

    if (bodyPlain && log.isEnabled('debug')) {
      log.debug('api', `${method} ${pathOnly} body ${bodyPlain.slice(0, 300)}`);
    }

    let resp;
    try {
      resp = await new Promise((resolve, reject) => {
        const req = socks.request(url, { method, headers, timeout: 15000 }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
        });
        req.on('timeout', () => req.destroy(new Error('请求超时')));
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });
    } catch (e) {
      log.error('api', `${method} ${host}${pathOnly} 网络失败: ${e && e.message ? e.message : e}`);
      throw e;
    }

    let text = resp.raw.toString('utf8');
    if (!skipCrypto && !text.trim().startsWith('{')) {
      try {
        let buf = Buffer.from(text.trim().replace(/^"|"$/g, ''), 'base64');
        const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(aesKey, 'utf8'), null);
        buf = Buffer.concat([d.update(buf), d.final()]);
        if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
        text = buf.toString('utf8');
      } catch (e) {  }
    }

    let json = null;
    try { json = JSON.parse(text); } catch (e) {  }
    log.api(method, host, pathOnly, json ? json.code : 'HTTP' + resp.status, Date.now() - t0);
    return { status: resp.status, headers: resp.headers, text, json, raw: resp.raw };
  }

  getMobileInit() {
    return this.request('GET', '/mobileinit/authid', null, { accountId: this.authId });
  }

  getMobileAccount(mobileId) {
    return this.request('GET', `/mobileaccount/id/${mobileId}`);
  }

  getWatchMembers(watchId) {
    return this.request('GET', `/mobilewatch/watch/${watchId}`);
  }

  getWatchAccount(watchId) {
    return this.request('GET', `/watchaccount/id/${watchId}`);
  }

  updateBabyName(watchId, name) {
    return this.request('POST', '/watchaccount/updateBabyName', { id: watchId, name });
  }

  updateBabyRealName(watchId, realName) {
    return this.request('POST', '/smartwatch/watchaccount/updateRealName', { id: watchId, realName });
  }

  updateWatchAttributes(watchId, attrs) {
    return this.request('PUT', '/watchaccount/update/watchAttribute', Object.assign({ watchId }, attrs));
  }

  // 喝水提醒/低电量保护/位置上报提醒/互动通话这些开关只能走整对象提交,
  async updateWatchAccount(watchId, patch) {
    const resp = await this.getWatchAccount(watchId);
    const data = resp.json && resp.json.data;
    if (!data) return { json: { code: '000002', desc: '未获取到手表资料' } };
    return this.request('PUT', '/watchaccount', Object.assign({}, data, { id: data.id || watchId }, patch));
  }

  updateAutoCallList(watchId, items) {
    const list = (items || []).map((x) => ({
      id: x.id,
      watchId,
      mobileNumber: x.mobileNumber,
      shortNumber: x.shortNumber,
      type: x.type,
      autoCall: Number(x.autoCall) ? 1 : 0,
    }));
    return this.request('PUT', `/contact/up/types?uuid=${requestUuid()}`, list);
  }

  agreeFriendApply(watchId, friendId, type, verification) {
    return this.request('POST', '/watchfriend', { watchId, friendId, type, verification: verification || '' });
  }

  getWatchFriends(watchId) {
    return this.request('GET', `/watchfriend/watchid/${watchId}`);
  }

  deleteWatchFriend(id) {
    return this.request('DELETE', `/watchfriend/id/${id}`);
  }

  // 获取加好友口令: 必须同时传 watchId + geniusNumber, 走 contact-service 网关
  getGeniusCommand(watchId, geniusNumber) {
    return this.request(
      'POST',
      `/contact-service/watchfriend/command/getCommand?uuid=${requestUuid()}`,
      { watchId, geniusNumber },
      { host: CONTACT_HOST },
    );
  }

  // 口令配置(长度/模板/有效期说明)
  getGeniusConfig() {
    return this.request(
      'GET',
      `/contact-service/watchfriend/command/getConfig?uuid=${requestUuid()}`,
      null,
      { host: CONTACT_HOST },
    );
  }

  getGeniusAccount(watchId) {
    return this.request('GET', `/geniusAccount/getGeniusAccount/${watchId}`);
  }

  getWatchByBindNumber(bindNumber, randcode) {
    const body = { bindNumber };
    if (randcode) body.randcode = randcode;
    return this.request('POST', '/smartwatch/watchaccount/bindnumber', body);
  }

  getWatchRelations(watchId) {
    return this.request('GET', `/mobilewatch/watch/${watchId}`);
  }

  needMobileCheck(watchId) {
    return this.request(
      'POST',
      '/watchaccount-service/mobilewatch/needMobileCheck',
      { watchId },
      { host: CONTACT_HOST },
    );
  }

  verifyAdminMobile(watchId, number) {
    return this.request(
      'POST',
      '/watchaccount-service/mobilewatch/mobileCheck',
      { watchId, number },
      { host: CONTACT_HOST },
    );
  }

  createMobileWatch({ mobileId, watchId, salutation, type, randcode }) {
    const body = { mobileId, watchId, salutation, type };
    if (randcode) body.randcode = randcode;
    return this.request('POST', '/smartwatch/mobilewatch', body);
  }

  getAllDetailGeniusAccounts(mobileId, bindNumber) {
    return this.request('POST', '/smartwatch/geniusAccount/getAllDetailGeniusAccount', { mobileId, bindNumber });
  }

  getNoBindGeniusAccounts(mobileId, bindNumber) {
    return this.request('POST', '/smartwatch/geniusAccount/getNoBindGeniusAccount', { mobileId, bindNumber });
  }

  getGeniusAccountNumberInfo(bindNumber) {
    return this.request(
      'POST',
      '/watchaccount-service/geniusAccount/getGeniusAccountNumberInfo',
      { bindNumber },
      { host: CONTACT_HOST },
    );
  }

  migrateGeniusAccount({ destBindNumber, destWatchId, origBindNumber, origGeniusId, origWatchId, recovery, tipsShow, randcode }) {
    const body = {
      destBindNumber, destWatchId, origBindNumber, origGeniusId, origWatchId,
      recovery: Number(recovery || 0),
      tipsShow: Number(tipsShow || 0),
    };
    if (randcode) body.randcode = randcode;
    return this.request('POST', '/datamigration/geniusAccount', body);
  }

  sendTalentTransferRandcode({ mobileId, watchId, adminMobileId, adminPhoneNumber, noAdminPhoneNumber }) {
    const body = { mobileId, watchId };
    if (adminMobileId) body.adminMobileId = adminMobileId;
    if (adminPhoneNumber) body.adminPhoneNumber = adminPhoneNumber;
    if (noAdminPhoneNumber) body.noAdminPhoneNumber = noAdminPhoneNumber;
    return this.request('POST', '/smartwatch/datamigration/sendRandCodeByNoAdmin', body);
  }

  checkTalentTransferRandcode({ mobileId, destWatchId, orinWatchId, randCode, randCodeKey }) {
    return this.request('POST', '/smartwatch/datamigration/checkRandCodeByNoAdmin', {
      mobileId, destWatchId, orinWatchId, randCode, randCodeKey,
    });
  }

  getWatchLocation(watchId) {
    return this.request('GET', `/location/${watchId}`, null, { host: LOCATION_HOST });
  }

  getAllWatchLocations() {
    return this.request('GET', '/location/multilocation', null, { host: LOCATION_HOST });
  }

  getLocationTrack(watchId, locationTime) {
    return this.request('POST', '/contrail/queryData', { watchId, locationTime }, { host: LOCATION_HOST });
  }

  getGuardStatus(watchId) {
    return this.request('POST', '/allDayGuard/queryGuardStatus', { watchId }, { host: LOCATION_HOST });
  }

  getCommonAreas(watchId) {
    return this.request('POST', '/allDayGuard/queryCommonArea', { watchId }, { host: LOCATION_HOST });
  }

  getDangerAreas(watchId) {
    return this.request('POST', '/allDayGuard/queryDangerArea', { watchId }, { host: LOCATION_HOST });
  }

  addDangerArea({ watchId, latitude, longitude, radius, areaPic }) {
    if (typeof areaPic !== 'string' || !areaPic.trim()) throw new Error('区域截图不能为空，请重新生成地图截图。');
    const areaDetail = buildDangerAreaDetail({ latitude, longitude, radius });
    return this.request('POST', '/allDayGuard/addDangerArea', {
      watchId,
      mapType: 0,
      areaPic,
      areaDetail,
    }, { host: LOCATION_HOST });
  }

  deleteDangerArea(watchId, areaId) {
    return this.request('POST', '/allDayGuard/delDangerArea', { watchId, areaId }, { host: LOCATION_HOST });
  }

  getContacts(watchId) {
    return this.request('GET', `/contact/${watchId}`);
  }

  getContactMaxNum(watchId) {
    return this.request('GET', `/contact/getMaxContactNum/${watchId}`);
  }

  addContact(body) {
    return this.request('POST', '/contact', body);
  }

  updateContact(body) {
    return this.request('PUT', '/contact/update/info', body);
  }

  deleteContact(id) {
    return this.request('DELETE', `/contact/del/${id}`);
  }

  getVolume(watchId, type = 0) {
    return this.request('POST', `/watch-func/volume/getVolume?uuid=${requestUuid()}`, { watchId, type }, { host: CONTACT_HOST });
  }

  updateVolume(watchId, data) {
    return this.request('POST', `/watch-func/volume/update?uuid=${requestUuid()}`, Object.assign({ watchId }, data), { host: CONTACT_HOST });
  }

  getSmsSync(watchId) {
    return this.request('POST', `/watch-func/watchNotes/getSmsSync?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  getTimeManageList(watchId, type) {
    return this.request('POST', `/watch-func/timeManagement/list?uuid=${requestUuid()}`, { watchId, type }, { host: CONTACT_HOST });
  }

  addTimeManage(watchId, data) {
    return this.request('POST', `/watch-func/timeManagement/add?uuid=${requestUuid()}`,
      Object.assign({ watchId, canDelete: 1, switchStatus: 1 }, data), { host: CONTACT_HOST });
  }

  updateTimeManage(data) {
    return this.request('PUT', `/watch-func/timeManagement/update?uuid=${requestUuid()}`, data, { host: CONTACT_HOST });
  }

  deleteTimeManage(watchId, id, type) {
    return this.request('POST', `/watch-func/timeManagement/delete?uuid=${requestUuid()}`,
      { watchId, id, type }, { host: CONTACT_HOST });
  }

  getEndurance(watchId) {
    return this.request('POST', `/watch-func/endurance/getSetting?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  changeEndurance(watchId, enduranceType) {
    return this.request('POST', `/watch-func/endurance/onOrOff?uuid=${requestUuid()}`,
      { watchId, mobileId: this.cfg.mobileId, enduranceType: Number(enduranceType) }, { host: CONTACT_HOST });
  }

  updateEnduranceSetting(watchId, data) {
    return this.request('POST', `/watch-func/endurance/updateSetting?uuid=${requestUuid()}`,
      Object.assign({ watchId }, data), { host: CONTACT_HOST });
  }

  getWatchCharges(watchId) {
    return this.request('POST', `/watch-func/watchCharges/getWatchCharges?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  getHealthHome(watchId, date) {
    return this.request('POST', `/sport-service/health/flutter/home?uuid=${requestUuid()}`, { watchId, date }, { host: SPORT_HOST });
  }

  getSportHome(watchId, date) {
    return this.request('POST', `/sport-service/sport/i32/homeForApp?uuid=${requestUuid()}`, { watchId, date }, { host: SPORT_HOST });
  }

  getSleepDetail(watchId, startTime, endTime) {
    return this.request('POST', `/sport-service/health/nd03/getSleepNightDetailV2?uuid=${requestUuid()}`,
      { watchId, startTime, endTime }, { host: SPORT_HOST });
  }

  getTemperature(watchId, startTime, endTime) {
    return this.request('POST', `/sport-service/temperature/queryTemperatureRecordV4?uuid=${requestUuid()}`,
      { watchId, startTime, endTime }, { host: SPORT_HOST });
  }

  getHeartRate(watchId, date) {
    return this.request('POST', '/sport-service/heartRate/queryHeartRateRecord',
      { watchId, date }, { host: SPORT_HOST });
  }

  getDisableModeSetting(watchId) {
    return this.request('POST', `/watch-func/disableModeSetting/getSetting?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  updateDisableModeSetting(watchId, data) {
    return this.request('POST', `/watch-func/disableModeSetting/update?uuid=${requestUuid()}`,
      Object.assign({ watchId }, data), { host: CONTACT_HOST });
  }

  getNoticeContent(watchId) {
    return this.request('POST', `/watch-func/notifications/getNoticeContent?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  getFuncWhiteApp(watchId) {
    return this.request('POST', `/watch-func/func/getAllFuncWhiteApp?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  // 上学前提醒
  getBeforeSchool(watchId) {
    return this.request('GET', `/watch-func/beforeSchool/findByWatchId/${watchId}?uuid=${requestUuid()}`, null, { host: CONTACT_HOST });
  }

  updateBeforeSchool(watchId, status) {
    return this.request('POST', `/watch-func/beforeSchool/onOrOff?uuid=${requestUuid()}`,
      { watchId, mobileId: this.cfg.mobileId, status: Number(status) }, { host: CONTACT_HOST });
  }

  getBaiduNetdisk(watchId) {
    return this.request('POST', `/watch-func/baiduNetdisk/getBaiduNetdisk?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  // 自动接听开关(主网关, 必须带 uuid)
  getAutoCallSwitch(watchId) {
    return this.request('POST', `/contact/autocall/getDualSwitch?uuid=${requestUuid()}`, { watchId });
  }

  getUserAgreement() {
    return this.request('POST', `/watch-func/userAgreement/getAgreement?uuid=${requestUuid()}`,
      { mobileId: this.cfg.mobileId }, { host: CONTACT_HOST });
  }

  // ============ 系统模式 / 自动接听写 / 短信设置 / NFC 删卡退款 ============
  async getSystemMode(watchId, model) {
    const m = model || await this.getInnerModel(watchId);
    return this.request('POST', `/watch-func/systemMode/getMode?uuid=${requestUuid()}`,
      { watchId, mobileId: this.cfg.mobileId, model: m }, { host: CONTACT_HOST });
  }

  async switchSystemMode(watchId, status, model) {
    const m = model || await this.getInnerModel(watchId);
    return this.request('POST', `/watch-func/systemMode/switch?uuid=${requestUuid()}`,
      { watchId, mobileId: this.cfg.mobileId, model: m, status }, { host: CONTACT_HOST });
  }

  async getInnerModel(watchId) {
    const r = await this.getWatchAccount(watchId);
    const d = r.json && r.json.data;
    return (d && (d.innerModel || d.model)) || 'Z7S';
  }

  updateAutoCallMobileSwitch(watchId, state) {
    return this.request('POST', `/contact/autocall/updateMobileSwitch?uuid=${requestUuid()}`,
      { accountId: this.cfg.mobileId, watchId, state });
  }

  getReceiveType(watchId) {
    return this.request('POST', `/watch-func/watchNotes/getReceiveType?uuid=${requestUuid()}`,
      { watchId }, { host: CONTACT_HOST });
  }

  updateReceiveType(watchId, receiveType, isDisplayAll) {
    return this.request('POST', `/watch-func/watchNotes/updateReceiveType?uuid=${requestUuid()}`,
      { watchId, receiveType, isDisplayAll }, { host: CONTACT_HOST });
  }

  // NFC 丢表/换表待处理卡片(删卡退款入口): 返回 {shiftOrDelCardVoList: []}
  getNfcPendingCards(watchId, bindNumber) {
    return this.request('POST', `/nfc-service/userCard/getShiftAndDelCardList?uuid=${requestUuid()}`,
      { watchId, bindNumber, mobileId: this.cfg.mobileId }, { host: CONTACT_HOST });
  }

  getNfcCards(watchId, bindNumber) {
    return this.request('POST', `/nfc-service/userCard/getUserCardAndOpening?uuid=${requestUuid()}`,
      { watchId, bindNumber, mobileId: this.cfg.mobileId }, { host: CONTACT_HOST });
  }

  // NFC 通知手表执行动作: actionType = unbindDeal(删卡解绑) | migrationDeal(迁移)
  nfcNotifyWatchAction(watchId, actionType) {
    return this.request('POST', `/nfc-service/notify/notifyWatchAction?uuid=${requestUuid()}`,
      { watchId, mobileId: this.cfg.mobileId, actionType }, { host: CONTACT_HOST });
  }

  // 退款页信息(删卡后查退款进度): 需要 orderId
  getRefundPage(orderId) {
    return this.request('POST', `/pay-service/order/getRefundPage?uuid=${requestUuid()}`,
      { orderId, mobileId: this.cfg.mobileId }, { host: CONTACT_HOST });
  }

  getStoreSwitch(watchId) {
    return this.request('GET', `/appstore/switch/getStoreSwitch/${watchId}`, null, { host: STORE_HOST });
  }

  getFileUrls(keys, fileType) {
    return this.request('POST', '/token/download', {
      fileType: fileType || 1,
      keys: Array.isArray(keys) ? keys : [keys],
      longEdge: 0,
      shortEdge: 0,
    });
  }

  getStoreApps(watchId, model, firmware) {
    return this.request(
      'POST',
      `/appstore/app/listAll?uuid=${requestUuid()}`,
      { watchId, model, firmware },
      { host: STORE_HOST }
    );
  }

  getUserApps(watchId) {
    return this.request('POST', `/appstore/userapp/getUserApps?uuid=${requestUuid()}`, { watchId }, { host: STORE_HOST });
  }

  getWatchWifiList(watchId) {
    return this.request('GET', `/watchWifi/v2/list/${watchId}`);
  }

  getWatchWifiMax() {
    return this.request('GET', '/watchWifi/v2/maxWifiCount');
  }

  getAlarms(watchId) {
    return this.request('GET', `/watchalarm/watchid/${watchId}`);
  }

  addAlarm(body) {
    return this.request('POST', '/watchalarm', body);
  }

  updateAlarm(body) {
    return this.request('PUT', '/watchalarm', body);
  }

  deleteAlarm(id) {
    return this.request('DELETE', `/watchalarm/id/${id}`);
  }

  getBaseState(watchId) {
    return this.request('POST', `/watch-base-state-service/baseState/baseStateGet?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  getShutdownStatus(watchId) {
    return this.request('POST', '/watchOffLocation/getCurrentStatus', { watchId }, { host: LOCATION_HOST });
  }

  getShutdownLocations(watchId) {
    return this.request('POST', '/watchOffLocation/getLocations', { watchId }, { host: LOCATION_HOST });
  }

  getMarkAreas(watchId) {
    return this.request('GET', `/markLocation/forApp/area/${watchId}`, null, { host: LOCATION_HOST });
  }

  // 应用权限(需要 watchId + model + firmware)
  getAppAuthorities({ watchId, model, firmware }) {
    return this.request('POST', `/appstore/userAppAuthority/getUserAppAuthorities?uuid=${requestUuid()}`,
      { watchId, model, firmware }, { host: STORE_HOST });
  }

  async updateStoreSwitch(watchId, patch = {}) {
    const cur = (await this.getStoreSwitch(watchId)).json;
    const d = (cur && cur.data) || {};
    const num = (k) => {
      if (patch[k] !== undefined && patch[k] !== null && patch[k] !== '') return Number(patch[k]);
      return d[k] != null ? Number(d[k]) : 0;
    };
    return this.request('POST', '/appstore/switch/updateStoreSwitch', {
      watchId,
      accountId: this.cfg.mobileId,
      model: patch.model || d.model || '',
      autoUpdateSwitch: num('autoUpdateSwitch'),
      downChannelSwitch: num('downChannelSwitch'),
      watchAllowSwitch: num('watchAllowSwitch'),
      allowDownloadSwitch: num('allowDownloadSwitch'),
      watchAuthoriseSwitch: num('watchAuthoriseSwitch'),
      userAppLevel: num('userAppLevel'),
      personalRecommend: num('personalRecommend'),
    }, { host: STORE_HOST });
  }

  getAllAppLevels() {
    return this.request('GET', '/appstore/switch/getAllAppLevels', null, { host: STORE_HOST });
  }

  getDurationSetting(watchId, model) {
    return this.request('POST', `/appstore/durationSwitch/getDurationDetailAndSetting?uuid=${requestUuid()}`,
      { watchId, model: model || '', notifyWatchType: 0 }, { host: STORE_HOST });
  }

  updateDurationSetting(watchId, data) {
    return this.request('POST', `/appstore/durationSwitch/updateDurationSwitch?uuid=${requestUuid()}`,
      Object.assign({ watchId }, data), { host: STORE_HOST });
  }

  getTodayUse(watchId, model, date) {
    return this.request('POST', `/appstore/appDuration/getDurationAlready?uuid=${requestUuid()}`,
      { watchId, model: model || '', returnType: 2, createDate: Number(date) || todayStart() },
      { host: STORE_HOST });
  }

  getParentAuditSwitch(watchId) {
    return this.request('GET', `/watchfriend/getSwitchLocalFriendAudit/${watchId}`);
  }

  setParentAuditSwitch(watchId, v) {
    return this.request('POST', '/watchfriend/doSwitchLocalFriendAudit', { watchId, v: Number(v) ? 1 : 0 });
  }

  getReportSwitch(watchId) {
    return this.request('POST', `/appstore/reportSwitch/getReportSwitch?uuid=${requestUuid()}`,
      { watchId }, { host: STORE_HOST });
  }

  updateReportSwitch(watchId, reportSwitch, nickname) {
    return this.request('POST', `/appstore/reportSwitch/updateReportSwitch?uuid=${requestUuid()}`,
      { watchId, reportSwitch: Number(reportSwitch) ? 1 : 0, nickname: nickname || '' }, { host: STORE_HOST });
  }

  getSubSwitches(watchId) {
    return this.request('POST', `/watchswitch/getSubSwitch?uuid=${requestUuid()}`, { watchId });
  }

  // ⚠️ 这组接口的参数是 **mobileId（家长账号 ID）**，不是 watchId。
  getPrivacyItems(watchId, switchIds) {
    if (!this.cfg.mobileId) throw new Error('缺少 mobileId（家长账号 ID），无法读取手表设置项');
    return this.request('POST', `/watchswitch-service/settingSwitch/getAppSetting?uuid=${requestUuid()}`,
      { mobileId: this.cfg.mobileId, switchIdList: switchIds || [] }, { host: CONTACT_HOST });
  }

  updatePrivacyItem(switchId, status) {
    if (!this.cfg.mobileId) throw new Error('缺少 mobileId（家长账号 ID），无法修改手表设置项');
    return this.request('POST', `/watchswitch-service/settingSwitch/updateAppSettingSwitch?uuid=${requestUuid()}`,
      { mobileId: this.cfg.mobileId, switchId: Number(switchId), status: Number(status) ? 1 : 0 },
      { host: CONTACT_HOST });
  }

  getDataFlowLimit(watchId) {
    return this.request('GET', `/watch/stream/${watchId}`);
  }

  setDataFlowLimit(watchId, stream) {
    return this.request('POST', '/watch/stream', { watchId, stream: Number(stream) });
  }

  getWatchLanguages(model, watchVersion) {
    return this.request('POST', `/base-service/watchLanguage/getConfig?uuid=${requestUuid()}`,
      { model: model || '', watchVersion: watchVersion || '' }, { host: CONTACT_HOST });
  }

  setWatchLanguage(watchId, language) {
    return this.request('POST', '/watchaccount/update/watchLanguage', { watchId, language });
  }

  getGlobalTimeZones() {
    return this.request('GET', '/smartwatch/globalTimeZone/getAll');
  }

  setWatchTimeZone(watchId, globalTimeZone, globalTimeZoneV2) {
    return this.request('PUT', '/watchaccount/update/watchAttribute',
      { watchId, globalTimeZone, globalTimeZoneV2 });
  }

  getChargeAlertSwitch() {
    return this.request('GET', `/watch-func/chargeAlertSwitch/get/${this.cfg.mobileId}?uuid=${requestUuid()}`,
      null, { host: CONTACT_HOST });
  }

  updateChargeAlertSwitch(chargeSwitch) {
    return this.request('POST', `/watch-func/chargeAlertSwitch/update?uuid=${requestUuid()}`,
      { mobileId: this.cfg.mobileId, chargeSwitch: Number(chargeSwitch) ? 1 : 0 }, { host: CONTACT_HOST });
  }

  getModuleSwitches(watchId, modules) {
    const body = {
      mobileId: this.cfg.mobileId,
      appVersion: site.app.versionName || APP_VERSION.replace(/^A_/, ''),
      program: site.app.brandVersion || 'A',
      watchIds: [watchId],
    };
    if (Array.isArray(modules) && modules.length) body.modules = modules;
    return this.request('POST', '/server/moduleswitch/getForAppByParam', body);
  }

  getNoticeNew() {
    return this.request('GET', '/smartwatch/notice/hasnew');
  }

  getAccessibility(watchId) {
    return this.request('POST', `/watch-func/accessibility/info?uuid=${requestUuid()}`, { watchId }, { host: CONTACT_HOST });
  }

  // 成员权限(1-10 类)
  getAuthorizes(watchId) {
    return this.request('POST', '/smartwatch/authorize/getAuthorizesByWatchId', {
      watchId,
      authorizeTypes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    });
  }

  getDialogAccounts() {
    return this.request('GET', '/dialogaccount/merge/accounts');
  }

  getClassModes(watchId) {
    return this.request('GET', `/smartwatch/classmode/v2/${watchId}`);
  }

  async setClassDisabled(watchId, disabled) {
    const listResp = await this.getClassModes(watchId);
    const json = listResp.json || {};
    if (json.code !== '000001') return listResp;
    const list = Array.isArray(json.data) ? json.data : [];
    if (!list.length) return { json: { code: '000002', desc: '该手表没有上课禁用配置' } };
    const src = list[0];
    const mode = {};
    ['classId', 'classWeek', 'createTime', 'holidaySwitch', 'id', 'timePeriod', 'title', 'type', 'tempSwitch', 'watchId']
      .forEach((k) => { if (src[k] !== undefined && src[k] !== null) mode[k] = src[k]; });
    mode.classSwitch = disabled ? 1 : 0;
    mode.tempSwitch = Number(src.tempSwitch) || 0;
    return this.request('PUT', '/smartwatch/classmode/v2/update', mode);
  }

  addClassMode(watchId, { title, classWeek, periods, holidaySwitch }) {
    return this.request('POST', '/smartwatch/classmode/v2/add', {
      watchId,
      title: title || '上课禁用',
      classWeek: classWeek == null ? 31 : Number(classWeek),
      timePeriod: JSON.stringify(periods || []),
      classSwitch: 1,
      holidaySwitch: holidaySwitch ? 1 : 0,
      type: 1,
    });
  }

  updateClassMode(mode) {
    return this.request('PUT', '/smartwatch/classmode/v2/update', mode);
  }

  deleteClassMode(classId) {
    return this.request('DELETE', `/classmode/${classId}`);
  }

  // 响铃只能在开启丢表模式后调用, 不提供独立的找手表响铃入口
  setLossSwitch(watchId, on) {
    return this.updateWatchAttributes(watchId, { lossSwitch: on ? 1 : 0 });
  }

  getLostPhotos(watchId) {
    return this.request('POST', '/findWatch/getPhotos', { watchId }, { host: LOCATION_HOST });
  }

  async getLostWifi(watchId) {
    const acc = await this.getWatchAccount(watchId);
    const bindNumber = acc.json && acc.json.data && acc.json.data.bindNumber;
    if (!bindNumber) return { json: { code: '000002', desc: '未获取到手表绑定号' } };
    return this.request('POST', '/findWatch/getWifiList', { watchId, bindNumber }, { host: LOCATION_HOST });
  }

  getLostMessage(watchId) {
    return this.request('POST', '/findWatch/getLeaveMessage', { watchId }, { host: LOCATION_HOST });
  }

  setLostMessage(watchId, message) {
    return this.request('POST', '/findWatch/setLeaveMessage', { watchId, message }, { host: LOCATION_HOST });
  }

  playLostSound(watchId, stop) {
    return this.request('POST', '/findWatch/playSound', { watchId, command: stop ? 0 : 1 }, { host: LOCATION_HOST });
  }

  unbind(relationId) {
    return this.request('DELETE', `/mobilewatch/${relationId}`);
  }
}

module.exports = { ApiClient, API_HOST, MODULES };
