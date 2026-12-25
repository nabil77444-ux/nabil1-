import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ command, mode }) => {
  const isProd = mode === 'production' || command === 'build';
  const buildNumber = Number.parseInt(
    String(process.env.APP_BUILD_NUMBER || process.env.VITE_APP_BUILD_NUMBER || '0').trim(),
    10
  ) || 0;
  const nativeVersion = String(
    process.env.APP_NATIVE_VERSION || process.env.VITE_NATIVE_VERSION || '2.1.0'
  ).trim();
  const githubRepo = String(
    process.env.VITE_GITHUB_REPO || process.env.GITHUB_REPOSITORY || ''
  ).trim();
  return {
    define: {
      __APP_BUILD_NUMBER__: JSON.stringify(buildNumber),
      __APP_NATIVE_VERSION__: JSON.stringify(nativeVersion),
      __GITHUB_REPO__: JSON.stringify(githubRepo),
    },
    plugins: [
      react(),
      tailwindcss(),
      ...(command === 'build'
        ? [
            VitePWA({
        registerType: 'autoUpdate',
        manifestFilename: 'manifest.json',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'assets/webp/*.webp',
        ],
        manifest: {
          id: '/',
          name: 'كروت طيبة نت — شبكة طيبة نت اللاسلكية',
          short_name: 'طيبة نت',
          description: 'النظام التجاري والمحاسبي المتكامل لإدارة وبيع كروت شبكة طيبة نت اللاسلكية.',
          dir: 'rtl',
          lang: 'ar',
          theme_color: '#1A365D',
          background_color: '#0F172A',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
          globIgnores: ['**/pdf.worker*', '**/tesseract*'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          // Disable dev-mode SW registration to prevent vite-plugin-pwa from calling
          // import.meta.hot.send() when WebSocket HMR is unavailable in cloud preview iframes.
          // Production builds (`npm run build`) always generate the full PWA manifest & SW.
          enabled: false,
        },
            }),
          ]
        : []),
      // Guard Vite 8 @vite/client ws.send() when HMR WebSocket is disabled or unavailable
      {
        name: 'guard-vite-client-ws-send',
        apply: 'serve',
        transform(code: string, id: string) {
          if (id.includes('vite/dist/client/client.mjs') || id.includes('@vite/client')) {
            return code.replace(
              'ws.send(JSON.stringify(data));',
              'if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));'
            );
          }
          return null;
        },
      },
      // Copies src/assets into dist/ if present.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    esbuild: isProd
      ? {
          drop: ['console', 'debugger'],
          legalComments: 'none',
        }
      : undefined,
    build: {
      emptyOutDir: true,
      target: ['es2019', 'chrome61'],
      sourcemap: false,
      minify: 'esbuild',
      cssCodeSplit: true,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/firebase/')) {
              return 'vendor-firebase';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
            if (id.includes('node_modules/jspdf/') || id.includes('node_modules/html2canvas/')) {
              return 'vendor-export';
            }
            if (id.includes('node_modules/xlsx/')) {
              return 'vendor-xlsx';
            }
            if (id.includes('node_modules/pdfjs-dist/')) {
              return 'vendor-pdf';
            }
            if (id.includes('node_modules/tesseract.js/')) {
              return 'vendor-ocr';
            }
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
