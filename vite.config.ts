import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths: the build works at the domain root and under /<repo>/.
  base: './',
  server: { port: 5219 },
  worker: { format: 'es' },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
} as never);
