import { defineConfig } from 'vite';
export default defineConfig({
  // Pre-bundling breaks maplibre's web worker URL in dev ("Worker failed to load").
  // Keep fonts as real files (a data: font would need a looser Content Security Policy).
  build: { assetsInlineLimit: 0 },
  optimizeDeps: { exclude: ['maplibre-gl'] },
  // API_PORT lets the end-to-end tests run their own API next to the dev one.
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.API_PORT ?? 8787}`,
        // Tell the API whether the browser really is on this computer. The API always sees the proxy (a local program), so
        // without this a phone on the same Wi-Fi would look "local" to it. The header is set here for every request and
        // replaces anything the browser sent under that name. (The dev login only works when it says "1".)
        configure: proxy => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const a = req.socket.remoteAddress ?? '';
            proxyReq.setHeader('x-gapmap-client-local', a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' ? '1' : '0');
          });
        },
      },
    },
  },
});
