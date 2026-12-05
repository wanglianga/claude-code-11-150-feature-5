import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 浏览器元胞工作台：纯前端静态构建，产物可由任意静态服务器 / nginx 托管。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
