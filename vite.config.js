import { defineConfig } from 'vite'

// Served from the Vercel root and from the GitHub Pages mirror at /blindfill/, so every asset URL stays relative.
export default defineConfig({
  root: 'web',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    // The Zama FHE runtime ships large WASM chunks; they load only after a wallet connects.
    chunkSizeWarningLimit: 6000,
  },
  worker: { format: 'es' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
})
