import { defineConfig } from 'vite';

// Em desenvolvimento e no preview, o WebSocket /ws vai para o servidor do chat (porta 3003).
const proxy = { '/ws': { target: 'ws://127.0.0.1:3003', ws: true } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
});
