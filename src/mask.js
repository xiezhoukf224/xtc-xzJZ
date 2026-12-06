
function maskSensitive(input) {
  if (typeof input !== 'string' || !input) return input;

  const codes = [];
  let s = input.replace(/\x1b\[[0-9;]*[A-Za-z]/g, (m) => {
    codes.push(m);
    return `\u0000${codes.length - 1}\u0000`;
  });

  // 边界排除字母数字, 避免误伤 watchId / token 等十六进制串
  s = s.replace(/(?<![0-9A-Za-z])((?:\+?86[-\s]?)?)(1[3-9]\d)\d{4}(\d{4})(?![0-9A-Za-z])/g,
    (m, prefix, head, tail) => `${prefix}${head}****${tail}`);

  s = s.replace(/(?<![0-9A-Za-z])(\d{6})\d{8}(\d{3}[\dXx])(?![0-9A-Za-z])/g, '$1********$2');

  s = s.replace(/([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    '$1***@$2');

  s = s.replace(/(?<![0-9A-Za-z])(\d{4})\d{8,11}(\d{4})(?![0-9A-Za-z])/g, '$1 **** **** $2');

  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => codes[Number(i)] || '');
}

module.exports = { maskSensitive };
