import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  let pkgVersion = '0.0.0';
  try {
    const pkgRaw = fs.readFileSync(
      path.resolve(import.meta.dirname, 'package.json'),
      'utf8',
    );
    const parsed = JSON.parse(pkgRaw) as {version?: string};
    if (parsed.version && parsed.version !== '0.0.0') {
      pkgVersion = parsed.version;
    }
  } catch {
    // keep fallback
  }

  return {
    define: {
      __APP_VERSION__: JSON.stringify(pkgVersion),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          lang: 'en',
          dir: 'ltr',
          name: 'KitabSuno — Offline Book & Document Reader',
          short_name: 'KitabSuno',
          description:
            'Read and listen to PDF, EPUB, DOCX, TXT, and scanned English, Urdu, and Arabic books completely offline on your device.',
          categories: ['books', 'education', 'productivity', 'utilities'],
          theme_color: '#FAF8F2',
          background_color: '#F6F3EB',
          display: 'standalone',
          orientation: 'any',
          prefer_related_applications: false,
          start_url: '/',
          scope: '/',
          screenshots: [
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              form_factor: 'narrow',
              label: 'KitabSuno Offline Book & Read-Aloud Reader',
            },
          ],
          shortcuts: [
            {
              name: 'Open Document Library',
              short_name: 'Library',
              url: '/',
              icons: [
                {
                  src: '/pwa-192x192.png',
                  sizes: '192x192',
                  type: 'image/png',
                },
              ],
            },
          ],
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
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          globPatterns: [
            '**/*.{js,css,html,ico,jpg,png,svg,ttf,woff,woff2,mjs,wasm,traineddata}',
          ],
          globIgnores: ['assets/aistudio/**', 'src/assets/**', 'pdfjs/pdf.worker*'],
          navigateFallbackDenylist: [/^\/\.well-known\//, /^\/api\//],
          runtimeCaching: [
            {
              urlPattern: /^\/(pdfjs\/(cmaps|iccs|standard_fonts|wasm)|tesseract|tessdata|fonts)\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'kitabsuno-offline-assets-v2',
                expiration: {
                  maxEntries: 320,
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
          enabled: false,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets-and-prune-chat-uploads',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {
              recursive: true,
              force: true,
              filter: (srcPath: string) => {
                const base = path.basename(srcPath);
                if (
                  base.startsWith('kitabsuno_app_icon_') ||
                  base.startsWith('kitabsuno_brand_banner_') ||
                  base.startsWith('lafzora_')
                ) {
                  return false;
                }
                return true;
              },
            });
          }
          // Remove private uploaded chat attachments from the published bundle
          const distUploads = path.resolve(distDir, 'assets/aistudio');
          if (fs.existsSync(distUploads)) {
            fs.rmSync(distUploads, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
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
