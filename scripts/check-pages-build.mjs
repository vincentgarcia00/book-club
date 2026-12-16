import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function approvedBase(raw) {
  if (!raw) throw new Error('SITE_BASE_URL is required');
  const u = new URL(raw);
  if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost','127.0.0.1'].includes(u.hostname))) ||
      u.username || u.password || u.search || u.hash || !u.pathname.endsWith('/')) {
    throw new Error('SITE_BASE_URL must be a clean HTTPS base ending in / (HTTP is allowed only for local development)');
  }
  return u;
}

const filesRecursively = async dir => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(async e => {
  const p = resolve(dir, e.name);
  if (e.isSymbolicLink()) throw new Error('Unexpected symlink in static assets');
  return e.isDirectory() ? filesRecursively(p) : [p];
}))).flat();

export async function checkPagesBuild({ siteBase, buildDir = 'build', publicDir = 'public', baselineDir }) {
  const base = approvedBase(siteBase);
  const build = resolve(buildDir);
  const pub = resolve(publicDir);
  const manifest = JSON.parse(await readFile(resolve(build, 'asset-manifest.json'), 'utf8'));
  const html = await readFile(resolve(build, 'index.html'), 'utf8');
  if (!Array.isArray(manifest.entrypoints) || !manifest.entrypoints.length) throw new Error('No production entrypoints');
  const assets = [...Object.values(manifest.files ?? {}), ...manifest.entrypoints,
    ...[...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(s => /static\//.test(s))];
  for (const target of new Set(assets)) {
    if (typeof target !== 'string') throw new Error('Invalid asset URL');
    const u = new URL(target, base);
    if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname)) {
      throw new Error(`Asset escapes approved Pages site base: ${u.pathname}`);
    }
    const path = resolve(build, decodeURIComponent(u.pathname.slice(base.pathname.length)));
    if (!path.startsWith(build + sep) || !(await stat(path)).isFile()) throw new Error('Manifest asset missing or outside build');
  }
  const allow = new Set(['books.json','config.json','libraries.json','readerStats.json','stats.json']);
  for (const file of await filesRecursively(build)) {
    const path = relative(build, file).split(sep).join('/');
    if (path.startsWith('cache/')) {
      const name = path.slice(6);
      if (!allow.has(name)) throw new Error('Unexpected public cache asset: ' + name);
      const bytes = await readFile(file);
      if (!bytes.equals(await readFile(resolve(pub, path)))) throw new Error('Built cache differs from public source: ' + name);
      if (baselineDir && name !== 'config.json' && !bytes.equals(await readFile(resolve(baselineDir, path)))) {
        throw new Error('Built cache differs from synced baseline: ' + name);
      }
    } else if (/\.json$/i.test(path) && !['manifest.json','asset-manifest.json'].includes(path)) {
      throw new Error('Unexpected JSON in built site: ' + path);
    }
    if (/(?:^|\/)(?:catalog|ratings|fixtures?|backend)(?:[._/-]|$)/i.test(path)) {
      throw new Error('Private-source-shaped path in Pages build: ' + path);
    }
    if (/\.(?:m?js|map|html)$/i.test(path)) {
      const body = await readFile(file, 'utf8');
      if (/(?:catalog\/current\.json|REQUEST_DIGEST_KEY|SHEETDB_API_KEY|BOOKCLUB_PRIVATE_FIXTURE_MARKER)/.test(body)) {
        throw new Error('Private backend marker in built asset: ' + path);
      }
    }
  }
  for (const name of allow) if (!(await stat(resolve(build, 'cache', name))).isFile()) throw new Error('Missing legacy cache: ' + name);
  return { site: base.href, assetUrls: new Set(assets).size, cacheAssets: allow.size, baselineCompared: Boolean(baselineDir) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await checkPagesBuild({ siteBase: process.env.SITE_BASE_URL, buildDir: process.argv[2], baselineDir: process.argv[3] }))); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
