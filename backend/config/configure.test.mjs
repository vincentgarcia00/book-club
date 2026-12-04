import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { exactBase, pagesBuildConfiguration, publisherSubject, samConfig, stackParameters } from './configure.mjs';
import { authorizeRequest, randomToken, verifyApi } from './pkce-smoke.mjs';

const input = () => JSON.parse(readFileSync(new URL('deployment.example.json', import.meta.url), 'utf8'));
const fixture = (host) => Object.fromEntries(readFileSync(new URL(`pages.${host}.example.env`, import.meta.url), 'utf8').trim().split('\n').map((line) => line.split('=')));

test('initial and overlap keep exact callback paths but CORS uses origins', () => {
  const config = input();
  const fork = fixture('fork').SITE_BASE_URL;
  const upstream = fixture('upstream').SITE_BASE_URL;
  assert.equal(stackParameters(config).SiteBaseUrls, `${fork},http://localhost:8788/`);
  config.approvedSites.push(upstream, fork);
  config.localCallbacks = [];
  config.developmentStage = false;
  const params = stackParameters(config);
  assert.equal(params.SiteBaseUrls, `${fork},${upstream}`);
  assert.equal(params.CorsOrigins, `${new URL(fork).origin},${new URL(upstream).origin}`);
  assert.match(params.PublisherSubject, /:ref:refs\/heads\/master$/);
  assert.match(samConfig(config), /confirm_changeset = true/);
  assert.match(samConfig(config), /EnableDevelopmentStage=false/);
});

test('both Pages fixture CLIs emit enabled public config, disabled default, and canonical base', () => {
  for (const host of ['fork', 'upstream']) {
    const env = fixture(host);
    const disabled = pagesBuildConfiguration(env);
    assert.equal(disabled.REACT_APP_BOOKCLUB_CHAT_ENABLED, 'false');
    assert.equal(disabled.PUBLIC_URL, env.SITE_BASE_URL);
    assert.equal(disabled.REACT_APP_SITE_BASE_URL, env.SITE_BASE_URL);
    assert.equal(disabled.REACT_APP_BOOKCLUB_API_URL, undefined);
    const enabled = pagesBuildConfiguration({ ...env, BOOKCLUB_CHAT_ENABLED:'true', SHEETDB_API_KEY:'should-not-leak' });
    assert.equal(enabled.REACT_APP_BOOKCLUB_COGNITO_ISSUER, env.BOOKCLUB_COGNITO_ISSUER);
    assert.equal(enabled.REACT_APP_BOOKCLUB_COGNITO_CLIENT_ID, env.BOOKCLUB_COGNITO_CLIENT_ID);
    assert.equal(enabled.REACT_APP_BOOKCLUB_API_URL, env.BOOKCLUB_API_URL);
    assert.equal(enabled.REACT_APP_BOOKCLUB_CHAT_ENABLED, 'true');
    assert.equal(enabled.REACT_APP_BOOKCLUB_DEMO, 'false');
    assert.ok(!JSON.stringify(enabled).includes('should-not-leak'));
    const entry = fileURLToPath(new URL('pages-env.mjs', import.meta.url));
    const cli = spawnSync(process.execPath, [entry], { env, encoding:'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout.includes(`PUBLIC_URL=${env.SITE_BASE_URL}\n`), true);
  }
});

test('default disabled and deployed settings fail closed', () => {
  const result = pagesBuildConfiguration({ GITHUB_REPOSITORY:'Examples/reading-club' });
  assert.equal(result.REACT_APP_BOOKCLUB_CHAT_ENABLED, 'false');
  assert.equal(result.SITE_BASE_URL, 'https://examples.github.io/reading-club/');
  assert.throws(() => pagesBuildConfiguration({ GITHUB_REPOSITORY:'Examples/reading-club', BOOKCLUB_CHAT_ENABLED:'true' }), /explicitly/);
  assert.throws(() => pagesBuildConfiguration({ SITE_BASE_URL:'https://examples.github.io/reading-club/', BOOKCLUB_CHAT_ENABLED:'maybe' }), /true or false/);
  assert.throws(() => pagesBuildConfiguration({ ...fixture('fork'), BOOKCLUB_CHAT_ENABLED:'true', BOOKCLUB_API_URL:'https://example.org/?\nPUBLIC_URL=injected' }));
  for (const invalid of ['https://example.org/library', 'https://example.org/library/?', 'https://example.org/library/#', 'https://example.org/x/../library/', 'https://user@example.org/library/', 'http://example.org/library/']) {
    assert.throws(() => exactBase(invalid));
  }
  assert.throws(() => exactBase('http://0.0.0.0:8788/', true));
  assert.throws(() => exactBase('http://localhost/', true));
});

test('trust is literal and same-account IAM resources are validated', () => {
  assert.equal(publisherSubject({ repository:'user/repo', environment:'protected-publisher' }), 'repo:user/repo:environment:protected-publisher');
  for (const candidate of [{branch:'*'}, {branch:'master', environment:'prod'}, {branch:'../other'}, {environment:'prod:evil'}, {environment:'prod\nx=y'}]) {
    assert.throws(() => publisherSubject({ repository:'user/repo', ...candidate }));
  }
  const config = input();
  config.bedrock.profileArn = config.bedrock.profileArn.replace('123456789012', '000000000000');
  assert.throws(() => stackParameters(config), /exact Ohio/);
  const wildcard = input();
  wildcard.bedrock.destinationArns = ['arn:aws:bedrock:*::foundation-model/amazon.ergo-1.0'];
  assert.throws(() => stackParameters(wildcard), /exact US Ergo/);
});

test('PKCE builds S256 authorization with exact callback and per-request scope', () => {
  const state = randomToken();
  const verifier = randomToken();
  const testConfig = { domain:fixture('fork').BOOKCLUB_COGNITO_DOMAIN, clientId:'notarealclientid', redirectUri:'http://localhost:8788/', state, verifier };
  const auth = authorizeRequest(testConfig).searchParams;
  assert.equal(auth.get('state'), state);
  assert.equal(auth.get('redirect_uri'), testConfig.redirectUri);
  assert.equal(auth.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(auth.get('code_verifier'), null);
  assert.equal(auth.get('scope'), 'openid bookclub/chat');
  assert.equal(authorizeRequest({ ...testConfig, withoutScope:true }).searchParams.get('scope'), 'openid');
});

test('smoke verifies public preflight, anonymous denial and bounded scoped result', async () => {
  const requests = [];
  const fixtureHeaders = { 'access-control-allow-origin':'https://example.org' };
  const fetchImpl = async (url, options) => {
    requests.push({ url:String(url), ...options });
    if (options.method === 'OPTIONS') return new Response(null, { status:204, headers:{ ...fixtureHeaders,
      'access-control-allow-methods':'POST,OPTIONS', 'access-control-allow-headers':'authorization, content-type' } });
    if (!options.headers.Authorization) return new Response(null, { status:401 });
    const { requestId } = JSON.parse(options.body);
    return Response.json({ answer:'Fixture', sources:[], catalogUpdatedAt:'2026-01-01T12:00:00Z', requestId }, { headers:fixtureHeaders });
  };
  const result = await verifyApi({ api:'https://example.net/dev', siteOrigin:'https://example.org', token:'not-real', withoutScope:false, fetchImpl });
  assert.deepEqual(result, { preflight:204, anonymous:401, scoped:200, catalogUpdatedAt:'2026-01-01T12:00:00Z' });
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.equal(requests[1].headers.Authorization, undefined);
  assert.equal(requests[2].headers.Authorization, 'Bearer not-real');
  assert.match(requests[2].url, /\/dev\/chat$/);
  assert.equal(JSON.stringify(result).includes('not-real'), false);
});
