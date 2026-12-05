import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.resolve(root, 'src/assets');
const backend = process.env.JZ_BACKEND || 'http://127.0.0.1:8787';

// 开发时直接由 Vite 提供 src/assets 下的静态文件，API 反向代理到本机后端。
// 生产构建走 build.mjs，产物写入 ../src/assets 和 ../src/webui.html。
function localAssets() {
  return {
    name: 'local-assets',
    configureServer(server: any) {
      server.middlewares.use('/assets', async (req: any, res: any, next: any) => {
        const pathname = decodeURIComponent(String(req.url || '').split('?')[0]).replace(/^\/+/, '');
        const file = path.resolve(assetsDir, pathname);
        if (!file.startsWith(assetsDir + path.sep)) return next();
        try {
          const data = await readFile(file);
          const type = ({
            '.js': 'text/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.png': 'image/png',
            '.svg': 'image/svg+xml',
            '.json': 'application/json; charset=utf-8',
            '.woff2': 'font/woff2',
            '.ttf': 'font/ttf',
          } as Record<string, string>)[path.extname(file)] || 'application/octet-stream';
          res.setHeader('Content-Type', type);
          res.end(data);
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localAssets()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '^/\\?(?:token|ticket)=': { target: backend, changeOrigin: true },
    },
  },
});
