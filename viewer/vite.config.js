import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    chunkSizeWarningLimit: 6000,
    rollupOptions: {
      output: {
        // 把第三方依赖合并成少量 chunk：默认按模块切分会产生上千个小文件，
        // 浏览器需要发起数百个请求，弱网（GitHub Pages / 内网）下首屏会长时间空白。
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@babylonjs')) return 'vendor-babylon';
          if (id.includes('echarts') || id.includes('zrender')) return 'vendor-echarts';
          return 'vendor';
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 5180,
  },
});
