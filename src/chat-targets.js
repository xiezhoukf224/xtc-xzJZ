'use strict';

function idsOf(fd, family) {
  const up = [
    fd && fd.upgradeImDialogId,
    family && family.upgradeImDialogId,
  ];
  const old = [
    fd && fd.imDialogId,
    family && family.imDialogId,
  ];
  const clean = (list) => {
    const out = [];
    for (const v of list) {
      if (v === undefined || v === null) continue;
      const s = String(v).trim();
      if (!s || s === '0' || s === 'null' || s === 'undefined') continue;
      if (out.indexOf(s) < 0) out.push(s);
    }
    return out;
  };
  return { up: clean(up), old: clean(old) };
}

function chatIdsOf(fd, family) {
  const { up, old } = idsOf(fd, family);
  const out = up.slice();
  for (const id of old) if (out.indexOf(id) < 0) out.push(id);
  return out;
}

function watchAccounts(accounts) {
  return (accounts || []).filter((a) => a && Number(a.accountType) === 1 && a.imAccountId != null);
}

function watchPeerOf(target) {
  if (!target || target.type !== 'single') return null;
  return watchAccounts(target.peers).find(peer => String(peer.imAccountId) === String(target.receiverId)) || null;
}

function watchIdOf(target) {
  const peer = watchPeerOf(target);
  const id = peer && peer.accountId != null ? String(peer.accountId).trim() : '';
  return id && !['0', 'null', 'undefined'].includes(id) ? id : '';
}

function buildChatTargets(familyDialogs) {
  const targets = [];
  const byKey = new Map();

  function add(target) {
    const hit = byKey.get(target.key);
    if (hit) {
      if (target.peers && target.peers.length && (!hit.peers || !hit.peers.length)) hit.peers = target.peers;
      return hit;
    }
    byKey.set(target.key, target);
    targets.push(target);
    return target;
  }

  (familyDialogs || []).forEach((fd) => {
    const families = (fd && Array.isArray(fd.familyList)) ? fd.familyList : [];
    const accounts = [];
    families.forEach((f) => {
      (f && Array.isArray(f.accounts) ? f.accounts : []).forEach((a) => {
        if (a && accounts.indexOf(a) < 0) accounts.push(a);
      });
    });
    const family = families[0] || {};

    watchAccounts(accounts).forEach((watch) => {
      add({
        key: 's:' + watch.imAccountId,
        type: 'single',
        name: watch.name || '手表',
        sub: [watch.model, '单聊'].filter(Boolean).join(' '),
        receiverId: watch.imAccountId,
        peers: accounts,
      });
    });

    const ids = chatIdsOf(fd, family);
    if (!ids.length) return;
    // 仅在主 ID 一致时去重。不同主 ID 即使成员相同也可能是不同群；
    // 不能推断它们是新旧关系，否则消息可能归档或回复到错误的群。
    add({
      key: 'g:' + ids[0],
      type: 'group',
      name: '家庭群',
      sub: accounts.map((a) => a && a.name).filter(Boolean).join('、'),
      dialogId: ids[0],
      aliasIds: ids,
      peers: accounts,
    });
  });

  return targets.map((t) => {
    const out = Object.assign({}, t);
    delete out.up;
    delete out.old;
    return out;
  });
}

module.exports = { buildChatTargets, chatIdsOf, watchPeerOf, watchIdOf };
