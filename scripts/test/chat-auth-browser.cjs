/*
 * Optional local integration smoke: start CRA with member-mode env and these fake endpoints:
 * REACT_APP_BOOKCLUB_CHAT_ENABLED=true REACT_APP_SITE_BASE_URL=http://localhost:3000/
 * REACT_APP_BOOKCLUB_API_URL=https://api.bookclub.test
 * REACT_APP_BOOKCLUB_COGNITO_DOMAIN=https://auth.bookclub.test
 * REACT_APP_BOOKCLUB_COGNITO_ISSUER=https://issuer.bookclub.test/pool
 * REACT_APP_BOOKCLUB_COGNITO_CLIENT_ID=SyntheticClient123
 * No network traffic to external domains is needed: Playwright supplies synthetic OIDC and API fixtures.
 */
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const { chromium } = require("playwright");

const base = "http://localhost:3000/";
const authority = "https://issuer.bookclub.test/pool";
const hosted = "https://auth.bookclub.test";
const api = "https://api.bookclub.test";
const clientId = "SyntheticClient123";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...publicKey.export({ format: "jwk" }), kid: "local-fixture", alg: "RS256", use: "sig" };
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims) {
  const data = b64({ alg: "RS256", kid: key.kid, typ: "JWT" }) + "." + b64(claims);
  return data + "." + sign("sha256", Buffer.from(data), privateKey).toString("base64url");
}
const cors = {
  "access-control-allow-origin": new URL(base).origin,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization",
};

async function runScenario(browser, mode) {
  const page = await browser.newPage();
  const errors = [];
  const calls = { tokens: 0, responses: 0, logout: 0 };
  let authParams;
  let accessToken;
  page.on("pageerror", e => errors.push(e.message));

  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const fulfill = json => route.fulfill({ json, headers: cors });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (url.origin === new URL(base).origin) {
      if (url.pathname === "/cache/books.json") return fulfill([{ title: "Synthetic Read", author: "Fixture Writer", year: "2025", best_of: false, worst_of: false }]);
      if (url.pathname === "/cache/stats.json") return fulfill([{ genre: "Fantasy", year_published: 2024 }]);
      if (url.pathname === "/cache/config.json") return fulfill({ last_updated: "fixture" });
      return route.continue();
    }
    if (url.href === authority + "/.well-known/openid-configuration") {
      return fulfill({ issuer: authority, authorization_endpoint: hosted + "/oauth2/authorize",
        token_endpoint: hosted + "/oauth2/token", jwks_uri: authority + "/.well-known/jwks.json" });
    }
    if (url.href === authority + "/.well-known/jwks.json") return fulfill({ keys: [key] });
    if (url.href.startsWith(hosted + "/oauth2/authorize?")) {
      authParams = url.searchParams;
      assert.equal(authParams.get("response_type"), "code");
      assert.equal(authParams.get("code_challenge_method"), "S256");
      assert.equal(authParams.get("redirect_uri"), base);
      assert.equal(authParams.get("scope"), "openid bookclub/chat");
      assert.ok(authParams.get("state") && authParams.get("nonce"));
      const redirect = new URL(base);
      redirect.searchParams.set("code", "local-fixture-code");
      redirect.searchParams.set("state", mode === "wrong-state" ? "invalid-local-fixture" : authParams.get("state"));
      return route.fulfill({ status: 303, headers: { location: redirect.href } });
    }
    if (url.href === hosted + "/oauth2/token") {
      calls.tokens++;
      const body = new URLSearchParams(req.postData());
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(body.get("code"), "local-fixture-code");
      const verifier = body.get("code_verifier");
      assert.ok(verifier);
      assert.equal(createHash("sha256").update(verifier).digest("base64url"), authParams.get("code_challenge"));
      const now = Math.floor(Date.now() / 1000);
      const common = { iss: authority, sub: "synthetic-member", exp: now + 120, iat: now };
      accessToken = token({ ...common, client_id: clientId, scope: "openid bookclub/chat", token_use: "access" });
      return fulfill({
        id_token: token({ ...common, aud: clientId, nonce: mode === "wrong-nonce" ? "invalid-local-fixture" : authParams.get("nonce"), token_use: "id" }),
        access_token: accessToken, token_type: "Bearer", expires_in: 120, scope: "openid bookclub/chat",
      });
    }
    if (url.href === api + "/chat") {
      calls.responses++;
      assert.equal(req.headers().authorization, "Bearer " + accessToken);
      const body = req.postDataJSON();
      return fulfill({ answer: "Local signed-in answer", sources: [], requestId: body.requestId, allowSpoilers: false });
    }
    if (url.href.startsWith(hosted + "/logout?")) {
      calls.logout++;
      assert.equal(url.searchParams.get("client_id"), clientId);
      assert.equal(url.searchParams.get("logout_uri"), base);
      return route.fulfill({ status: 303, headers: { location: base } });
    }
    return route.abort();
  });

  await page.goto(base + "#/book/synthetic_read");
  await page.getByRole("button", { name: "Discuss this book" }).click();
  await page.getByRole("button", { name: "Sign in to chat" }).click();

  if (mode === "success") {
    await page.waitForURL(base + "#/book/synthetic_read");
    await page.getByText("Discussing", { exact: false }).waitFor();
    await page.getByRole("textbox", { name: "Your message" }).fill("Discuss this book");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("Local signed-in answer").waitFor();
    assert.equal(calls.responses, 1);
    assert.equal(calls.tokens, 1);
    assert.equal(await page.evaluate(() => Object.values(sessionStorage).some(s => s.includes("access_token"))), false);
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.waitForURL(base);
    await page.getByRole("button", { name: "Ask the Book Club" }).click();
    await page.getByRole("button", { name: "Sign in to chat" }).waitFor();
    assert.equal(calls.logout, 1);
  } else {
    await page.getByText(/Sign-in didn’t complete/).waitFor();
    assert.equal(new URL(page.url()).search, "");
    assert.equal(calls.responses, 0);
    assert.equal(calls.tokens, mode === "wrong-state" ? 0 : 1);
  }
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true, args: ["--no-sandbox"] });
  try {
    for (const mode of ["success", "wrong-state", "wrong-nonce"]) await runScenario(browser, mode);
    console.log("PASS: hosted-login URL, S256 exchange, state and nonce checks, query cleanup, return to book, scope bearer, and hosted logout (mock only)");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
