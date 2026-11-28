// Runs the backend (with --watch) and the Vite dev server together; Ctrl+C stops both.
import { spawn } from 'node:child_process';

const SERVER_PORT = process.env.SERVER_PORT ?? '3300';
const env = { ...process.env, SERVER_PORT, SERVE_STATIC: '0' };
const procs = [
  spawn(process.execPath, ['--watch-path=server', 'server/index.ts'], { stdio: 'inherit', env }),
  spawn('npx', ['vite'], { stdio: 'inherit', env }),
];
const stop = (code = 0) => {
  for (const p of procs) p.kill('SIGTERM');
  process.exit(code);
};
for (const p of procs) p.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
