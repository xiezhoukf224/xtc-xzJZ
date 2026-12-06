'use strict';

const { encodePNG } = require('./png');
const ttf = require('./ttf');

function parseColor(c) {
  if (Array.isArray(c)) {
    return [c[0] | 0, c[1] | 0, c[2] | 0, c.length > 3 ? Math.max(0, Math.min(255, c[3] | 0)) : 255];
  }
  const s = String(c == null ? '#000' : c).trim();
  if (s.charAt(0) === '#') {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      h = h.split('').map((ch) => ch + ch).join('');
    }
    if (h.length === 6) h += 'ff';
    if (h.length === 8) {
      const n = parseInt(h.slice(0, 6), 16);
      const a = parseInt(h.slice(6, 8), 16);
      if (Number.isFinite(n) && Number.isFinite(a)) {
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
      }
    }
    return [0, 0, 0, 255];
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/i);
  if (m) {
    const p = m[1].split(',').map((x) => Number(x.trim()));
    if (p.length >= 3 && p.slice(0, 3).every((x) => Number.isFinite(x))) {
      const a = p.length > 3 && Number.isFinite(p[3])
        ? Math.round(Math.max(0, Math.min(1, p[3])) * 255) : 255;
      return [p[0] | 0, p[1] | 0, p[2] | 0, a];
    }
  }
  return [0, 0, 0, 255];
}

function quadTo(out, x0, y0, cx, cy, x1, y1) {
  const d = Math.abs(x0 - 2 * cx + x1) + Math.abs(y0 - 2 * cy + y1);
  let steps = Math.ceil(Math.sqrt(d * 2));
  if (!(steps >= 1)) steps = 1;
  if (steps > 10) steps = 10;
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    const u = 1 - t;
    out.push(u * u * x0 + 2 * u * t * cx + t * t * x1,
      u * u * y0 + 2 * u * t * cy + t * t * y1);
  }
}

function flattenContour(pts, scale, out) {
  const n = pts.length;
  if (!n) return;
  const X = (p) => p.x * scale;
  const Y = (p) => -p.y * scale;
  let s = -1;
  for (let i = 0; i < n; i++) if (pts[i].on) { s = i; break; }

  if (s < 0) {
    const ax = (X(pts[n - 1]) + X(pts[0])) / 2;
    const ay = (Y(pts[n - 1]) + Y(pts[0])) / 2;
    out.push(ax, ay);
    let cx = ax;
    let cy = ay;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % n];
      const mx = (X(p) + X(q)) / 2;
      const my = (Y(p) + Y(q)) / 2;
      quadTo(out, cx, cy, X(p), Y(p), mx, my);
      cx = mx;
      cy = my;
    }
    return;
  }

  const startX = X(pts[s]);
  const startY = Y(pts[s]);
  out.push(startX, startY);
  let cx = startX;
  let cy = startY;
  let i = (s + 1) % n;
  let guard = 0;
  while (i !== s && guard++ <= n + 2) {
    const p = pts[i];
    if (p.on) {
      out.push(X(p), Y(p));
      cx = X(p);
      cy = Y(p);
      i = (i + 1) % n;
      continue;
    }
    const ni = (i + 1) % n;
    const nx = pts[ni];
    if (nx.on) {
      quadTo(out, cx, cy, X(p), Y(p), X(nx), Y(nx));
      cx = X(nx);
      cy = Y(nx);
      // 笔画被重复覆盖两遍，细笔画看着凭空变粗一倍）
      i = ni === s ? s : (ni + 1) % n;
    } else {
      const mx = (X(p) + X(nx)) / 2;
      const my = (Y(p) + Y(nx)) / 2;
      quadTo(out, cx, cy, X(p), Y(p), mx, my);
      cx = mx;
      cy = my;
      i = (i + 1) % n;
    }
  }
  if (Math.abs(cx - startX) > 1e-6 || Math.abs(cy - startY) > 1e-6) out.push(startX, startY);
}

const SUB = 4;

function rasterize(polys) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i += 2) {
      const x = poly[i];
      const y = poly[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const left = Math.floor(minX) - 1;
  const top = Math.floor(minY) - 1;
  const w = Math.ceil(maxX) + 1 - left;
  const h = Math.ceil(maxY) + 1 - top;
  if (w <= 0 || h <= 0 || w > 4096 || h > 4096) return null;

  const edges = [];
  for (const poly of polys) {
    const n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = poly[i * 2] - left;
      const y0 = poly[i * 2 + 1] - top;
      const x1 = poly[j * 2] - left;
      const y1 = poly[j * 2 + 1] - top;
      if (y0 === y1) continue;
      edges.push([x0, y0, x1, y1]);
    }
  }
  const alpha = new Uint8ClampedArray(w * h);
  if (!edges.length) return null;

  const cov = new Float32Array(w);
  for (let row = 0; row < h; row++) {
    let any = false;
    cov.fill(0);
    for (let s = 0; s < SUB; s++) {
      const sy = row + (s + 0.5) / SUB;
      const cross = [];
      for (let e = 0; e < edges.length; e++) {
        const ed = edges[e];
        const y0 = ed[1];
        const y1 = ed[3];
        if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
          const t = (sy - y0) / (y1 - y0);
          cross.push([ed[0] + t * (ed[2] - ed[0]), y1 > y0 ? 1 : -1]);
        }
      }
      if (cross.length < 2) continue;
      cross.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      let spanStart = 0;
      for (let k = 0; k < cross.length; k++) {
        const x = cross[k][0];
        if (wind === 0) spanStart = x;
        wind += cross[k][1];
        if (wind === 0) {
          let xa = spanStart < 0 ? 0 : spanStart;
          let xb = x > w ? w : x;
          if (xb <= xa) continue;
          any = true;
          const i0 = Math.floor(xa);
          const i1 = Math.floor(xb);
          if (i0 === i1) {
            if (i0 >= 0 && i0 < w) cov[i0] += xb - xa;
          } else {
            if (i0 >= 0 && i0 < w) cov[i0] += i0 + 1 - xa;
            const stop = Math.min(i1, w);
            for (let i = i0 + 1; i < stop; i++) cov[i] += 1;
            if (i1 < w) cov[i1] += xb - i1;
          }
        }
      }
    }
    if (!any) continue;
    const base = row * w;
    for (let i = 0; i < w; i++) {
      const c = cov[i];
      if (c > 0) alpha[base + i] = Math.round((c * 255) / SUB);
    }
  }
  return { w, h, left, top, alpha };
}

const maskCache = new Map();
const MASK_CACHE_MAX = 6000;

function glyphMask(font, fontId, gid, size) {
  const key = size + '|' + fontId + '|' + gid;
  const hit = maskCache.get(key);
  if (hit !== undefined) return hit;
  let mask = null;
  try {
    const contours = font.contours(gid);
    if (contours.length) {
      const scale = size / font.unitsPerEm;
      const polys = [];
      for (const c of contours) {
        const poly = [];
        flattenContour(c, scale, poly);
        if (poly.length >= 6) polys.push(poly);
      }
      if (polys.length) mask = rasterize(polys);
    }
  } catch (e) {
    mask = null;
  }
  if (maskCache.size > MASK_CACHE_MAX) maskCache.clear();
  maskCache.set(key, mask);
  return mask;
}

class Canvas {
  constructor(width, height, bg) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.data = Buffer.alloc(this.width * this.height * 4);
    const c = parseColor(bg || '#ffffff');
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = c[0];
      this.data[i + 1] = c[1];
      this.data[i + 2] = c[2];
      this.data[i + 3] = 255;
    }
    this.font = null;
    this.fontFile = '';
  }

  _fonts() {
    if (this.fonts) return this.fonts;
    const list = ttf.loadFonts({});
    if (!list || !list.length) {
      const err = new Error('这台机器上找不到可用的中文 TrueType 字体，评论长图功能不可用'
        + '（可设环境变量 JZ_COMMENT_FONT 指定 .ttf/.ttc 路径）');
      err.code = 'NO_FONT';
      throw err;
    }
    this.fonts = list;
    this.font = list[0].font;
    this.fontFile = list[0].file;
    return this.fonts;
  }

  _resolve(cp) {
    const list = this._fonts();
    for (let i = 0; i < list.length; i++) {
      const gid = list[i].font.gidOf(cp);
      if (gid) return { font: list[i].font, id: i, gid };
    }
    return null;
  }

  _blend(x, y, c, a) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    let av = a * (c[3] == null ? 1 : c[3] / 255);
    if (av <= 0) return;
    if (av > 1) av = 1;
    const i = (y * this.width + x) * 4;
    const d = this.data;
    if (av >= 1) {
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
      return;
    }
    const ia = 1 - av;
    d[i] = d[i] * ia + c[0] * av;
    d[i + 1] = d[i + 1] * ia + c[1] * av;
    d[i + 2] = d[i + 2] * ia + c[2] * av;
  }

  fillRect(x, y, w, h, color) {
    const c = parseColor(color);
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    const d = this.data;
    if (c[3] >= 255) {
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * this.width + x0) * 4;
        for (let xx = x0; xx < x1; xx++) {
          d[i] = c[0];
          d[i + 1] = c[1];
          d[i + 2] = c[2];
          i += 4;
        }
      }
      return;
    }
    const a = c[3] / 255;
    const ia = 1 - a;
    for (let yy = y0; yy < y1; yy++) {
      let i = (yy * this.width + x0) * 4;
      for (let xx = x0; xx < x1; xx++) {
        d[i] = d[i] * ia + c[0] * a;
        d[i + 1] = d[i + 1] * ia + c[1] * a;
        d[i + 2] = d[i + 2] * ia + c[2] * a;
        i += 4;
      }
    }
  }

  roundRect(x, y, w, h, radius, color) {
    const c = parseColor(color);
    const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
    if (r < 0.5) { this.fillRect(x, y, w, h, color); return; }
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(this.width, Math.ceil(x + w + 1));
    const y1 = Math.min(this.height, Math.ceil(y + h + 1));
    const ix0 = x + r;
    const iy0 = y + r;
    const ix1 = x + w - r;
    const iy1 = y + h - r;
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const px = xx + 0.5;
        const py = yy + 0.5;
        const nx = px < ix0 ? ix0 : (px > ix1 ? ix1 : px);
        const ny = py < iy0 ? iy0 : (py > iy1 ? iy1 : py);
        const dx = px - nx;
        const dy = py - ny;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const a = r + 0.5 - dist;
        if (a <= 0) continue;
        this._blend(xx, yy, c, a > 1 ? 1 : a);
      }
    }
  }

  circle(cx, cy, radius, color) {
    const c = parseColor(color);
    const x0 = Math.max(0, Math.floor(cx - radius - 1));
    const y0 = Math.max(0, Math.floor(cy - radius - 1));
    const x1 = Math.min(this.width, Math.ceil(cx + radius + 1));
    const y1 = Math.min(this.height, Math.ceil(cy + radius + 1));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const dx = xx + 0.5 - cx;
        const dy = yy + 0.5 - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        const a = radius + 0.5 - d;
        if (a <= 0) continue;
        this._blend(xx, yy, c, a > 1 ? 1 : a);
      }
    }
  }

  hline(x, y, w, color) {
    this.fillRect(x, y, w, 1, color);
  }

  polygon(points, color) {
    const poly = [];
    for (const p of points) poly.push(p[0], p[1]);
    if (poly.length < 6) return;
    const mask = rasterize([poly]);
    if (!mask) return;
    this._blit(mask, mask.left, mask.top, parseColor(color));
  }

  _blit(mask, x, y, c) {
    const { w, h, alpha } = mask;
    const d = this.data;
    const ca = c[3] == null ? 1 : c[3] / 255;
    for (let yy = 0; yy < h; yy++) {
      const ty = y + yy;
      if (ty < 0 || ty >= this.height) continue;
      const srow = yy * w;
      let i = (ty * this.width + x) * 4;
      for (let xx = 0; xx < w; xx++) {
        const tx = x + xx;
        if (tx >= 0 && tx < this.width) {
          const a = alpha[srow + xx] * ca;
          if (a) {
            if (a >= 255) {
              d[i] = c[0];
              d[i + 1] = c[1];
              d[i + 2] = c[2];
            } else {
              const f = a / 255;
              const ia = 1 - f;
              d[i] = d[i] * ia + c[0] * f;
              d[i + 1] = d[i + 1] * ia + c[1] * f;
              d[i + 2] = d[i + 2] * ia + c[2] * f;
            }
          }
        }
        i += 4;
      }
    }
  }

  drawImage(img, dx, dy, dw, dh, opt) {
    const o = opt || {};
    if (!img || !img.rgba || !img.width || !img.height) return;
    if (!(dw >= 0.5) || !(dh >= 0.5)) return;
    const sw = img.width;
    const sh = img.height;
    const src = img.rgba;
    const alphaMul = o.alpha == null ? 1 : Math.max(0, Math.min(1, o.alpha));

    let sx = 0;
    let sy = 0;
    let sW = sw;
    let sH = sh;
    if ((o.fit || 'cover') === 'cover') {
      const dAsp = dw / dh;
      if (sw / sh > dAsp) { sW = sh * dAsp; sx = (sw - sW) / 2; }
      else { sH = sw / dAsp; sy = (sh - sH) / 2; }
    }

    const radius = o.circle ? Math.min(dw, dh) / 2 : Math.max(0, o.round || 0);
    const x0 = Math.max(0, Math.floor(dx));
    const y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(this.width, Math.ceil(dx + dw));
    const y1 = Math.min(this.height, Math.ceil(dy + dh));
    if (x1 <= x0 || y1 <= y0) return;
    const cols = x1 - x0;

    const ix0 = new Int32Array(cols);
    const ix1 = new Int32Array(cols);
    const fx = new Float32Array(cols);
    for (let i = 0; i < cols; i++) {
      let f = sx + (((x0 + i + 0.5) - dx) / dw) * sW - 0.5;
      if (f < 0) f = 0;
      if (f > sw - 1) f = sw - 1;
      const i0 = Math.floor(f);
      ix0[i] = i0;
      ix1[i] = i0 + 1 < sw ? i0 + 1 : i0;
      fx[i] = f - i0;
    }

    const d = this.data;
    const W = this.width;
    for (let yy = y0; yy < y1; yy++) {
      const py = yy + 0.5;
      let f = sy + ((py - dy) / dh) * sH - 0.5;
      if (f < 0) f = 0;
      if (f > sh - 1) f = sh - 1;
      const i0 = Math.floor(f);
      const i1 = i0 + 1 < sh ? i0 + 1 : i0;
      const fy = f - i0;
      const row0 = i0 * sw * 4;
      const row1 = i1 * sw * 4;
      for (let i = 0; i < cols; i++) {
        const xx = x0 + i;
        const px = xx + 0.5;
        let cov = 1;
        if (radius > 0) {
          const nx = px < dx + radius ? dx + radius
            : (px > dx + dw - radius ? dx + dw - radius : px);
          const ny = py < dy + radius ? dy + radius
            : (py > dy + dh - radius ? dy + dh - radius : py);
          const ddx = px - nx;
          const ddy = py - ny;
          cov = radius + 0.5 - Math.sqrt(ddx * ddx + ddy * ddy);
          if (cov <= 0) continue;
          if (cov > 1) cov = 1;
        }
        const a = ix0[i];
        const b = ix1[i];
        const t = fx[i];
        const p00 = row0 + a * 4;
        const p01 = row0 + b * 4;
        const p10 = row1 + a * 4;
        const p11 = row1 + b * 4;
        const w00 = (1 - t) * (1 - fy);
        const w01 = t * (1 - fy);
        const w10 = (1 - t) * fy;
        const w11 = t * fy;
        const sa = (src[p00 + 3] * w00 + src[p01 + 3] * w01
          + src[p10 + 3] * w10 + src[p11 + 3] * w11) / 255;
        const av = cov * alphaMul * sa;
        if (av <= 0) continue;
        const r = src[p00] * w00 + src[p01] * w01 + src[p10] * w10 + src[p11] * w11;
        const g = src[p00 + 1] * w00 + src[p01 + 1] * w01 + src[p10 + 1] * w10 + src[p11 + 1] * w11;
        const bl = src[p00 + 2] * w00 + src[p01 + 2] * w01 + src[p10 + 2] * w10 + src[p11 + 2] * w11;
        const o4 = (yy * W + xx) * 4;
        if (av >= 1) {
          d[o4] = r; d[o4 + 1] = g; d[o4 + 2] = bl;
        } else {
          const ia = 1 - av;
          d[o4] = d[o4] * ia + r * av;
          d[o4 + 1] = d[o4 + 1] * ia + g * av;
          d[o4 + 2] = d[o4 + 2] * ia + bl * av;
        }
      }
    }
  }

  // 其它缺字（比如字体没覆盖到的生僻字）给半个字宽的空位，免得后面的字叠上去
  charWidth(ch, size, bold) {
    const cp = ch.codePointAt(0);
    const hit = this._resolve(cp);
    const w = hit ? hit.font.advance(hit.gid) * (size / hit.font.unitsPerEm) : (cp >= 0x1f000 ? 0 : size * 0.5);
    return w + (bold ? 1 : 0);
  }

  measure(text, size, bold) {
    let w = 0;
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      const hit = this._resolve(cp);
      w += hit ? hit.font.advance(hit.gid) * (size / hit.font.unitsPerEm) : (cp >= 0x1f000 ? 0 : size * 0.5);
    }
    if (bold) w += String(text).length;
    return w;
  }

  text(text, x, y, opt) {
    const o = opt || {};
    const size = o.size || 26;
    const bold = !!o.bold;
    const c = parseColor(o.color || '#222222');
    let pen = x;
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      const hit = this._resolve(cp);
      const adv = hit
        ? hit.font.advance(hit.gid) * (size / hit.font.unitsPerEm)
        : (cp >= 0x1f000 ? 0 : size * 0.5);
      if (hit) {
        const mask = glyphMask(hit.font, hit.id, hit.gid, size);
        if (mask) {
          const gx = Math.round(pen + mask.left);
          const gy = Math.round(y + mask.top);
          this._blit(mask, gx, gy, c);
          if (bold) this._blit(mask, gx + 1, gy, c);
        }
      }
      pen += adv;
    }
    return pen - x + (bold ? 1 : 0);
  }

  wrap(text, size, maxWidth, bold) {
    const out = [];
    const src = String(text == null ? '' : text);
    for (const para of src.split('\n')) {
      if (!para) { out.push(''); continue; }
      const tokens = tokenize(para);
      let line = '';
      let lineW = 0;
      for (const tk of tokens) {
        const w = this.measure(tk, size, bold);
        if (line && lineW + w > maxWidth) {
          if (NO_LINE_START.test(tk)) {
            line += tk;
            lineW += w;
            continue;
          }
          out.push(line);
          line = tk === ' ' ? '' : tk;
          lineW = line === tk ? w : 0;
          continue;
        }
        if (!line && w > maxWidth) {
          let buf = '';
          for (const ch of tk) {
            const cw = this.measure(ch, size, bold);
            if (buf && this.measure(buf + ch, size, bold) > maxWidth) {
              out.push(buf);
              buf = ch;
            } else buf += ch;
          }
          line = buf;
          lineW = this.measure(buf, size, bold);
          continue;
        }
        line += tk;
        lineW += w;
      }
      out.push(line);
    }
    return out;
  }

  toPNG(level) {
    return encodePNG(this.width, this.height, this.data, { level });
  }
}

const NO_LINE_START = /^[，。！？；：、）】》」』”’%…—,.!?;:)\]}>]$/;

function tokenize(s) {
  const out = [];
  let word = '';
  const isCJK = (cp) => (cp >= 0x2e80 && cp <= 0x9fff)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xff00 && cp <= 0xffef)
    || (cp >= 0x3000 && cp <= 0x303f);
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === ' ') {
      if (word) { out.push(word); word = ''; }
      out.push(' ');
      continue;
    }
    if (isCJK(cp) || cp === 0x200b) {
      if (word) { out.push(word); word = ''; }
      out.push(ch);
      continue;
    }
    word += ch;
  }
  if (word) out.push(word);
  return out;
}

module.exports = { Canvas, parseColor, glyphMask, tokenize, NO_LINE_START };
