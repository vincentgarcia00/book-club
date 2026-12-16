import {createHmac, randomUUID} from 'node:crypto';

export const SCOPE = 'bookclub/chat';
export const MAX_BODY = 16 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const own = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(key => keys.includes(key));
export const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
const clean = value => value.normalize('NFC').trim();
const noControls = value => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value);
const validText = (value, max) => typeof value === 'string' && value.length <= max && clean(value).length > 0 && noControls(value);

export class Problem extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = message => new Problem(400, 'invalid_request', message);
export const unavailable = () => new Problem(503, 'unavailable', 'Chat is temporarily unavailable. Try again shortly.');
export const timedOut = () => new Problem(504, 'timeout', 'Chat took too long. Retry with the same request first to check whether it finished.');
export function parseRequest(event) {
  if (typeof event.body !== 'string' || Buffer.byteLength(event.body) > (event.isBase64Encoded ? Math.ceil(MAX_BODY / 3) * 4 : MAX_BODY)) throw bad('Send a JSON request no larger than 16 KiB.');
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64') : Buffer.from(event.body);
  if (raw.length > MAX_BODY) throw bad('Send a JSON request no larger than 16 KiB.');
  let p;
  try { p = JSON.parse(raw.toString('utf8')); } catch { throw bad('Send valid JSON.'); }
  if (!own(p, ['requestId', 'message', 'bookId', 'history', 'allowSpoilers']) || typeof p.requestId !== 'string' || !uuid.test(p.requestId) || !validText(p.message, 2000)) throw bad('Supply a version-4 request ID and a message of 1–2,000 characters.');
  if (p.bookId !== undefined && p.bookId !== null && (!validText(p.bookId, 512) || /[\r\n\t]/u.test(p.bookId))) throw bad('The book ID is invalid.');
  if (p.allowSpoilers !== undefined && typeof p.allowSpoilers !== 'boolean') throw bad('The spoiler setting must be true or false.');
  const history = p.history === undefined ? [] : p.history;
  if (!Array.isArray(history) || history.length > 6 || history.some(h => !own(h, ['role','content','allowSpoilers']) || !['user','assistant'].includes(h.role) || !validText(h.content, 1500) || (h.allowSpoilers !== undefined && typeof h.allowSpoilers !== 'boolean'))) throw bad('History can only contain up to six short user or assistant messages.');
  return {requestId:p.requestId.toLowerCase(), message:clean(p.message), bookId:p.bookId == null ? null : clean(p.bookId), allowSpoilers:p.allowSpoilers === true, history:history.map(h => ({role:h.role, content:clean(h.content), allowSpoilers:h.allowSpoilers === true}))};
}

export function verifiedIdentity(event, expectedClientId) {
  const jwt = event.requestContext?.authorizer?.jwt;
  const claims = jwt?.claims;
  if (!validText(claims?.sub, 256) || claims.token_use !== 'access') throw new Problem(401, 'unauthenticated', 'Sign in to the book club and try again.');
  const scopes = Array.isArray(jwt.scopes) ? jwt.scopes : String(claims.scope ?? '').split(/\s+/u);
  if (!scopes.includes(SCOPE) || (expectedClientId && claims.client_id !== expectedClientId)) throw new Problem(403, 'forbidden', 'This account does not have permission to use chat.');
  return claims.sub;
}

export function deadlineFor(milliseconds = 20_000) {
  const until = performance.now() + milliseconds;
  const signal = AbortSignal.timeout(milliseconds);
  return {
    signal,
    remaining: () => Math.max(0, until - performance.now()),
    check(minimum = 0) {
      if (signal.aborted || until - performance.now() <= minimum) throw timedOut();
    },
    abortable(promise) {
      this.check();
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(timedOut());
        signal.addEventListener('abort', onAbort, {once:true});
        if (signal.aborted) onAbort();
        Promise.resolve(promise).then(
          value => { signal.removeEventListener('abort', onAbort); resolve(value); },
          error => { signal.removeEventListener('abort', onAbort); reject(error); },
        );
      });
    },
  };
}
export function keyedDigest(key, context, value) {
  return createHmac('sha256', key).update(context).update('\0').update(value).digest('hex');
}
export const inputDigest = (key, request) => keyedDigest(key,'member-input-v1', JSON.stringify({
  message:request.message,bookId:request.bookId,allowSpoilers:request.allowSpoilers,history:request.history,
}));
export const invocationId = (event, context) => context?.awsRequestId ?? event.requestContext?.requestId ?? randomUUID();
export const replyJson = (statusCode, data, headers = {}) => ({
  statusCode,
  headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers},
  body:JSON.stringify(data),
});
