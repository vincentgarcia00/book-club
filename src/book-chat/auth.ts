import { InMemoryWebStorage, UserManager, WebStorageStateStore } from "oidc-client-ts";
import { chatConfig, ChatConfig } from "./config";

export interface ChatAuth {
  token?: string;
  expiresAt?: number;
  restoreOpen?: boolean;
  error?: string;
}

interface ReturnState { route: string; drawerOpen: boolean }

export function safeReturnState(value: unknown): ReturnState {
  const state = value && typeof value === "object" ? value as Partial<ReturnState> : {};
  const route = typeof state.route === "string" && state.route.length <= 1024 &&
    /^#\/(?:book\/[^/?#]+|search\/[^?#]+|bylaws)?$/.test(state.route) &&
    !Array.from(state.route).some(char => char === "\\" || char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) ? state.route : "#/";
  return { route, drawerOpen: state.drawerOpen === true };
}

let client: UserManager | undefined;
const getClient = (cfg: ChatConfig) => {
  if (!cfg.cognito) throw new Error("Missing Cognito configuration");
  if (!client) client = new UserManager({
    authority: cfg.cognito.issuer,
    client_id: cfg.cognito.clientId,
    redirect_uri: cfg.siteUrl.href,
    response_type: "code",
    response_mode: "query",
    scope: "openid bookclub/chat",
    automaticSilentRenew: false,
    monitorSession: false,
    loadUserInfo: false,
    requestTimeoutInSeconds: 12,
    stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  });
  return client;
};

export async function initializeChatAuth(): Promise<ChatAuth> {
  const cfg = chatConfig;
  if (cfg?.mode !== "member") return {};
  const current = new URL(window.location.href);
  if (!current.searchParams.has("code") && !current.searchParams.has("error")) return {};
  const callback = current.href;
  const clean = new URL(cfg.siteUrl);
  try {
    if (!current.searchParams.has("state")) throw new Error("Missing OAuth state");
    const user = await getClient(cfg).signinRedirectCallback(callback);
    if (user.expired || !user.access_token || !user.expires_at || !user.scopes.includes("bookclub/chat")) {
      throw new Error("No valid chat scope");
    }
    const state = safeReturnState(user.state);
    clean.hash = state.route;
    return { token: user.access_token, expiresAt: user.expires_at * 1000, restoreOpen: state.drawerOpen };
  } catch {
    try { await getClient(cfg).removeUser(); } catch { /* No reusable local session. */ }
    return { restoreOpen: true, error: "Sign-in didn’t complete. Please try again with your club invitation." };
  } finally {
    window.history.replaceState(null, "", clean.href);
  }
}

export async function startCognitoSignIn(): Promise<void> {
  const cfg = chatConfig;
  if (cfg?.mode !== "member") throw new Error("No hosted login");
  await getClient(cfg).signinRedirect({
    nonce: window.crypto.randomUUID(),
    state: safeReturnState({ route: window.location.hash || "#/", drawerOpen: true }),
    prompt: "login",
  });
}

export async function signOutHosted(): Promise<void> {
  const cfg = chatConfig;
  if (cfg?.mode !== "member" || !cfg.cognito) return;
  try { await getClient(cfg).removeUser(); } finally {
    // Cognito's managed logout uses logout_uri, not the generic OIDC end-session parameter.
    const target = new URL("/logout", cfg.cognito.domain);
    target.searchParams.set("client_id", cfg.cognito.clientId);
    target.searchParams.set("logout_uri", cfg.siteUrl.href);
    window.location.assign(target.href);
  }
}
