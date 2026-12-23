import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  let pkgVersion = '2.1.27';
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
          'voxbook-icon.jpg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          lang: 'en',
          dir: 'ltr',
          name: 'VoxBook — Offline Book & Document Reader',
          short_name: 'VoxBook',
          description:
            'Read and listen to PDF, EPUB, DOCX, TXT, and scanned books offline with smooth zoom, sentence highlighting, and natural English voice playback.',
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
              src: '/voxbook-icon.jpg',
              sizes: '1024x1024',
              type: 'image/jpeg',
              form_factor: 'narrow',
              label: 'VoxBook Offline Book & Read-Aloud Reader',
            },
          ],
          shortcuts: [
            {
              name: 'Open Document Library',
              short_name: 'Library',
              url: '/',
              icons: [
                {
                  src: '/voxbook-icon.jpg',
                  sizes: '1024x1024',
                  type: 'image/jpeg',
                },
              ],
            },
          ],
          icons: [
            {
              src: '/voxbook-icon.jpg',
              sizes: '1024x1024',
              type: 'image/jpeg',
              purpose: 'any',
            },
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
          globIgnores: ['assets/aistudio/**', 'src/assets/**'],
          navigateFallbackDenylist: [/^\/\.well-known\//, /^\/api\//],
          runtimeCaching: [
            {
              urlPattern: /^\/(pdfjs|tesseract|tessdata|fonts)\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'voxbook-offline-assets',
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
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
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
