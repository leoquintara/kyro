import { defineConfig } from 'vite';
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
    // Windows: sin esto vite watchea src-tauri/target — miles de artefactos
    // de cargo con locks — y muere con EBUSY tumbando todo tauri dev
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: 'index.html',
        config: 'config.html',
      },
    },
  },
});
