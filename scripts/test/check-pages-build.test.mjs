import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { approvedBase, checkPagesBuild } from '../check-pages-build.mjs';

test('clean HTTPS and explicit loopback site bases only', () => {
  assert.equal(approvedBase('https://preview.example/book-club/').pathname, '/book-club/');
  assert.doesNotThrow(() => approvedBase('http://localhost:3000/'));
  for (const bad of ['https://preview.example/book-club', 'https://preview.example/book-club/?a=2', 'https://a:b@preview.example/', 'http://preview.example/']) {
    assert.throws(() => approvedBase(bad));
  }
});

test('verify static asset base and reject private-shaped and changed caches', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pages-audit-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const buildDir = join(root, 'build');
  const publicDir = join(root, 'public');
  const baselineDir = join(root, 'baseline');
  for (const dir of [buildDir,publicDir,baselineDir]) await mkdir(join(dir,'cache'), {recursive:true});
  for (const file of ['books','config','libraries','readerStats','stats']) {
    for (const dir of [buildDir, publicDir, baselineDir]) await writeFile(join(dir,'cache',file+'.json'),'[]');
  }
  await mkdir(join(buildDir,'static'));
  await writeFile(join(buildDir,'static','main.js'),'/* synthetic */');
  await writeFile(join(buildDir,'asset-manifest.json'), JSON.stringify({files: {main:'/book-club/static/main.js'},entrypoints:['static/main.js']}));
  await writeFile(join(buildDir,'index.html'),'<script src="/book-club/static/main.js"></script>');
  const args={siteBase:'https://preview.example/book-club/',buildDir,publicDir,baselineDir};
  assert.equal((await checkPagesBuild(args)).cacheAssets,5);
  await assert.rejects(checkPagesBuild({...args,siteBase:'https://preview.example/another/'}), /escapes approved/);
  await writeFile(join(buildDir,'cache','ratings.json'),'[]');
  await assert.rejects(checkPagesBuild(args), /Unexpected public cache/);
  await rm(join(buildDir,'cache','ratings.json'));
  await writeFile(join(buildDir,'cache','books.json'),'[1]');
  await assert.rejects(checkPagesBuild(args), /differs from public source/);
});
