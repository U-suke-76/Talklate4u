import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

function copyOverlayPlugin() {
  return {
    name: 'copy-overlay',
    closeBundle() {
      const srcDir = resolve(import.meta.dirname, 'src/overlay');
      const destDir = resolve(import.meta.dirname, '.vite/build/overlay');
      if (existsSync(srcDir)) {
        cpSync(srcDir, destDir, { recursive: true, force: true });
      }
    },
  };
}

// https://vitejs.dev/config
export default defineConfig({
  plugins: [copyOverlayPlugin()],
  build: {
    lib: {
      entry: 'src/main.ts',
      formats: ['es'],
      fileName: 'main',
    },
    commonjsOptions: {
      ignoreDynamicRequires: true,
    },
    rollupOptions: {
      external: [
        'electron',
        'nodejs-whisper',
        'sherpa-onnx-node',
        'onnxruntime-web',
        'bufferutil',
        'utf-8-validate',
        'express',
        'socket.io',
      ],
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: '[name]-[hash].js',
        banner: `
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import { fileURLToPath as __fileURLToPath } from 'node:url';
import { dirname as __dirnameFn } from 'node:path';
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __dirnameFn(__filename);
`,
      },
    },
    minify: false,
    sourcemap: false,
  },
});
