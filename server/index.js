/**
 * Inicia o chat. Variáveis de ambiente (veja .env.example): PORT, HOST, ALLOWED_ORIGINS, SERVE_STATIC
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChatServer } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const port = Number(process.env.PORT || 3003);
const host = process.env.HOST || '0.0.0.0';
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const staticDir = process.env.SERVE_STATIC === 'false' ? null : resolve(root, 'dist');

const { server } = createChatServer({ staticDir: staticDir && existsSync(staticDir) ? staticDir : null, allowedOrigins });
server.listen(port, host, () => {
  console.log(`Chat em http://localhost:${port} (WebSocket em /ws)`);
  if (staticDir && !existsSync(staticDir)) console.log('Interface não compilada: rode "npm run build" ou use "npm run dev".');
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
