import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The formula engine finds its WebAssembly file next to itself, which bundling in advance breaks.
  optimizeDeps: { exclude: ['@ironcalc/wasm-xlsx'] },
  // The API is reached through the same origin, as in production, so no CORS is needed.
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4000' } },
});
