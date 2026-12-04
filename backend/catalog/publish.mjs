import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildSnapshot, CatalogError, publicationDecision, snapshotDigest, SOURCE_TABS } from './catalog.mjs';

const exec = promisify(execFile);
const MAX_BYTES = 20 * 1024 * 1024;
const safeCode = error => /\(([A-Za-z0-9_]+)\) when calling/.exec(String(error?.stderr ?? ''))?.[1];
const logJSON = (log, message, value) => log(`${message}: ${JSON.stringify(value)}`);

async function boundedJSON(response, name) {
  const reader = response.body?.getReader();
  if (!reader) throw new CatalogError(`${name} returned an empty response.`);
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) {
        await reader.cancel();
        throw new CatalogError(`${name} exceeded the input size limit.`);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new CatalogError(`${name} returned invalid JSON.`); }
}

export async function fetchSource(type, env, fetchImpl = fetch) {
  let url;
  if (!env.SHEETDB_URL || !env.SHEETDB_API_ID || !env.SHEETDB_API_KEY) throw new CatalogError('Required SheetDB configuration is missing.');
  try {
    url = new URL(env.SHEETDB_URL + env.SHEETDB_API_ID);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error();
    url.searchParams.set('sheet', SOURCE_TABS[type]);
  } catch { throw new CatalogError('SheetDB endpoint configuration is invalid.'); }
  try {
    const response = await fetchImpl(url, {
      headers: {authorization: `Bearer ${env.SHEETDB_API_KEY}`, accept: 'application/json'},
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new CatalogError(`${SOURCE_TABS[type]} failed (HTTP ${response.status}). Check this tab’s SheetDB access.`);
    return await boundedJSON(response, SOURCE_TABS[type]);
  } catch (err) {
    if (err instanceof CatalogError) throw err;
    throw new CatalogError(`${SOURCE_TABS[type]} read failed or timed out. Check this tab’s SheetDB access.`);
  }
}

async function readJSON(path, label) {
  try {
    if ((await stat(path)).size > MAX_BYTES) throw new CatalogError(`${label} exceeded the input size limit.`);
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError(`${label} is unreadable or invalid JSON.`);
  }
}

export function s3Store(env, execImpl = exec) {
  const bucket = env.BOOKCLUB_CATALOG_BUCKET;
  const key = env.BOOKCLUB_CATALOG_KEY || 'catalog/current.json';
  const region = env.BOOKCLUB_AWS_REGION || 'us-east-2';
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new CatalogError('Catalog bucket is not configured.');
  const call = async (...args) => {
    const {stdout} = await execImpl('aws', ['s3api', ...args, '--region', region, '--no-cli-pager', '--output', 'json'], {
      timeout: 35_000, maxBuffer: 1024 * 1024, env: {...process.env, AWS_MAX_ATTEMPTS: '1'},
    });
    return JSON.parse(stdout);
  };
  return {
    async get(dir, expectedPrior) {
      const path = join(dir, 'prior.json');
      let meta;
      try { meta = await call('get-object', '--bucket', bucket, '--key', key, path); }
      catch (err) {
        const code = safeCode(err);
        if (code === 'NoSuchKey') return null;
        // Without ListBucket, S3 masks an absent key as AccessDenied. No
        // permission is inferred: only a reviewed bootstrap plus a successful
        // conditional create can establish absence; never overwrite on 403.
        if (code === 'AccessDenied' && (!expectedPrior || expectedPrior === 'NONE')) return null;
        throw new CatalogError('Reading the previous private catalog failed. Verify GetObject rights and the selected stack.');
      }
      if (typeof meta.ETag !== 'string' || typeof meta.VersionId !== 'string' || meta.VersionId === 'null' ||
        !meta.VersionId || !/^[A-Za-z0-9+/_=.~-]+$/.test(meta.VersionId)) {
        throw new CatalogError('Current S3 object did not return a usable version ID and ETag.');
      }
      return {snapshot: await readJSON(path, 'Previous private catalog'), version: meta.VersionId, etag: meta.ETag};
    },
    async put(path, condition) {
      let result;
      try {
        const conditionalArgs = Object.entries(condition).flatMap(([flag, value]) => [`--${flag}`, value]);
        result = await call('put-object', '--bucket', bucket, '--key', key, '--body', path,
          '--content-type', 'application/json', '--cache-control', 'no-store', ...conditionalArgs);
      } catch (err) {
        const code = safeCode(err);
        if (['PreconditionFailed', 'ConditionalRequestConflict'].includes(code)) {
          throw new CatalogError('The current catalog changed during review. No write applied; obtain a fresh digest and version.');
        }
        throw new CatalogError('Private catalog upload failed or was not confirmed. Check the current S3 version before retrying.');
      }
      if (typeof result.VersionId !== 'string' || !result.VersionId || result.VersionId === 'null' ||
          !/^[A-Za-z0-9+/_=.~-]+$/.test(result.VersionId)) {
        throw new CatalogError('S3 upload response lacked a usable version ID. Verify bucket versioning and current object before retrying.');
      }
      return result.VersionId;
    },
  };
}

export async function runPublisher({readSource, store, candidateDigest, expectedPriorVersion, now = () => new Date(), log = console.log}) {
  const dir = await mkdtemp(join(tmpdir(), 'bookclub-catalog-'));
  try {
    await chmod(dir, 0o700);
    // Wait for every read (even when one fails) before disposing the staging directory.
    const inputs = await Promise.allSettled(Object.keys(SOURCE_TABS).map(async type => {
      const path = join(dir, `${type}.json`);
      await writeFile(path, JSON.stringify(await readSource(type)), {mode: 0o600});
      return [type, await readJSON(path, SOURCE_TABS[type])];
    }));
    const failed = inputs.filter(input => input.status === 'rejected');
    if (failed.length) {
      const details = failed.map(input => input.reason instanceof CatalogError ? input.reason.message : 'A private source read failed.').join(' ');
      throw new CatalogError(details);
    }
    const raw = Object.fromEntries(inputs.map(item => item.value));
    const snapshot = buildSnapshot(raw, now());
    const digest = snapshotDigest(snapshot);
    logJSON(log, 'Candidate counts', snapshot.counts);
    logJSON(log, 'Candidate digest', digest);
    if (snapshot.warnings.length) logJSON(log, 'Diagnostics (counts only)', snapshot.warnings);
    const prior = await store.get(dir, expectedPriorVersion);
    const prev = prior?.snapshot?.counts;
    logJSON(log, 'Previous counts', prev ?
      Object.fromEntries(['list','stats','ratings'].map(key => [key, Number.isInteger(prev[key]) ? prev[key] : null])) : null);
    logJSON(log, 'Prior version', prior?.version ?? 'NONE or inaccessible (bootstrap is create-only)');
    const decision = publicationDecision({snapshot, prior, candidateDigest, expectedPriorVersion});
    const output = join(dir, 'snapshot.json');
    const body = JSON.stringify(snapshot);
    if (Buffer.byteLength(body) > MAX_BYTES) throw new CatalogError('Normalized catalog exceeds the output size limit.');
    await writeFile(output, body, {mode: 0o600});
    const version = await store.put(output, decision.condition);
    logJSON(log, 'Published', {version, generatedAt: snapshot.generatedAt, digest});
    return {version, digest, counts: snapshot.counts, generatedAt: snapshot.generatedAt};
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = process.env;
  try {
    await runPublisher({
      readSource: type => fetchSource(type, env), store: s3Store(env),
      candidateDigest: env.BOOKCLUB_EXPECTED_CANDIDATE_DIGEST || undefined,
      expectedPriorVersion: env.BOOKCLUB_EXPECTED_PRIOR_VERSION || undefined,
    });
  } catch (err) {
    console.error(err instanceof CatalogError ? err.message : 'Private catalog refresh failed. No source rows were logged.');
    process.exitCode = 1;
  }
}
