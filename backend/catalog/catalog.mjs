import { createHash } from 'node:crypto';

export const SOURCE_TABS = Object.freeze({list: 'Book List', stats: 'Book Stats', ratings: '⭐️ Ratings'});
export const RATING_MAX = 5; // Active workbook: sampled numeric reader cells were all integers 0–5.
const REQUIRED = {
  list: ['year', 'title', 'author', 'series', 'picked_by', 'date_read', 'goodreads_link', 'best_of', 'worst_of'],
  stats: ['year', 'title', 'year_published', 'genre', 'pages', 'summary', 'general_thoughts'],
  ratings: ['year', 'title', 'Average Rating'],
};
export const normalize = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const display = value => value === null || value === undefined || !String(value).trim() ? null : String(value).trim();
const number = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim())) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
};
const decimalYear = value => Number.isInteger(number(value)) && number(value) >= 1000 && number(value) <= 9999 ? number(value) : null;
const yearMark = value => {
  const year = decimalYear(value);
  if (year) return String(year);
  switch (normalize(value)) {
    case 'currently reading': return 'current';
    case 'upcoming': return 'upcoming';
    case '': return 'missing';
    default: return number(value) === 0 ? 'missing' : 'invalid';
  }
};
const currentOrUpcoming = mark => mark === 'current' || mark === 'upcoming';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
};

export class CatalogError extends Error {
  constructor(message) { super(message); this.name = 'CatalogError'; }
}

function checkRows(input, type, warn) {
  if (!Array.isArray(input)) throw new CatalogError(`${SOURCE_TABS[type]} did not return a JSON row array.`);
  const rows = input.filter(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new CatalogError(`${SOURCE_TABS[type]} returned malformed rows.`);
    if (Object.values(row).some(value => value !== null && !['string','number','boolean'].includes(typeof value))) {
      throw new CatalogError(`${SOURCE_TABS[type]} returned a non-scalar cell.`);
    }
    return Object.values(row).some(value => value !== undefined && value !== null && String(value).trim() !== '');
  });
  if (!rows.length) throw new CatalogError(`${SOURCE_TABS[type]} returned no nonempty rows.`);
  const headers = new Set(rows.flatMap(Object.keys));
  if (REQUIRED[type].some(key => !headers.has(key))) throw new CatalogError(`${SOURCE_TABS[type]} is missing required headers.`);
  const readerKeys = [...headers].filter(key => key.startsWith('reader.') && normalize(key.slice('reader.'.length)));
  if (type === 'ratings' && !readerKeys.length) throw new CatalogError('Ratings has no reader. columns.');
  for (const row of rows) {
    if (!normalize(row.title) || !Object.hasOwn(row, 'year')) throw new CatalogError(`${SOURCE_TABS[type]} has a nonempty row without its matching keys.`);
    const mark = yearMark(row.year);
    if (type === 'list' && (mark === 'invalid' || mark === 'missing' || !display(row.author))) {
      throw new CatalogError('Book List has a nonempty row without a supported year/status and author.');
    }
    if (mark === 'invalid') warn(type, 'INVALID_ENRICHMENT_YEAR');
  }
  return {rows, readerKeys};
}

function indexRows(rows) {
  const byTitle = new Map();
  for (const row of rows) {
    const title = normalize(row.title);
    if (!byTitle.has(title)) byTitle.set(title, []);
    byTitle.get(title).push(row);
  }
  return byTitle;
}
function choose(candidates, mark, primary, type, warn) {
  const exact = candidates.filter(row => yearMark(row.year) === mark);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) { warn(type, 'AMBIGUOUS_MATCH'); return null; }
  if (type === 'stats' && currentOrUpcoming(mark)) {
    if (primary.length === 1 && candidates.length === 1 && yearMark(candidates[0].year) === 'missing') return candidates[0];
    if (candidates.some(row => yearMark(row.year) === 'missing')) { warn(type, 'AMBIGUOUS_MATCH'); return null; }
  }
  if (type === 'stats' || !currentOrUpcoming(mark)) warn(type, 'NO_ENRICHMENT_MATCH');
  return null;
}

export function buildSnapshot(raw, generatedAt = new Date()) {
  const warnings = new Map();
  const warn = (tab, code) => {
    const key = `${tab}:${code}`;
    const entry = warnings.get(key) ?? {tab: SOURCE_TABS[tab], code, count: 0};
    entry.count++;
    warnings.set(key, entry);
  };
  const list = checkRows(raw.list, 'list', warn);
  const stats = checkRows(raw.stats, 'stats', warn);
  const ratings = checkRows(raw.ratings, 'ratings', warn);
  const listByTitle = indexRows(list.rows);
  const statsByTitle = indexRows(stats.rows);
  const ratingsByTitle = indexRows(ratings.rows);
  const rawSiteId = row => String(row.title).replace(/ /g, '_').toLowerCase();
  const siteCounts = new Map();
  for (const row of list.rows) siteCounts.set(rawSiteId(row), (siteCounts.get(rawSiteId(row)) ?? 0) + 1);
  const readers = ratings.readerKeys.map(key => key.slice('reader.'.length).trim());
  if (new Set(readers).size !== readers.length) throw new CatalogError('Ratings reader aliases are duplicated.');
  if (new Set(readers.map(normalize)).size < readers.length) warn('ratings', 'COLLIDING_ALIAS');

  const eligibleRatings = new Map(ratings.rows.map(row => [row, Object.fromEntries(ratings.readerKeys.map((key, i) => {
    const rawScore = row[key];
    const score = number(rawScore);
    if (display(rawScore) !== null && (score === null || score < 0 || score > RATING_MAX)) warn('ratings', 'INVALID_SCORE');
    return [readers[i], score > 0 && score <= RATING_MAX ? score : null];
  }))]));
  const keyOrdinals = new Map();
  const records = list.rows.map(row => {
    const title = normalize(row.title);
    const mark = yearMark(row.year);
    const primary = listByTitle.get(title);
    const ambiguous = primary.filter(other => yearMark(other.year) === mark).length > 1;
    if (ambiguous) warn('list', 'AMBIGUOUS_PRIMARY_KEY');
    const hashPrefix = sha256(`${title}\u0000${mark}`).slice(0, 24);
    const ordinal = (keyOrdinals.get(hashPrefix) ?? 0) + 1;
    keyOrdinals.set(hashPrefix, ordinal);
    const stat = ambiguous ? null : choose(statsByTitle.get(title) ?? [], mark, primary, 'stats', warn);
    const votes = ambiguous ? null : choose(ratingsByTitle.get(title) ?? [], mark, primary, 'ratings', warn);
    const siteId = siteCounts.get(rawSiteId(row)) > 1 ? null : rawSiteId(row);
    if (siteId === null) warn('list', 'AMBIGUOUS_SITE_LINK');
    return {
      id: `book_${hashPrefix}${ambiguous ? `_${ordinal}` : ''}`, siteId,
      title: display(row.title), author: display(row.author), series: display(row.series),
      year: decimalYear(row.year), status: currentOrUpcoming(mark) ? mark : 'read',
      pickedBy: display(row.picked_by), dateRead: display(row.date_read), goodreadsLink: display(row.goodreads_link),
      bestOf: display(row.best_of), worstOf: display(row.worst_of),
      yearPublished: decimalYear(stat?.year_published), pages: number(stat?.pages),
      genres: (display(stat?.genre) ?? '').split('|').map(str => str.trim()).filter(Boolean),
      summary: display(stat?.summary), generalThoughts: display(stat?.general_thoughts),
      ratings: votes ? eligibleRatings.get(votes) : Object.fromEntries(readers.map(alias => [alias, null])),
      sheetAverage: number(votes?.['Average Rating']),
    };
  });
  return {
    schemaVersion: 1, generatedAt: new Date(generatedAt).toISOString(), sourceTabs: {...SOURCE_TABS}, readers,
    counts: {list: list.rows.length, stats: stats.rows.length, ratings: ratings.rows.length, records: records.length},
    warnings: [...warnings.values()].sort((a, b) => `${a.tab}:${a.code}`.localeCompare(`${b.tab}:${b.code}`)), records,
  };
}

export function snapshotDigest(snapshot) {
  const {generatedAt: _timestamp, ...content} = snapshot;
  return sha256(JSON.stringify(canonical(content)));
}

export function publicationDecision({snapshot, prior, candidateDigest, expectedPriorVersion}) {
  const digest = snapshotDigest(snapshot);
  const priorCounts = prior?.snapshot?.counts;
  if (prior && (prior.snapshot?.schemaVersion !== 1 || !prior.version || !prior.etag ||
    ['list','stats','ratings'].some(key => !Number.isInteger(priorCounts?.[key]) || priorCounts[key] <= 0))) {
    throw new CatalogError('Previous snapshot metadata is invalid. Restore or review a valid version first.');
  }
  const losses = ['list','stats','ratings'].filter(key => priorCounts && snapshot.counts[key] * 10 < priorCounts[key] * 9);
  const requiresReview = !prior || losses.length > 0;
  const version = prior?.version ?? 'NONE';
  if (requiresReview || candidateDigest || expectedPriorVersion) {
    if (!/^[a-f0-9]{64}$/.test(candidateDigest ?? '') || candidateDigest !== digest || expectedPriorVersion !== version) {
      const reason = !prior ? 'First snapshot' : losses.length ? `Row loss in ${losses.join(', ')}` : 'Manual review';
      throw new CatalogError(`${reason} needs the exact candidate digest and expected prior version ${version}.`);
    }
  }
  return { digest, losses, condition: prior ? {'if-match': prior.etag} : {'if-none-match': '*'} };
}
