'use strict';

// 配置里出现过的键说明用户确实配过，必须列出来。
function mergeWatchIds(names, configured) {
  const out = [];
  const push = (v) => {
    const id = v == null ? '' : String(v).trim();
    if (id && out.indexOf(id) < 0) out.push(id);
  };
  for (const w of names || []) push(w && w.watchId);
  for (const k of Object.keys(configured || {})) push(k);
  return out;
}

module.exports = { mergeWatchIds };
