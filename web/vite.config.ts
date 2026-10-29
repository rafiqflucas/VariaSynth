/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The ASP.NET Core API serves the built app from its wwwroot folder.
// During development, `npm run dev` proxies /api to the API on port 5080.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../src/VariaSynth.Api/wwwroot',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5080',
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
