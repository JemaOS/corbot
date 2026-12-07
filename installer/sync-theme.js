// Copy the app's look into the installer, so both always match: the design tokens, the base styles,
// the icon. Run before packaging (npm run sync-theme); the copies are not committed.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const copies = [
  ['web/src/styles/tokens.css', 'renderer/theme/tokens.css'],
  ['web/src/styles/base.css', 'renderer/theme/base.css'],
  ['assets/icon.svg', 'renderer/assets/icon.svg'],
  ['assets/icon.svg', 'assets/icon.svg'],
  ['web/public/pwa-512.png', 'assets/icon.png'],
  ['assets/icon.ico', 'assets/icon.ico'],
];

for (const [from, to] of copies) {
  const source = path.join(root, from);
  const target = path.join(__dirname, to);
  if (!fs.existsSync(source)) {
    console.warn(`skip ${from}: not found`);
    continue;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  console.log(`${from} -> installer/${to}`);
}
