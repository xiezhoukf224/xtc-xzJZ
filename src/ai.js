'use strict';

const DEFAULT_TIMEOUT = 120000;

function buildUrl(baseUrl) {
  const u = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!u) throw new Error('未配置 AI 请求地址');
  if (/\/chat\/completions$/i.test(u)) return u;
  return u + '/chat/completions';
}

function buildModelsUrl(baseUrl) {
  let u = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!u) throw new Error('未配置 AI 请求地址');
  u = u.replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(u)) return u;
  return u + '/models';
}

function isReasoningModel(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return false;
  return /reasoner|thinking|deepseek-r|qwq/.test(m) || /^o[134](?:-|$)/.test(m);
}

// 模型收到一堆乱码，还以为是自己的问题。识图功能必须先把这一层拆开。

function normalizeContent(c) {
  if (!Array.isArray(c)) return String(c == null ? '' : c);
  const parts = [];
  for (let i = 0; i < c.length; i++) {
    const p = c[i];
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text') {
      const t = String(p.text == null ? '' : p.text);
      if (t.trim()) parts.push({ type: 'text', text: t });
    } else if (p.type === 'image_url') {
      const u = p.image_url && p.image_url.url;
      if (typeof u === 'string' && u) parts.push({ type: 'image_url', image_url: { url: u } });
    }
  }
  return parts;
}

function contentText(c) {
  if (!Array.isArray(c)) return String(c == null ? '' : c).trim();
  return c.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n').trim();
}

function hasImage(c) {
  return Array.isArray(c) && c.some((p) => p && p.type === 'image_url');
}

function partsOf(c) {
  return Array.isArray(c) ? c.map((p) => Object.assign({}, p)) : [{ type: 'text', text: String(c == null ? '' : c) }];
}

function mergeParts(a, b) {
  const out = a;
  for (let i = 0; i < b.length; i++) {
    const p = b[i];
    const last = out[out.length - 1];
    if (p.type === 'text' && last && last.type === 'text') last.text = (last.text + '\n' + p.text).trim();
    else out.push(p);
  }
  return out;
}

// 请求体里的消息必须干净:
function normalizeMessages(messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, content: normalizeContent(m.content) }))
    .filter((m) => (m.role === 'assistant'
      ? !!contentText(m.content)
      : (!!contentText(m.content) || hasImage(m.content))));
  const sys = list.filter((m) => m.role === 'system');
  const rest = list.filter((m) => m.role !== 'system');
  const merged = [];
  sys.concat(rest).forEach((m) => {
    const prev = merged[merged.length - 1];
    if (!prev || prev.role !== m.role) {
      merged.push({ role: m.role, content: m.content });
      return;
    }
    if (typeof prev.content === 'string' && typeof m.content === 'string') {
      prev.content = (prev.content + '\n' + m.content).trim();
    } else {
      prev.content = mergeParts(partsOf(prev.content), partsOf(m.content));
    }
  });
  return merged;
}

function buildBody(ai, messages, opts) {
  const o = opts || {};
  const model = String(ai.model || 'gpt-4o-mini').trim();
  const body = { model, messages: normalizeMessages(messages), stream: false };
  if (!body.messages.length) throw new Error('没有要发送的消息');
  if (!isReasoningModel(model)) {
    if (ai.temperature != null && ai.temperature !== '') {
      const t = Number(ai.temperature);
      if (Number.isFinite(t)) body.temperature = Math.min(2, Math.max(0, t));
    }
  }
  const maxTokens = Number(o.maxTokens || ai.maxTokens || 0);
  if (maxTokens > 0) body.max_tokens = Math.round(maxTokens);
  return body;
}

const NET_CODE_TEXT = {
  ENOTFOUND: '域名解析失败（DNS 里没有这个域名，检查地址是否写错）',
  EAI_AGAIN: 'DNS 暂时不可用（本地解析服务没响应）',
  ECONNREFUSED: '连接被拒绝（目标端口没有服务在监听）',
  ECONNRESET: '连接被重置（对端提前断开）',
  ETIMEDOUT: '连接超时（TCP 握手没完成）',
  EHOSTUNREACH: '主机不可达（路由不通）',
  ENETUNREACH: '网络不可达（本机没有可用路由）',
  EPIPE: '连接已断开（写入时对端已关闭）',
  UND_ERR_CONNECT_TIMEOUT: '连接超时（建连阶段）',
  UND_ERR_HEADERS_TIMEOUT: '等响应头超时（对端接了但不回）',
  UND_ERR_BODY_TIMEOUT: '读响应体超时（对端发到一半不动了）',
  UND_ERR_SOCKET: '连接被对端关闭',
  UND_ERR_CLOSED: '连接已关闭',
  DEPTH_ZERO_SELF_SIGNED_CERT: '证书自签名（上游用的是自签证书）',
  SELF_SIGNED_CERT_IN_CHAIN: '证书链里有自签证书',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: '证书无法验证（缺中间证书）',
  CERT_HAS_EXPIRED: '证书已过期',
  ERR_TLS_CERT_ALTNAME_INVALID: '证书域名和请求的域名不一致',
};

function causeList(c, depth) {
  if (!c || depth > 3) return [];
  const out = [c];
  if (Array.isArray(c.errors)) {
    for (let i = 0; i < c.errors.length; i++) out.push(...causeList(c.errors[i], depth + 1));
  } else if (c.cause) {
    out.push(...causeList(c.cause, depth + 1));
  }
  return out;
}

function describeFetchError(e, url) {
  const raw = e && e.message ? String(e.message) : String(e);
  if (/Failed to parse URL/i.test(raw)) {
    return `请求地址不合法：${String(url || '(空)')}（要以 http:// 或 https:// 开头）`;
  }
  if (!/fetch failed/i.test(raw)) return raw;

  let host = '';
  try { host = new URL(url).host; } catch (x) {  }
  if (!host) return '请求地址不合法：' + String(url || '(空)');

  const list = causeList(e.cause, 0);
  const codes = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const code = String(c.code || c.errno || '');
    if (code && codes.indexOf(code) < 0) codes.push(code);
  }
  const tls = codes.find((c) => /CERT|TLS|SSL|SIGNATURE/i.test(c));

  let why = '';
  for (let i = 0; i < codes.length && !why; i++) why = NET_CODE_TEXT[codes[i]] || '';
  if (!why && tls) why = '证书校验失败（' + tls + '）';
  if (!why && list.length) why = String(list[0].message || raw);

  const tail = codes.length ? ` [${codes.join('/')}]` : '';
  return `连不上 ${host}${tail}：${why || '原因未知'}`
    + '（检查这个地址是否可达、端口是否开放、证书是否有效）';
}

async function chatFull(ai, messages, opts = {}) {
  const url = buildUrl(ai.baseUrl);
  const body = buildBody(ai, messages, opts);
  const timeout = Number(opts.timeout || ai.timeoutMs) > 0
    ? Number(opts.timeout || ai.timeoutMs) : DEFAULT_TIMEOUT;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  const t0 = Date.now();
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + (ai.apiKey || ''),
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {  }
    if (!resp.ok) {
      const detail = (json && ((json.error && (json.error.message || json.error.code)) || json.message))
        || text.slice(0, 300);
      throw new Error(`接口 ${resp.status}: ${detail}`);
    }
    if (!json) throw new Error('上游返回的不是 JSON: ' + text.slice(0, 200));
    const choice = (json.choices && json.choices[0]) || null;
    const msg = (choice && choice.message) || {};
    const content = contentText(msg.content);
    const reasoning = String(msg.reasoning_content || msg.reasoning || '').trim();
    if (!content) {
      // 推理模型常见：思考完了但 max_tokens 被吃光，正文是空串
      if (reasoning) {
        throw new Error('模型只返回了思考过程（reasoning_content ' + reasoning.length
          + ' 字），没有正文。请调大 max_tokens，或换用对话模型（如 deepseek-flash）');
      }
      throw new Error('返回内容为空'
        + (choice && choice.finish_reason ? '（finish_reason=' + choice.finish_reason + '）' : '（上游没有 message.content）'));
    }
    return {
      content,
      reasoning,
      finishReason: choice && choice.finish_reason ? String(choice.finish_reason) : '',
      model: String(json.model || body.model),
      ms: Date.now() - t0,
      usage: json.usage || null,
    };
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error(`请求超时（${Math.round(timeout / 1000)} 秒）。推理模型可以把超时调大，或换用更快的模型`);
    }
    throw new Error(describeFetchError(e, url));
  } finally {
    clearTimeout(timer);
  }
}

async function chat(ai, messages, opts = {}) {
  const r = await chatFull(ai, messages, opts);
  return r.content;
}

// 只读接口：不改配置、不保存密钥；baseUrl/apiKey 可以由前端临时传入，
async function listModels(ai, opts = {}) {
  const source = ai || {};
  const url = buildModelsUrl(source.baseUrl);
  const timeout = Number(opts.timeout || source.timeoutMs) > 0
    ? Number(opts.timeout || source.timeoutMs) : 15000;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  const t0 = Date.now();
  try {
    const headers = { Accept: 'application/json' };
    if (source.apiKey) headers.Authorization = 'Bearer ' + source.apiKey;
    const resp = await fetch(url, { method: 'GET', headers, signal: ac.signal });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {  }
    if (!resp.ok) {
      const detail = (json && ((json.error && (json.error.message || json.error.code)) || json.message))
        || text.slice(0, 300);
      throw new Error(`接口 ${resp.status}: ${detail}`);
    }
    if (!json) throw new Error('上游返回的不是 JSON: ' + text.slice(0, 200));
    const raw = Array.isArray(json.data) ? json.data
      : Array.isArray(json.models) ? json.models : [];
    const seen = new Set();
    const models = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      const id = typeof item === 'string' ? item
        : item && (item.id || item.name || item.model);
      const value = String(id || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      models.push(value);
    }
    models.sort((a, b) => a.localeCompare(b));
    if (!models.length) throw new Error('接口没有返回模型列表');
    return { models, count: models.length, ms: Date.now() - t0, url };
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error(`拉取模型超时（${Math.round(timeout / 1000)} 秒）`);
    }
    throw new Error(describeFetchError(e, url));
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  chat, chatFull, buildUrl, buildBody, isReasoningModel, normalizeMessages, DEFAULT_TIMEOUT,
  normalizeContent, contentText, hasImage,
  buildModelsUrl, listModels,
};
