// 静态演示版 Studio 构建配置（部署到 GitHub Pages 的 /studio/ 子路径）。
// - 只打包纯前端（不加载 vite.config.js 里的本地 Node API 中间件 / 夹具初始化）；
// - base './'：产物内的脚本、样式、worker、动态 chunk 全部相对路径，可放在任意子路径；
// - define __DT_DEMO__ = true：启用 src/editor/demoEnv.js 的演示开关与 src/demo/demoBackend.js
//   浏览器内后端（/api/* 本地应答 + localStorage 保存场景）；
// - 产物输出 studio/dist-demo，由 .github/workflows/pages.yml 拷贝到 viewer/dist/studio/。
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STUDIO = path.dirname(fileURLToPath(import.meta.url));
const VIEWER = path.resolve(STUDIO, '..', 'viewer');

export default defineConfig({
  base: './',
  plugins: [vue()],
  define: { __DT_DEMO__: 'true' },
  resolve: {
    alias: { '@viewer': VIEWER },
    dedupe: ['@babylonjs/core', '@babylonjs/loaders', 'vue'],
  },
  build: {
    target: 'esnext',
    outDir: 'dist-demo',
    emptyOutDir: true,
    chunkSizeWarningLimit: 8000,
  },
});
