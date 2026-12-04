import { normalize, unavailable } from './protocol.mjs';

const MAX_RECORDS=10_000;
const MAX_CATALOG_BYTES=16*1024*1024;
const validString=(value,limit=600) => typeof value==='string'&&value.length<=limit&&value.trim().length>0;
const object=value=>value && typeof value==='object' && !Array.isArray(value);
const dateIso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

export function validateSnapshot(data) {
  if (!object(data) || data.schemaVersion !== 1 || !dateIso.test(data.generatedAt) || !Number.isFinite(Date.parse(data.generatedAt))
    || !Array.isArray(data.readers) || data.readers.length>250 || !data.readers.every(x=>validString(x,160))
    || !Array.isArray(data.records) || !data.records.length || data.records.length>MAX_RECORDS
    || !object(data.counts) || Object.keys(data.counts).length<3 || !Object.values(data.counts).every(n=>Number.isSafeInteger(n)&&n>0)
    || !(Array.isArray(data.sourceTabs) || object(data.sourceTabs)) || !Array.isArray(data.warnings)) throw unavailable();
  const ids=new Set();
  const aliases = new Set(data.readers);
  for (const row of data.records) {
    if (!object(row)||!validString(row.id,512)||ids.has(row.id)||!validString(row.title,500)||!validString(row.author,500)
      || !['read','current','upcoming'].includes(row.status)
      || (row.year!=null&&(!Number.isInteger(row.year)||row.year<1000||row.year>9999))
      || (row.siteId!=null&&!validString(row.siteId,512)) || (row.summary!=null&&typeof row.summary!=='string')
      || !Array.isArray(row.genres)||!row.genres.every(x=>validString(x,160))||!object(row.ratings)
      || Object.entries(row.ratings).some(([k,v])=>!aliases.has(k)||(v!=null&&(!Number.isFinite(v)||v<0)))) throw unavailable();
    ids.add(row.id);
  }
  return data;
}

export function createCatalogLoader({read, ttlMs=300_000, now=Date.now, onFallback=()=>{}}) {
  let cache;
  return async budget => {
    budget.check();
    if (cache && now()-cache.checkedAt<ttlMs) return cache;
    try {
      const response=await budget.abortable(read(budget));
      const snapshot=validateSnapshot(response.snapshot);
      const version=typeof response.version==='string'&&/^[A-Za-z0-9.+_=/-]{1,1024}$/u.test(response.version) ? response.version : null;
      return cache={snapshot,version,checkedAt:now()};
    } catch(e) {
      if (!cache || budget.signal.aborted || e?.status===504) throw e;
      onFallback();
      // Retain original snapshot timestamp/version; briefly avoid retrying known failing refresh.
      return cache={...cache,checkedAt:now()-Math.max(0,ttlMs-15_000)};
    }
  };
}

export function s3Read({client,GetObjectCommand,bucket,key}) {
  return async budget => {
    const r=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}),{abortSignal:budget.signal});
    if (!r.Body || Number(r.ContentLength ?? 0)>MAX_CATALOG_BYTES) {
      r.Body?.destroy?.();
      throw unavailable();
    }
    const chunks=[];
    let size=0;
    const kill=()=>r.Body.destroy?.();
    budget.signal.addEventListener('abort',kill,{once:true});
    try {
      for await(const buf of r.Body) {
        budget.check();
        size+=buf.length;
        if(size>MAX_CATALOG_BYTES) throw unavailable();
        chunks.push(Buffer.from(buf));
      }
      return {snapshot:JSON.parse(Buffer.concat(chunks).toString('utf8')),version:r.VersionId};
    } finally {
      budget.signal.removeEventListener('abort',kill);
      if (size>MAX_CATALOG_BYTES) kill();
    }
  };
}

const vote = value => typeof value==='number'&&Number.isFinite(value)&&value>0;
export const votes = row => Object.values(row.ratings).filter(vote);
export const mean = values => values.length ? values.reduce((sum,v)=>sum+v,0)/values.length : null;
export const score = value => value.toFixed(1);
export const avg = values => values.length
  ? `Recalculated club average: ${score(mean(values))} (${values.length} rating${values.length===1?'':'s'}; zero and blank entries excluded).`
  : 'No ratings yet.';
export const titleYear = row => row.year ? `${row.title} (${row.year})` : row.title;
const textSearch = value => (' '+normalize(value).replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ');
export function includesPhrase(query, value) {
  const key=textSearch(value);
  return key.trim().length>0 && textSearch(query).includes(key);
}
export function mentionedBooks(catalog,message) {
  const found=catalog.records.filter(row=>includesPhrase(message,row.title));
  const longest=found.filter(row=> !found.some(other=>normalize(other.title)!==normalize(row.title)&&includesPhrase(other.title,row.title)));
  if (longest.length<2) return longest;
  const years=new Set((message.match(/\b(?:19|20)\d{2}\b/gu)??[]).map(Number));
  const withYear=longest.filter(x=>years.has(x.year));
  if (withYear.length) return withYear;
  const withAuthor=longest.filter(x=>includesPhrase(message,x.author));
  return withAuthor.length ? withAuthor : longest;
}
export function byId(catalog,id) {
  if (!id) return null;
  const match=catalog.records.filter(row=>row.id===id||row.siteId===id);
  return match.length===1 ? match[0] : null;
}
export function sourceFor(catalog,row,tab='Book List') {
  const safeSiteId=row.siteId&&catalog.records.filter(r=>r.siteId===row.siteId).length===1 ? row.siteId:null;
  const v={id:row.id,bookId:safeSiteId??row.id,title:row.title,clubYear:row.year??null,tab};
  if (safeSiteId) v.href='#/book/'+encodeURIComponent(safeSiteId);
  return v;
}
export function possibleAliases(catalog,message) {
  const matched=catalog.readers.filter(a=>includesPhrase(message,a));
  // Don't count a nickname twice when it is contained in the matched full alias.
  const longest=matched.filter(a=>!matched.some(b=>normalize(a)!==normalize(b)&&includesPhrase(b,a)));
  if (longest.length) return longest;
  const hinted=message.match(/\b(?:did|does|by|from|for)\s+([\p{L}][\p{L}\p{M}'’-]{1,30})(?=\s+(?:rate|gave|rated|give|average|think)|['’]s\b)/iu)?.[1];
  return hinted ? catalog.readers.filter(a=>includesPhrase(a,hinted)): [];
}
export function bookDate(raw,year) {
  if (typeof raw!=='string') return null;
  const value=raw.trim();
  const iso=value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/u);
  const slash=value.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/u);
  const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
  const words=value.match(/^([A-Za-z]+)\.? +(\d{1,2})(?:,? +(\d{4}))?$/u);
  let y,m,d;
  if (iso) {[,y,m,d]=iso.map(Number);}
  else if (slash) {m=Number(slash[1]);d=Number(slash[2]);y=slash[3]?Number(slash[3]):year;}
  else if (words) {const mo=words[1].toLowerCase();m=months.findIndex(x=>x===mo||x.slice(0,3)===mo)+1;d=Number(words[2]);y=words[3]?Number(words[3]):year;}
  else return null;
  if (!Number.isInteger(y)|| y<1000 || y>9999 || !m || m>12 || !d || d>31) return null;
  const date=new Date(Date.UTC(y,m-1,d));
  if (date.getUTCMonth()!==m-1||date.getUTCDate()!==d) return null;
  return date.toISOString().slice(0,10);
}

export function lookupRows(catalog,query, limit=8) {
  const tokens=textSearch(query).trim().split(' ').filter(word=>word.length>2);
  const exact=mentionedBooks(catalog,query);
  if (exact.length) return exact.slice(0,limit);
  if(!tokens.length) return [];
  return catalog.records
    .map(row=>({row,relevance:tokens.reduce((n,t)=>n+(textSearch([row.title,row.author,row.series,...row.genres].join(' ')).includes(' '+t+' ')?1:0),0)}))
    .filter(r=>r.relevance>0).sort((a,b)=>b.relevance-a.relevance).slice(0,limit).map(e=>e.row);
}
