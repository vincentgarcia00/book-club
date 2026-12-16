import { CatalogError } from './catalog.mjs';

// Parse first-party Google Sheets tab exports, retaining the exact spreadsheet headers.
export function parseTabCSV(input) {
  const text = input.replace(/^\uFEFF/u, '');
  const rows=[];
  let row=[], cell='', quoted=false, endedQuote=false;
  const flushCell = () => { row.push(cell); cell=''; endedQuote=false; };
  const flushRow = () => { flushCell(); rows.push(row); row=[]; };
  for (let i=0; i<text.length; i++) {
    const ch=text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i+1] === '"') { cell+='"'; i++; }
        else { quoted=false; endedQuote=true; }
      } else cell+=ch;
    } else if (ch === ',') {
      flushCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i+1] === '\n') i++;
      flushRow();
    } else if (endedQuote || (ch === '"' && cell.length)) {
      throw new CatalogError('Source export contains invalid CSV quoting.');
    } else if (ch === '"') {
      quoted=true;
    } else cell+=ch;
  }
  if (quoted) throw new CatalogError('Source export has an unterminated quoted CSV cell.');
  if (row.length || cell || endedQuote) flushRow();
  const headers=rows.shift();
  if (!headers?.length || headers.some(h => !h.trim()) || new Set(headers).size !== headers.length) {
    throw new CatalogError('Source CSV has missing or duplicate headers.');
  }
  return rows.flatMap(cells => {
    if (cells.every(value => !value.trim())) return [];
    if (cells.length !== headers.length) throw new CatalogError('Source CSV row width does not match headers.');
    return [Object.fromEntries(headers.map((header,index) => [header, cells[index]]))];
  });
}
