import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { exactBase, REGION } from './configure.mjs';

const DEADLINE_MS = 5 * 60 * 1000;
const timeoutSignal = () => AbortSignal.timeout(25_000);
export const randomToken = () => randomBytes(32).toString('base64url');

export function authorizeRequest({ domain, clientId, redirectUri, withoutScope, state, verifier }) {
  const result = new URL('/oauth2/authorize', domain);
  result.search = new URLSearchParams({ response_type: 'code', client_id: clientId,
    redirect_uri: redirectUri, scope: withoutScope ? 'openid' : 'openid bookclub/chat', state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  return result;
}

export async function verifyApi({ api, siteOrigin, token, withoutScope, fetchImpl = fetch }) {
  const target = new URL(`${api}/chat`);
  const requestBody = JSON.stringify({ requestId: randomUUID(), message: 'Which books did we rate highest?', history: [], allowSpoilers: false });
  const headers = { 'Content-Type':'application/json', Origin: siteOrigin };
  const preflight = await fetchImpl(target, { method:'OPTIONS', headers: { Origin: siteOrigin,
    'Access-Control-Request-Method':'POST', 'Access-Control-Request-Headers':'authorization,content-type' }, signal: timeoutSignal(), redirect:'error' });
  if (!preflight.ok || preflight.headers.get('access-control-allow-origin') !== siteOrigin ||
    !preflight.headers.get('access-control-allow-methods')?.toUpperCase().includes('POST') ||
    !['authorization', 'content-type'].every((name) => preflight.headers.get('access-control-allow-headers')?.toLowerCase().split(/,\s*/).includes(name))) throw Error('CORS preflight did not approve this exact site origin.');
  const anonymous = await fetchImpl(target, { method:'POST', headers, body:requestBody, signal:timeoutSignal(), redirect:'error' });
  if (anonymous.status !== 401 && anonymous.status !== 403) throw Error(`Anonymous request must be denied; got HTTP ${anonymous.status}.`);
  const authorized = await fetchImpl(target, { method:'POST', headers:{ ...headers, Authorization:`Bearer ${token}` }, body:requestBody, signal:timeoutSignal(), redirect:'error' });
  if (withoutScope) {
    if (![401, 403].includes(authorized.status)) throw Error(`Unscoped request must be denied; got HTTP ${authorized.status}.`);
    return { preflight: preflight.status, anonymous: anonymous.status, unscoped: authorized.status };
  }
  if (!authorized.ok || authorized.headers.get('access-control-allow-origin') !== siteOrigin) throw Error(`Scoped chat failed or omitted CORS; got HTTP ${authorized.status}.`);
  const { answer, sources, catalogUpdatedAt, requestId } = await authorized.json();
  if (typeof answer !== 'string' || !Array.isArray(sources) || !Number.isFinite(Date.parse(catalogUpdatedAt)) || !requestId) throw Error('Scoped chat returned an unexpected response shape.');
  return { preflight: preflight.status, anonymous: anonymous.status, scoped: authorized.status, catalogUpdatedAt };
}

async function main(env) {
  const callback = exactBase(env.BOOKCLUB_SMOKE_CALLBACK ?? 'http://localhost:8788/', true);
  const site = exactBase(env.SITE_BASE_URL);
  const domain = env.BOOKCLUB_COGNITO_DOMAIN?.replace(/\/$/, '');
  const api = env.BOOKCLUB_API_URL?.replace(/\/$/, '');
  const clientId = env.BOOKCLUB_COGNITO_CLIENT_ID;
  if (!new RegExp(`^https://[a-z0-9-]+\\.auth\\.${REGION}\\.amazoncognito\\.com$`).test(domain ?? '') ||
    !new RegExp(`^https://[a-z0-9]+\\.execute-api\\.${REGION}\\.amazonaws\\.com/(?:dev|prod)$`).test(api ?? '') ||
    !/^[a-z0-9]{6,64}$/.test(clientId ?? '')) throw Error('Set the LoginDomain, API URL and public ClientId output values.');
  const withoutScope = env.BOOKCLUB_SMOKE_WITHOUT_SCOPE === 'true';
  const state = randomToken();
  const verifier = randomToken();
  const redirectUri = callback.href;
  let resolveCode;
  const codePromise = new Promise((resolve) => { resolveCode = resolve; });
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    let incoming;
    try { incoming = new URL(req.url ?? '/', callback.origin); }
    catch { res.writeHead(400).end('Unrecognized callback.'); return; }
    if (req.method !== 'GET' || req.headers.host !== callback.host || incoming.origin !== callback.origin || incoming.pathname !== callback.pathname) {
      res.writeHead(404).end('Not found');
      return;
    }
    const states = incoming.searchParams.getAll('state');
    const codes = incoming.searchParams.getAll('code');
    if (states.length !== 1 || states[0] !== state || codes.length !== 1 || !codes[0] || codes[0].length > 4096) {
      res.writeHead(400).end('Unrecognized or failed login callback. Return to the terminal to retry.');
      return;
    }
    const nonce = randomToken();
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>Book Club smoke test</title><p>Sign-in returned. Check your terminal for the test result.</p><script nonce="${nonce}">history.replaceState(null, '', location.pathname)</script>`);
    resolveCode(codes[0]);
  });
  server.requestTimeout = 10_000;
  server.listen(Number(callback.port), callback.hostname.replace(/^\[|\]$/g, ''));
  await once(server, 'listening');
  const timer = setTimeout(() => resolveCode(null), DEADLINE_MS);
  try {
    const link = authorizeRequest({ domain, clientId, redirectUri, withoutScope, state, verifier });
    console.log(`Open this one-time sign-in URL and use the invited test member account:\n${link.href}`);
    const code = await codePromise;
    if (!code) throw Error('No matching callback arrived within five minutes.');
    const response = await fetch(new URL('/oauth2/token', domain), { method:'POST', signal:timeoutSignal(), redirect:'error',
      headers: { 'Content-Type':'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type:'authorization_code', client_id:clientId, redirect_uri:redirectUri, code, code_verifier:verifier }) });
    if (!response.ok) throw Error(`Cognito token exchange failed (HTTP ${response.status}).`);
    const { access_token: token } = await response.json();
    if (typeof token !== 'string') throw Error('Cognito did not return an access token.');
    const result = await verifyApi({ api, siteOrigin:site.origin, token, withoutScope });
    console.log(JSON.stringify(result));
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.env); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
