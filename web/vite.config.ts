import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import postcss from 'postcss';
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

/**
 * Touch screens emulate :hover on tap: the hover background then stays on screen as a grey
 * rectangle until something else is tapped (sticky hover). Every :hover rule is therefore wrapped
 * in @media (hover: hover), so hover styles only reach devices with a real pointer; selectors that
 * also match without :hover keep working everywhere. Controls that were revealed on hover are
 * made visible on touch by the (hover: none) rules in styles/responsive.css.
 */
function hoverOnly(): any {
  const split = (selector: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of selector) {
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };
  return {
    postcssPlugin: 'hover-only',
    Once(root: any) {
      root.walkRules((rule: any) => {
        if (!rule.selector || !rule.selector.includes(':hover')) return;
        for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
          if (p.type === 'atrule' && p.name === 'media' && /hover\s*:\s*hover/.test(p.params)) return;
        }
        const parts = split(rule.selector);
        const hover = parts.filter((s) => s.includes(':hover'));
        const rest = parts.filter((s) => !s.includes(':hover'));
        if (!hover.length) return;
        const media = postcss.atRule({ name: 'media', params: '(hover: hover)' });
        media.append(rule.clone({ selector: hover.join(', ') }));
        if (rest.length) {
          rule.selector = rest.join(', ');
          rule.after(media);
        } else {
          rule.replaceWith(media);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [novncTightPaletteFix(), react()],
  css: { postcss: { plugins: [hoverOnly()] } },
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
