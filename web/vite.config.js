import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:5180', '/files': 'http://localhost:5180', '/styles': 'http://localhost:5180' } },
  build: { outDir: 'dist', chunkSizeWarningLimit: 800 },
});
