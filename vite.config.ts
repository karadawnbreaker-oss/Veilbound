import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Keep both CSS transformation and React's JSX/refresh integration in Vite's
// development and production pipelines.
export default defineConfig({
  plugins: [react(), tailwindcss()],
});
