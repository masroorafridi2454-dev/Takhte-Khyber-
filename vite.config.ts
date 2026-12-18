import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({ base: './', plugins: [react()],
  // while developing, forward the game connection to the local game server (npm run build:server && npm start)
  server: { proxy: { '/ws': { target: 'ws://localhost:8080', ws: true } } }, test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'] } });
