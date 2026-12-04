import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_PATH = /^\/(?:[a-zA-Z0-9_.-]+\/)*$/;
const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ACCOUNT = '[0-9]{12}';
const MDL = 'amazon\\.ergo-1\\.0';
export const REGION = 'us-east-2';

/** Refuse aliases or folded strings; Cognito redirect/logout addresses are exact. */
export function exactBase(value, local = false) {
  if (typeof value !== 'string') throw Error('Site base URL must be a string.');
  let url;
  try { url = new URL(value); } catch { throw Error('Invalid site base URL.'); }
  if (url.href !== value || !SAFE_PATH.test(url.pathname) || /[?#]/.test(value) || url.username || url.password) {
    throw Error('Use a canonical site base URL with a trailing slash, no credentials, query or fragment.');
  }
  if (local ? url.protocol !== 'http:' || !LOCAL.has(url.hostname) || !url.port
    : url.protocol !== 'https:' || LOCAL.has(url.hostname) || Boolean(url.port)) {
    throw Error(local ? 'A localhost base requires HTTP and an explicit port.' : 'An approved deployed base must be HTTPS without a custom port.');
  }
  return url;
}

function httpsEndpoint(value, key, isOrigin = false) {
  let url;
  try { url = new URL(value); } catch { throw Error(`Set a valid ${key}.`); }
  if (url.protocol !== 'https:' || url.username || url.password || /[?#\s]/.test(value) || url.port ||
    LOCAL.has(url.hostname) || !/^\/(?:[A-Za-z0-9_.-]+\/?)*$/.test(url.pathname) || (isOrigin && url.pathname !== '/')) {
    throw Error(`Set an HTTPS ${key} without credentials, query or fragment.`);
  }
  return url.href.replace(/\/$/, '');
}

export function publisherSubject(publisher) {
  const { repository, branch, environment } = publisher ?? {};
  if (typeof repository !== 'string' || !GITHUB_REPO.test(repository) || Boolean(branch) === Boolean(environment)) {
    throw Error('Publisher must have one repository and exactly one verified branch or protected environment.');
  }
  if (branch) {
    if (typeof branch !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(branch) || /(^[./]|[./]$|\.\.|\/\/|(?:^|\/)\.|\.lock(?:\/|$))/.test(branch)) {
      throw Error('Publisher branch must be an exact Git branch name.');
    }
    return `repo:${repository}:ref:refs/heads/${branch}`;
  }
  if (typeof environment !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(environment)) {
    throw Error('Publisher environment must be an exact protected environment name without spaces.');
  }
  return `repo:${repository}:environment:${environment}`;
}

export function stackParameters(config) {
  const { region, approvedSites, localCallbacks = [], developmentStage = false, publisher,
    oidcProviderArn, cognitoDomainPrefix, bedrock, catalogKey = 'catalog/current.json', dailyQuota = 20 } = config;
  if (region !== REGION) throw Error(`This stack is configured for ${REGION}.`);
  if (!Array.isArray(approvedSites) || approvedSites.length < 1 || !Array.isArray(localCallbacks)) throw Error('List approved sites and local callbacks explicitly.');
  const bases = [...approvedSites.map((site) => exactBase(site)), ...localCallbacks.map((site) => exactBase(site, true))];
  if (bases.length > 10) throw Error('Use at most ten approved callback URLs.');
  const urls = [...new Set(bases.map((u) => u.href))];
  const origins = [...new Set(bases.map((u) => u.origin))];
  if (typeof developmentStage !== 'boolean' || (developmentStage && !localCallbacks.length)) throw Error('A development stage requires an explicit localhost callback.');
  const oidc = new RegExp(`^arn:aws:iam::(${ACCOUNT}):oidc-provider/token\\.actions\\.githubusercontent\\.com$`).exec(oidcProviderArn);
  if (!oidc) throw Error('Use the exact existing GitHub OIDC IAM provider ARN.');
  if (typeof cognitoDomainPrefix !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(cognitoDomainPrefix) || /aws|amazon|cognito/.test(cognitoDomainPrefix)) throw Error('Invalid Cognito domain prefix.');
  if (!Number.isInteger(dailyQuota) || dailyQuota < 1 || dailyQuota > 100) throw Error('Daily quota must be an integer from 1 to 100.');
  if (typeof catalogKey !== 'string' || !/^catalog\/[A-Za-z0-9_-]+\.json$/.test(catalogKey)) throw Error('Invalid catalog object key.');
  const { profileArn, destinationArns, projectArn } = bedrock ?? {};
  if (profileArn !== `arn:aws:bedrock:${REGION}:${oidc[1]}:inference-profile/us.amazon.ergo-1.0`) throw Error('Use the exact Ohio US Ergo profile ARN for this AWS account.');
  if (!Array.isArray(destinationArns) || destinationArns.length < 1 || destinationArns.some((arn) =>
    typeof arn !== 'string' || !new RegExp(`^arn:aws:bedrock:us-[a-z-]+-[0-9]+::foundation-model/${MDL}$`).test(arn))) {
    throw Error('Supply the exact US Ergo destination model ARNs from GetInferenceProfile.');
  }
  if (projectArn && (typeof projectArn !== 'string' || !new RegExp(`^arn:aws:bedrock:${REGION}:${oidc[1]}:project/proj_[a-z0-9]+$`).test(projectArn))) {
    throw Error('Use an Ohio Bedrock project ARN from the same account, or omit it.');
  }
  return {
    SiteBaseUrls: urls.join(','), CorsOrigins: origins.join(','), EnableDevelopmentStage: String(developmentStage),
    CognitoDomainPrefix: cognitoDomainPrefix, GitHubOidcProviderArn: oidcProviderArn, PublisherSubject: publisherSubject(publisher),
    CatalogKey: catalogKey, BedrockModelId: 'us.amazon.ergo-1.0', BedrockInferenceProfileArn: profileArn,
    BedrockDestinationModelArns: [...new Set(destinationArns)].join(','), BedrockProjectArn: projectArn || 'none', DailyQuota: String(dailyQuota),
  };
}

export function samConfig(config) {
  const parameters = stackParameters(config);
  if (typeof config.stackName !== 'string' || !/^[A-Za-z][A-Za-z0-9-]{0,74}$/.test(config.stackName)) throw Error('Invalid stack name.');
  if (Object.values(parameters).some((value) => /[\s"'=]/.test(value))) throw Error('Unsafe SAM parameter value.');
  const overrides = Object.entries(parameters).map(([key,value]) => `${key}=${value}`).join(' ');
  return `version = 0.1\n\n[default.deploy.parameters]\nregion = "${REGION}"\nstack_name = "${config.stackName}"\nresolve_s3 = true\nconfirm_changeset = true\ncapabilities = "CAPABILITY_IAM"\nparameter_overrides = ${JSON.stringify(overrides)}\n`;
}

export function pagesBuildConfiguration(env) {
  const enabled = env.BOOKCLUB_CHAT_ENABLED === 'true';
  if (env.BOOKCLUB_CHAT_ENABLED && !['true', 'false'].includes(env.BOOKCLUB_CHAT_ENABLED)) throw Error('BOOKCLUB_CHAT_ENABLED must be true or false.');
  const explicit = env.SITE_BASE_URL;
  const repo = env.GITHUB_REPOSITORY;
  if (!explicit && (enabled || !repo || !GITHUB_REPO.test(repo))) throw Error('Set SITE_BASE_URL explicitly before enabling the chat build.');
  const [owner, slug] = (repo ?? '/').split('/');
  const site = exactBase(explicit || `https://${owner.toLowerCase()}.github.io/${slug}/`);
  const output = { SITE_BASE_URL: site.href, PUBLIC_URL: site.href, REACT_APP_SITE_BASE_URL: site.href, REACT_APP_BOOKCLUB_CHAT_ENABLED: String(enabled) };
  if (!enabled) return output;
  const { BOOKCLUB_API_URL: api, BOOKCLUB_COGNITO_DOMAIN: domain, BOOKCLUB_COGNITO_CLIENT_ID: clientId,
    BOOKCLUB_COGNITO_ISSUER: issuer, BOOKCLUB_AWS_REGION: region = REGION } = env;
  if (typeof clientId !== 'string' || !/^[a-z0-9]{6,64}$/.test(clientId)) throw Error('Set BOOKCLUB_COGNITO_CLIENT_ID to the public SPA client ID.');
  if (region !== REGION) throw Error(`BOOKCLUB_AWS_REGION must be ${REGION}.`);
  return { ...output, REACT_APP_BOOKCLUB_API_URL: httpsEndpoint(api, 'BOOKCLUB_API_URL'),
    REACT_APP_BOOKCLUB_COGNITO_DOMAIN: httpsEndpoint(domain, 'BOOKCLUB_COGNITO_DOMAIN', true),
    REACT_APP_BOOKCLUB_COGNITO_CLIENT_ID: clientId,
    REACT_APP_BOOKCLUB_COGNITO_ISSUER: httpsEndpoint(issuer, 'BOOKCLUB_COGNITO_ISSUER'),
    REACT_APP_BOOKCLUB_COGNITO_REGION: region, REACT_APP_BOOKCLUB_DEMO: 'false' };
}

const invoked = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invoked) {
  try {
    const [command, path] = process.argv.slice(2);
    if (!path || !['parameters', 'samconfig'].includes(command)) throw Error('Usage: node config/configure.mjs parameters|samconfig deployment.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    process.stdout.write(command === 'parameters' ? `${JSON.stringify(stackParameters(config), null, 2)}\n` : samConfig(config));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
