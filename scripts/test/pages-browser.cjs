/* Static Pages smoke: intercepts all networking; only synthetic books and Libby responses. */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const [folder, site, enabled] = process.argv.slice(2);
if (!folder || !site || !["true", "false"].includes(enabled)) {
  console.error("Usage: node scripts/test/pages-browser.cjs <build-directory> <site-base-url> <chat-enabled:true|false>");
  process.exit(2);
}
const base = new URL(site);
const build = path.resolve(folder);
const title = "Synthetic Pages Smoke Book";
const id = "synthetic_pages_smoke_book";
const cover = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const libraryResult = {
  id: "demo-1", title, firstCreatorName: "Example Writer", covers: {cover150Wide: {href: cover}},
  languages: [{id: "en"}], type: {name: "eBook"}, isOwned: true, isAvailable: true,
};
const inputs = {
  "books.json": [{title, author: "Example Writer", year: "2026", picked_by: "Fixture Reader", image: cover}],
  "stats.json": [{year: 2026, title, genre: "Fantasy", pages: 210}],
  "config.json": {last_updated: "2026-12-01T00:00:00.000Z"},
};
const mime = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".jpeg": "image/jpeg", ".ico": "image/x-icon"};

async function smoke() {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args: ["--no-sandbox"]});
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 780}, isMobile: true, hasTouch: true});
    const errors = [];
    let libbyCalls = 0;
    let chatPosts = 0;
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", async route => {
      const u = new URL(route.request().url());
      if (route.request().method() === "POST" && u.pathname.endsWith("/chat")) chatPosts++;
      if (u.hostname === "thunder.api.overdrive.com") {
        libbyCalls++;
        return route.fulfill({json: {items: [libraryResult]}});
      }
      if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname)) return route.abort();
      const part = decodeURIComponent(u.pathname.slice(base.pathname.length)) || "index.html";
      if (part.startsWith("cache/") && Object.hasOwn(inputs, part.slice(6))) return route.fulfill({json: inputs[part.slice(6)]});
      const file = path.resolve(build, part);
      if (!file.startsWith(build + path.sep)) return route.abort();
      try { return await route.fulfill({body: await fs.readFile(file), contentType: mime[path.extname(file)] || "application/octet-stream"}); }
      catch { return route.fulfill({status: 404, body: "Not found"}); }
    });

    await page.goto(base.href);
    await page.getByPlaceholder("Search books by title or author").waitFor();
    const darkMode = page.getByRole("switch", {name: "Toggle dark mode"});
    const originallyDark = await darkMode.getAttribute("aria-checked");
    await darkMode.click();
    assert.notEqual(await darkMode.getAttribute("aria-checked"), originallyDark);
    const trigger = page.getByRole("button", {name: "Ask the Book Club"});
    assert.equal(await trigger.count(), enabled === "true" ? 1 : 0);
    if (enabled === "true") {
      await trigger.click();
      await page.getByRole("button", {name: "Sign in to chat"}).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", {name: "Ask the Book Club"}).waitFor({state: "hidden"});
    }
    await page.locator(`a[href="#/book/${id}"]`).first().click();
    await page.locator(".book-detail-title").waitFor();
    assert.match(await page.locator(".book-detail-title").textContent(), /Synthetic Pages Smoke Book/);
    assert.equal(await page.getByRole("button", {name: /^Full plot recap/}).count(), 0);
    await page.getByRole("button", {name: "Find on Libby"}).click();
    await page.locator(".library-search-title").first().waitFor();
    assert.equal(libbyCalls, 5);
    await page.getByRole("link", {name: "Bylaws", exact: true}).click();
    await page.getByRole("heading", {name: "Bylaws", exact: true}).waitFor();
    await page.waitForFunction(() => {
      const img = document.querySelector('img[alt="Bylaws"]');
      return img?.complete && img.naturalWidth > 0;
    });
    assert.equal(chatPosts, 0);
    assert.deepEqual(errors, []);
    console.log(`PASS ${base.origin}${base.pathname}: history, detail, dark mode, mocked library search, bylaws, no anonymous chat request, chat enabled=${enabled}`);
  } finally {
    await browser.close();
  }
}
smoke().catch(e => { console.error(e); process.exitCode = 1; });
