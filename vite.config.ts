import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI only talks to our backend (server/index.ts), which forwards an allowlist of Tempo
// endpoints. In dev, Vite proxies /api to it.
const BACKEND_URL = process.env.BACKEND_URL ?? `http://127.0.0.1:${process.env.SERVER_PORT ?? 3300}`;
// DEV_AS_EMAIL=you@example.com pretends to be signed in through the auth proxy, to try the
// backend with AUTH_EMAIL_HEADER=x-forwarded-email locally
const devHeaders = process.env.DEV_AS_EMAIL ? { 'x-forwarded-email': process.env.DEV_AS_EMAIL } : undefined;
const proxy = { '/api': { target: BACKEND_URL, headers: devHeaders } };

export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.PORT ?? 5173), strictPort: true, proxy },
  preview: { proxy },
});
