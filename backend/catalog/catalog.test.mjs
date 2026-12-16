import assert from 'node:assert/strict';
import test from 'node:test';
import { access, readFile, writeFile } from 'node:fs/promises';
import {buildSnapshot, publicationDecision, snapshotDigest, SOURCE_TABS} from './catalog.mjs';
import {fixtureInputs, fixtureSnapshot} from './fixtures.mjs';
import {parseTabCSV} from './exports.mjs';
import {fetchSource, runPublisher, s3Store} from './publish.mjs';

const stamp = '2026-12-04T12:00:00Z';
const priorFor = snapshot => ({snapshot, version:'before', etag:'"tag"'});
const safeFixture = () => fixtureSnapshot(stamp);

test('joins on Unicode/whitespace normalized title and year, never position', () => {
  const raw = fixtureInputs();
  raw.stats[2].title = '  ＴＨＥ Lantern   Road  ';
  raw.stats.reverse();
  raw.ratings.reverse();
  const result = buildSnapshot(raw, stamp);
  const [early, late, , current, ...rest] = result.records;
  assert.equal(early.pages, 250);
  assert.match(early.summary, /courier/);
  assert.match(late.summary, /traveler/);
  assert.deepEqual([early.rating, early.siteId, late.siteId], [undefined, null, null]);
  assert.equal(new Set(result.records.map(r => r.id)).size, result.records.length);
  assert.deepEqual(early.ratings, {Alex:4, Jordan:null, Riley:null});
  assert.equal(early.sheetAverage, 2);
  const votes = Object.values(early.ratings).filter(x=> x > 0);
  assert.deepEqual([votes.reduce((a,b)=>a+b,0) / votes.length, votes.length], [4,1]);
  assert.equal(current.status, 'current');
  assert.deepEqual(current.genres, ['Fantasy','Mystery']);
  assert.match(current.summary, /keeper is revealed/);
  assert.deepEqual(rest.map(r => r.status), ['upcoming','upcoming','read']);
  assert.deepEqual(result.readers, ['Alex','Jordan','Riley']);
  assert.equal(rest.at(-1).summary, null);
});

test('omits duplicate enrichment and never transfers a blank-year stats row to ambiguous current reads', () => {
  const raw = fixtureInputs();
  raw.stats.push({...raw.stats[4], summary:'ambiguous duplicate'});
  raw.list.push({...raw.list[3], year: 2020});
  const result = buildSnapshot(raw, stamp);
  assert.equal(result.records[0].summary, null);
  assert.equal(result.records[3].summary, null);
  assert.equal(result.records.at(-1).summary, null);
  assert.equal(result.records[3].siteId, null);
  assert.ok(result.warnings.some(w => w.code === 'AMBIGUOUS_MATCH' && w.count === 2));
});

test('duplicate same-year list entries get distinct keys and no ratings enrichment', () => {
  const raw = fixtureInputs();
  raw.list.unshift({...raw.list[0]});
  const result = buildSnapshot(raw, stamp);
  assert.notEqual(result.records[0].id, result.records[1].id);
  assert.equal(result.records[0].ratings.Alex, null);
  assert.equal(result.records[1].ratings.Alex, null);
  assert.equal(result.records[0].siteId, null);
  assert.ok(result.warnings.some(w => w.code === 'AMBIGUOUS_PRIMARY_KEY' && w.count === 2));
});

test('filters invalid scores without private diagnostics and handles boundary values', () => {
  const raw = fixtureInputs();
  raw.ratings[0]['reader.Alex'] = '0x05';
  raw.ratings[0]['reader.Jordan'] = 5;
  raw.ratings[0]['reader.Riley'] = 5.1;
  const result = buildSnapshot(raw, stamp);
  assert.deepEqual(result.records[2].ratings, {Alex:null, Jordan:5, Riley:null});
  assert.ok(result.warnings.some(w => w.code === 'INVALID_SCORE' && w.count === 2));
  assert.doesNotMatch(JSON.stringify(result.warnings), /Alex|Jordan|Riley|Compass/);
  assert.equal(result.records[2].sheetAverage, 4);
});

test('rejects wrong/missing headers, missing keys, empty responses and scalar shapes', () => {
  for (const ratings of [[], {}, null, [{year:2020,title:'Wrong Tab'}], [null]]) {
    assert.throws(() => buildSnapshot({...fixtureInputs(), ratings}, stamp));
  }
  const raw = fixtureInputs();
  raw.stats[0].title = '';
  assert.throws(() => buildSnapshot(raw, stamp), /without its matching keys/);
});

test('canonical digest survives timestamp changes and reacts to normalized snapshot content', () => {
  const snapshot = safeFixture();
  assert.equal(snapshotDigest(snapshot), snapshotDigest(fixtureSnapshot('2027-12-04T12:00:00Z')));
  const raw = fixtureInputs();
  raw.ratings[0]['reader.Alex'] = 3;
  assert.notEqual(snapshotDigest(snapshot), snapshotDigest(buildSnapshot(raw, stamp)));
});

test('first publish requires reviewed digest and exact NONE; uses create-only condition', () => {
  const snapshot = safeFixture();
  const digest = snapshotDigest(snapshot);
  assert.throws(() => publicationDecision({snapshot, prior:null}), /First snapshot/);
  assert.throws(() => publicationDecision({snapshot, prior:null, candidateDigest:digest, expectedPriorVersion:'old'}), /First snapshot/);
  assert.deepEqual(publicationDecision({snapshot, prior:null, candidateDigest:digest, expectedPriorVersion:'NONE'}).condition, {'if-none-match':'*'});
});

test('10 percent loss permits routine conditional write; a larger loss requires exact version and digest', () => {
  const snapshot = safeFixture();
  const previous = {...snapshot, counts:{list:7,stats:6,ratings:10}};
  const prior = priorFor(previous);
  const exact = {...snapshot, counts:{...snapshot.counts, ratings:9}};
  assert.deepEqual(publicationDecision({snapshot:exact, prior}).condition, {'if-match':'"tag"'});
  assert.throws(() => publicationDecision({snapshot,prior}), /Row loss in ratings/);
  assert.throws(() => publicationDecision({snapshot,prior,candidateDigest:'a'.repeat(64),expectedPriorVersion:'before'}), /needs the exact/);
  assert.throws(() => publicationDecision({snapshot,prior,candidateDigest:snapshotDigest(snapshot),expectedPriorVersion:'other-version'}), /needs the exact/);
  assert.deepEqual(publicationDecision({snapshot,prior,candidateDigest:snapshotDigest(snapshot),expectedPriorVersion:'before'}).losses,['ratings']);
});

test('malformed previous snapshot fails closed, including with a reviewed digest', () => {
  const snapshot = safeFixture();
  const prior = priorFor({...snapshot, counts:{list:'189', stats:189, ratings:160}});
  assert.throws(() => publicationDecision({snapshot,prior,candidateDigest:snapshotDigest(snapshot),expectedPriorVersion:'before'}), /metadata is invalid/);
});

const env = {SHEETDB_URL:'https://sheetdb.invalid/api/v1/',SHEETDB_API_ID:'synthetic',SHEETDB_API_KEY:'test-key-not-secret'};
test('uses the exact emoji tab, secure authorization and no redirect; HTTP 200 alone is not proof', async () => {
  await assert.rejects(fetchSource('ratings', env, async (url, options) => {
    assert.equal(url.searchParams.get('sheet'), '⭐️ Ratings');
    assert.equal(options.headers.authorization, 'Bearer test-key-not-secret');
    assert.equal(options.redirect, 'error');
    return new Response('not json', {status:200});
  }),/invalid JSON/);
  await assert.rejects(fetchSource('ratings', {...env,SHEETDB_URL:'http://sheetdb.invalid/'}, async () => {assert.fail('insecure fetch');}),/configuration is invalid/);
  assert.deepEqual(Object.values(SOURCE_TABS), ['Book List','Book Stats','⭐️ Ratings']);
});

test('failed ratings fetch and HTTP-200 truncation retain last good snapshot, changed approved digest rejects', async () => {
  const raw = fixtureInputs();
  const old = safeFixture();
  const logs = [];
  let current = priorFor(old);
  let puts = 0;
  const store = {get: async () => current, put: async (path, condition) => {
    puts++;
    assert.deepEqual(condition, {'if-match':'"tag"'});
    current = {snapshot:JSON.parse(await readFile(path,'utf8')),version:'next',etag:'"new"'};
    return 'next';
  }};
  const args = {now:()=>new Date(stamp), log:entry=>logs.push(entry), store};
  const ratingsDenied = type => fetchSource(type, env, async () => new Response(type === 'ratings' ? 'inaccessible' : JSON.stringify(raw[type]), {status:type === 'ratings' ? 403:200}));
  await assert.rejects(runPublisher({...args,readSource:ratingsDenied}),/Ratings failed \(HTTP 403\)/);
  assert.equal(puts,0);
  const truncated = {...raw, ratings:raw.ratings.slice(0,2)};
  const readSource = type => fetchSource(type, env, async () => new Response(JSON.stringify(truncated[type]), {status:200}));
  await assert.rejects(runPublisher({...args,readSource}),/Row loss in ratings/);
  assert.equal(puts,0);
  assert.equal(current.snapshot.generatedAt, old.generatedAt);
  const digest = snapshotDigest(buildSnapshot(truncated,stamp));
  truncated.ratings[0]['reader.Alex'] = 5;
  await assert.rejects(runPublisher({...args,readSource,candidateDigest:digest,expectedPriorVersion:'before'}),/needs the exact/);
  assert.equal(puts,0);
  const result = await runPublisher({...args,readSource,candidateDigest:snapshotDigest(buildSnapshot(truncated,stamp)),expectedPriorVersion:'before'});
  assert.equal(puts,1);
  assert.equal(result.version,'next');
  assert.equal(current.snapshot.counts.ratings,2);
  assert.doesNotMatch(logs.join(' '),/Alex|Jordan|Lantern|test-key/);
});

test('publisher only stages temporary data and writes one complete JSON with an atomic guard', async () => {
  let stagedFile;
  const store = {
    get:async () => null,
    put:async (path, condition) => {
      stagedFile=path;
      assert.deepEqual(condition, {'if-none-match':'*'});
      const content=JSON.parse(await readFile(path,'utf8'));
      assert.equal(content.counts.list,7);
      assert.equal(content.records.length,7);
      return 's3-first';
    },
  };
  const result=await runPublisher({store,readSource:type=>fixtureInputs()[type],candidateDigest:snapshotDigest(safeFixture()),expectedPriorVersion:'NONE',now:()=>new Date(stamp),log:()=>{}});
  assert.equal(result.version,'s3-first');
  await assert.rejects(access(stagedFile), {code:'ENOENT'});
});

test('local CSV fallback preserves Google headers and quoted commas, quotes and multiline cells', () => {
  const csv = '\uFEFFyear,title,summary\r\n2020,"A Book, 2","Line one\nLine ""two"""\r\n';
  assert.deepEqual(parseTabCSV(csv), [{year:'2020',title:'A Book, 2',summary:'Line one\nLine "two"'}]);
  assert.throws(()=>parseTabCSV('year,year\n2020,2021'), /duplicate/);
  assert.throws(()=>parseTabCSV('year,title\n2020,example,extra'), /row width/);
  assert.throws(()=>parseTabCSV('year,title\n2020,"unterminated'), /unterminated/);
});

test('scoped AWS path interprets a masked absence only as create-only and does not pass secrets in CLI arguments', async () => {
  let attemptedPut = 0;
  let isPresent = false;
  const commands = [];
  const execMock = async (cmd, args) => {
    commands.push(args);
    assert.equal(cmd, 'aws');
    assert.equal(args[0], 's3api');
    if (args[1]==='get-object') {
      if (!isPresent) throw Object.assign(new Error('mock failure'), {stderr:'An error occurred (AccessDenied) when calling the GetObject operation'});
      await writeFile(args[6], JSON.stringify(safeFixture()));
      return {stdout:JSON.stringify({VersionId:'s3-after',ETag:'"hash"'})};
    }
    assert.equal(args[1], 'put-object');
    attemptedPut++;
    assert.ok(args.includes(isPresent ? '--if-match' : '--if-none-match'));
    assert.ok(args.includes(isPresent ? '"hash"' : '*'));
    isPresent = true;
    return {stdout:JSON.stringify({VersionId:'s3-after'})};
  };
  const store = s3Store({BOOKCLUB_CATALOG_BUCKET:'synthetic-bucket'},execMock);
  const args = {store,readSource:type=>fixtureInputs()[type],now:()=>new Date(stamp),log:()=>{}};
  await assert.rejects(runPublisher(args), /First snapshot/);
  assert.equal(attemptedPut,0);
  await runPublisher({...args,candidateDigest:snapshotDigest(safeFixture()),expectedPriorVersion:'NONE'});
  assert.equal(attemptedPut,1);
  await runPublisher(args);
  assert.equal(attemptedPut,2);
  assert.ok(commands.every(c=>c.includes('catalog/current.json')));
  assert.ok(commands.every(c=>!c.includes(env.SHEETDB_API_KEY)));
});
