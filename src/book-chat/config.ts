import { configuredSite } from "../siteConfig";

const loopback = (host: string) => ["localhost", "127.0.0.1"].includes(host);

export interface ChatConfig {
  mode: "demo" | "member";
  apiUrl: string;
  siteUrl: URL;
  cognito?: { domain: string; issuer: string; clientId: string };
}

function secureUrl(value: string | undefined, allowLocal: boolean): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && !(allowLocal && url.protocol === "http:" && loopback(url.hostname))) ||
      url.username || url.password || url.search || url.hash
    ) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export interface ConfigInput {
  enabled?: string;
  demo?: string;
  apiUrl?: string;
  domain?: string;
  issuer?: string;
  clientId?: string;
  site?: URL;
}

export function resolveChatConfig(input: ConfigInput, current: URL, development: boolean): ChatConfig | undefined {
  if (input.enabled !== "true") return undefined;
  if (development && input.demo === "true" && loopback(current.hostname)) {
    const api = secureUrl(input.apiUrl || "http://" + current.hostname + ":8787", true);
    if (!api || !loopback(api.hostname)) return undefined;
    return { mode: "demo", apiUrl: api.href.replace(/\/$/, ""), siteUrl: new URL("/", current.origin) };
  }
  const { site, clientId } = input;
  const api = secureUrl(input.apiUrl, development);
  const domain = secureUrl(input.domain, false);
  const issuer = secureUrl(input.issuer, false);
  if (!site || site.origin !== current.origin || site.pathname !== current.pathname ||
      !api || !domain || domain.pathname !== "/" || !issuer ||
      !clientId || !/^[a-zA-Z0-9]{1,128}$/.test(clientId)) return undefined;
  return {
    mode: "member",
    apiUrl: api.href.replace(/\/$/, ""),
    siteUrl: site,
    cognito: { domain: domain.origin, issuer: issuer.href.replace(/\/$/, ""), clientId },
  };
}

export const chatConfig = resolveChatConfig({
  enabled: process.env.REACT_APP_BOOKCLUB_CHAT_ENABLED,
  demo: process.env.REACT_APP_BOOKCLUB_DEMO,
  apiUrl: process.env.REACT_APP_BOOKCLUB_API_URL,
  domain: process.env.REACT_APP_BOOKCLUB_COGNITO_DOMAIN,
  issuer: process.env.REACT_APP_BOOKCLUB_COGNITO_ISSUER,
  clientId: process.env.REACT_APP_BOOKCLUB_COGNITO_CLIENT_ID,
  site: configuredSite,
}, new URL(window.location.href), process.env.NODE_ENV === "development");
