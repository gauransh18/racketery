// Build static files for Cloudflare: public/ plus the Three.js build, laid out at the same
// URLs the Node server uses, so the pages need no changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), DIST, { recursive: true });
// /c serves the phone page (Node routes /c to controller.html; static hosting uses c.html).
fs.copyFileSync(path.join(DIST, 'controller.html'), path.join(DIST, 'c.html'));
const threeOut = path.join(DIST, 'vendor/three/build');
fs.mkdirSync(threeOut, { recursive: true });
for (const f of ['three.module.js', 'three.core.js']) {
  fs.copyFileSync(path.join(ROOT, 'node_modules/three/build', f), path.join(threeOut, f));
}
// Cache-busting: stamp every JS/CSS reference with a build version, so a browser can never
// combine an old cached module with new ones right after a deploy (module URLs differ per build).
import('node:crypto').then(({ createHash }) => {
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); f.isDirectory() ? walk(p) : files.push(p); } };
  walk(DIST);
  const hash = createHash('sha1');
  for (const f of files.sort()) hash.update(fs.readFileSync(f));
  const v = hash.digest('hex').slice(0, 10);
  const stamp = (src) => src
    // import ... from './x.js' | '/shared/x.js'   and   import('./x.js')
    .replace(/((?:from|import)\s*\(?\s*['"])((?:\.{1,2}\/|\/)[^'"?]+\.js)(['"])/g, `$1$2?v=${v}$3`)
    // <script src>, <link href>, and the import map
    .replace(/((?:src|href)=")(\/[^"?]+\.(?:js|css))(")/g, `$1$2?v=${v}$3`)
    .replace(/("three":\s*")([^"?]+\.js)(")/g, `$1$2?v=${v}$3`);
  let n = 0;
  for (const f of files) {
    if (!/\.(js|html)$/.test(f)) continue;
    const before = fs.readFileSync(f, 'utf8'), after = stamp(before);
    if (after !== before) { fs.writeFileSync(f, after); n++; }
  }
  console.log(`built dist/ for Cloudflare (version ${v}, ${n} files stamped)`);
});
