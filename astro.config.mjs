// @ts-check
import { defineConfig } from 'astro/config';
import vue from '@astrojs/vue';

export default defineConfig({
  integrations: [vue()],
  build: { assets: 'admin/_astro' },
  markdown: { syntaxHighlight: false },
  devToolbar: { enabled: false },
  security: {
    csp: {
      directives: ["default-src 'self'", "img-src 'self' blob:", "base-uri 'none'", "object-src 'none'", "form-action 'self'", "frame-src 'self' https://challenges.cloudflare.com"],
      scriptDirective: { resources: ["'self'", 'https://challenges.cloudflare.com'] },
    },
  },
  server: { host: '127.0.0.1', port: 8787 },
  vite: {
    server: {
      proxy: { '/api': 'http://127.0.0.1:8788' },
      fs: { deny: ['.env', '.env.*', '.dev.vars*', '**/.wrangler/**', '**/.git/**', '*.{crt,pem}'] },
    },
  },
});
