import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${process.env.ORION_TEST_PORT || 3101}` },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
