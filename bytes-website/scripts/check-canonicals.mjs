// Every address in the sitemap must be a page that names that same address as its canonical one, and no
// public page may link to an address of a legal page that only redirects (Cloudflare serves x.html at /x).
// Run after `vite build`.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const SITE = 'https://web.bytesfx.com';
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };

const locs = [...readFileSync(join(dist, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => m[1]);
check(locs.length > 0, 'the sitemap lists nothing');
for (const loc of locs) {
    const path = loc.slice(SITE.length);
    check(loc.startsWith(`${SITE}/`), `${loc} is not on ${SITE}`);
    check(!path.endsWith('.html'), `${loc} only redirects`);
    const file = join(dist, path.endsWith('/') ? `${path}index.html` : `${path.replace(/\.html$/, '')}.html`);
    if (!existsSync(file)) { check(false, `${loc} has no page`); continue; }
    const page = readFileSync(file, 'utf8');
    check(page.match(/<link rel="canonical" href="([^"]*)"/)?.[1] === loc, `${loc} does not name itself as canonical`);
    const og = page.match(/<meta property="og:url" content="([^"]*)"/)?.[1];
    check(!og || og === loc, `${loc} has another og:url: ${og}`);
}

// widget.js runs on customers' websites and keeps the address it has, which still redirects
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
for (const file of files(dist)) {
    const name = relative(dist, file).replace(/\\/g, '/');
    if (!/\.(html|js)$/.test(name) || name === 'widget.js' || name.startsWith('dashboard/')) continue;
    const old = readFileSync(file, 'utf8').match(/href=\\?["']\/(privacy-policy|cookie-policy|terms-of-service|data-deletion)\.html/g);
    check(!old, `${name} links to a redirecting address (${old?.length}x)`);
}

if (failures.length) {
    console.error(failures.map(f => `FAIL ${f}`).join('\n'));
    process.exit(1);
}
console.log(`Canonical check passed: ${locs.length} sitemap pages.`);
