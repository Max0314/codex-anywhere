import { defineConfig } from 'vite';
import { retainPreviousAssets } from './web/retain-assets';
import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const pdfPackage = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const pdfAssets = 'pdf-preview-assets';

export default defineConfig(({ command }) => ({
  root: 'web',
  define: {
    __PDF_ASSET_ROOT__: JSON.stringify(command === 'serve'
      ? '/@fs/' + pdfPackage.replace(/\\/g, '/') + '/' : '/' + pdfAssets + '/'),
  },
  plugins: [react(), {
    name: 'compressed-web-assets',
    apply: 'build',
    writeBundle(options, bundle) {
      // Compress public assets once at build time, not on the relay's request path.
      for (const asset of Object.values(bundle)) {
        if (!/\.(?:m?js|css|svg)$/.test(asset.fileName)) continue;
        const file = resolve(options.dir!, asset.fileName);
        const source = readFileSync(file);
        if (source.length < 1024) continue;
        const variants = [
          ['gz', gzipSync(source, { level: 9 })],
          ['br', brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })],
        ] as const;
        for (const [extension, compressed] of variants) {
          if (compressed.length < source.length) {
            writeFileSync(`${file}.${extension}`, compressed);
          }
        }
      }
      retainPreviousAssets(resolve(options.dir!, 'assets'), resolve('web/.previous-assets'));
    },
  }, {
    name: 'pdf-preview-assets',
    apply: 'build',
    generateBundle() {
      const files = ['LICENSE'];
      for (const directory of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
        for (const file of readdirSync(resolve(pdfPackage, directory), { withFileTypes: true })) {
          if (file.isFile()) files.push(directory + '/' + file.name);
        }
      }
      for (const file of files) {
        this.emitFile({
          type: 'asset', fileName: pdfAssets + '/' + file, source: readFileSync(resolve(pdfPackage, file)),
        });
      }
    },
  }],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: {
      '/config.js': { target: 'http://127.0.0.1:3300' },
      '/ws': { target: 'ws://127.0.0.1:3300', ws: true },
    },
  },
}));
