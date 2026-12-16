import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const API = process.env.CORBOT_API ?? 'http://localhost:8787';

/**
 * noVNC 1.7.0's Tight palette filter keeps its palette when a palette rectangle is empty (zero
 * width or height): the next palette rectangle then decodes its palette header as pixel data, the
 * stream loses its place and the session dies with "Error decoding rect" (noVNC #2110). The runtime
 * close of the screen the user saw was this. Patch the decoder until the dependency ships the fix.
 */
function novncTightPaletteFix(): Plugin {
  const empty = /(const rowSize = Math\.floor\(\(width \* bpp \+ 7\) \/ 8\);\s+const uncompressedSize = rowSize \* height;\s+let data;\s+if \(uncompressedSize === 0\) \{\s+)return true;/;
  return {
    name: 'novnc-tight-palette-fix',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@novnc/novnc') || !/core\/decoders\/tight\.js(\?|$)/.test(id)) return null;
      if (!empty.test(code)) {
        if (code.includes('_paletteFilter')) console.warn('[novnc-tight-palette-fix] pattern not found; noVNC may have changed, check the fix upstream');
        return null;
      }
      return { code: code.replace(empty, '$1this._numColors = 0; return true;'), map: null };
    },
  };
}

export default defineConfig({
  plugins: [novncTightPaletteFix(), react()],
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('../server/src', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API, changeOrigin: false, ws: true },
    },
  },
  // noVNC uses top-level await, so target ES2022+.
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
});
