import { build } from 'esbuild';
import { readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// 构建策略：JS/CSS 不再内联进 webui.html，而是拆成带内容哈希的独立文件。
// 原因：单文件 900KB 每次打开都要从源站（家里）经隧道整个传一遍；
// 拆开之后 HTML 只有几 KB，app.<hash>.js/css 能走 Cloudflare 边缘缓存
// （.js/.css 是 Cloudflare 默认缓存的扩展名），手机端第二次打开基本不再回源。
const root = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.join(root, '../src/assets');

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/main.tsx'],
  bundle: true,
  write: false,
  outdir: 'dist',
  minify: true,
  target: ['es2020'],
  format: 'iife',
  external: ['/assets/*'],
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
const javascript = result.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = result.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';

const hash = createHash('sha1').update(javascript).update(css).digest('hex').slice(0, 10);
const jsName = `app.${hash}.js`;
const cssName = `app.${hash}.css`;

await writeFile(path.join(assetsDir, jsName), javascript, 'utf8');
await writeFile(path.join(assetsDir, cssName), css, 'utf8');

// 清理旧产物，但保留最近两代：浏览器可能还缓存着 5 分钟前的 HTML，
// 它引用的旧 app.<hash>.js 一旦被删就会 404，整页白屏。
{
  const { stat } = await import('node:fs/promises');
  const olds = [];
  for (const name of await readdir(assetsDir)) {
    if (/^app\.[0-9a-f]{10}\.(js|css)$/.test(name) && name !== jsName && name !== cssName) {
      const st = await stat(path.join(assetsDir, name));
      olds.push({ name, mtime: st.mtimeMs });
    }
  }
  olds.sort((a, b) => b.mtime - a.mtime);
  for (const item of olds.slice(2)) {
    await unlink(path.join(assetsDir, item.name));
  }
}

const template = await readFile(path.join(root, 'index.html'), 'utf8');
const html = template
  .replace(/^[\t ]*<script type="module" src="\/src\/main\.tsx"><\/script>\r?\n/m, '')
  .replace('<!-- APP_STYLE -->', () => `<link rel="stylesheet" href="/assets/${cssName}">`)
  .replace('<!-- APP_SCRIPT -->', () => `<script src="/assets/${jsName}"></script>`);
await writeFile(path.join(root, '../src/webui.html'), html, 'utf8');
console.log(`React WebUI built: html ${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB, ${jsName} ${(Buffer.byteLength(javascript) / 1024).toFixed(1)} KiB, ${cssName} ${(Buffer.byteLength(css) / 1024).toFixed(1)} KiB`);
