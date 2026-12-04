import {readFile, realpath, stat, writeFile} from 'node:fs/promises';
import {dirname, extname, isAbsolute, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {buildSnapshot, CatalogError, snapshotDigest} from './catalog.mjs';
import {parseTabCSV} from './exports.mjs';
import {fixtureInputs} from './fixtures.mjs';

try {
  const {values: args} = parseArgs({options: {
    fixture: {type:'boolean'}, list: {type:'string'}, stats: {type:'string'}, ratings: {type:'string'}, output: {type:'string'},
  }});
  const keys = ['list', 'stats', 'ratings'];
  if (!args.output || (args.fixture ? keys.some(key => args[key]) : !keys.every(key => args[key]))) {
    throw new CatalogError('Usage: node backend/catalog/seed.mjs --output PATH (--fixture | --list PATH --stats PATH --ratings PATH).');
  }
  const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
  const output = resolve(args.output);
  const parent = await realpath(dirname(output));
  const fromRoot = relative(root,parent);
  if (!args.fixture && !isAbsolute(fromRoot) && (fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`))) {
    throw new CatalogError('Real seed snapshots must be written outside the repository.');
  }
  if (['build','public'].includes(fromRoot.split(/[\\/]/u)[0])) {
    throw new CatalogError('Never write a seed into a Pages build or public directory.');
  }
  const inputs = args.fixture ? fixtureInputs() : Object.fromEntries(await Promise.all(keys.map(async key => {
    try {
      if ((await stat(args[key])).size > 20*1024*1024) throw new CatalogError('Source export exceeds the size limit.');
      const body = await readFile(args[key], 'utf8');
      return [key, extname(args[key]).toLowerCase() === '.csv' ? parseTabCSV(body) : JSON.parse(body)];
    } catch (error) {
      if (error instanceof CatalogError) throw new CatalogError(`${key}: ${error.message}`);
      throw new CatalogError(`${key} is unreadable or invalid CSV/JSON.`);
    }
  })));
  const snapshot = buildSnapshot(inputs);
  await writeFile(output, JSON.stringify(snapshot), {mode:0o600, flag:'wx'});
  console.log(JSON.stringify({counts: snapshot.counts, warnings: snapshot.warnings, digest: snapshotDigest(snapshot)}));
} catch (error) {
  console.error(error instanceof CatalogError ? error.message : 'Seed could not be saved. Choose a new private output path.');
  process.exitCode = 1;
}
