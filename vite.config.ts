import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the same build works on GitHub Pages (/repo-name/), any static host, or a local preview.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'safari15', outDir: 'dist' },
});
