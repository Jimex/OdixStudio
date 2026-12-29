import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {port: 1420, strictPort: true},
  // The app only ever runs in WebView2, which is as new as Edge.
  build: {target: 'edge120', chunkSizeWarningLimit: 8000},
  worker: {format: 'es'},
});
