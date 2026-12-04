import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:7337', changeOrigin: false } },
  },
  build: { target: 'es2022' },
});
