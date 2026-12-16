/* Browser-local smoke only. Requires Playwright and Chromium; no live AWS or real ratings. */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = process.env.BOOKCLUB_BROWSER_URL || "http://localhost:3000/";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Use a loopback demo URL");
const executablePath = process.env.CHROMIUM_PATH || undefined;

async function main() {
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true });
    const requests = [];
    const pageErrors = [];
    const publicCacheReads = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/cache/")) publicCacheReads.push(request.url());
      if (request.method() === "POST" && new URL(request.url()).pathname === "/chat") requests.push(request.postDataJSON());
    });
    await page.goto(base);
    const trigger = page.getByRole("button", { name: "Ask the Book Club" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Ask the Book Club" });
    await dialog.waitFor();
    const dismiss = dialog.getByRole("button", { name: "Close" });
    await dismiss.waitFor();
    const box = await dialog.boundingBox();
    assert.ok(box && Math.abs(box.width - 390) <= 2, JSON.stringify(box));
    await page.waitForFunction(() => document.activeElement?.textContent === "Ask the Book Club");
    assert.equal(requests.length, 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.id === "book-chat-trigger");

    await trigger.click();
    await dialog.getByRole("button", { name: "Sign in to chat" }).click();
    await dialog.getByRole("button", { name: "Which books did we rate highest?" }).click();
    await dialog.getByText("Book Club · Spoiler-free", { exact: true }).waitFor();
    assert.equal(requests[0].allowSpoilers, false);
    assert.deepEqual(requests[0].history, []);
    const firstLink = dialog.getByRole("list", { name: "Book sources" }).getByRole("link").first();
    await firstLink.waitFor();
    const link = await firstLink.getAttribute("href");
    assert.match(link, /^#\/book\//);
    await firstLink.click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForURL(u => u.hash === link);
    await page.evaluate(() => { window.location.hash = "#/book/the_glass_orchard"; });
    await page.getByRole("heading", { name: /The Glass Orchard/ }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Full plot recap/ }).count(), 0);
    await page.getByRole("button", { name: "Discuss this book" }).click();
    await dialog.waitFor();
    const input = dialog.getByRole("textbox", { name: "Your message" });
    await input.waitFor();
    assert.equal(await page.getByRole("button", { name: /^Full plot recap/ }).count(), 1);
    await dialog.getByRole("button", { name: "Full plot recap (includes ending)" }).click();
    await dialog.getByText("Book Club · Spoilers allowed", { exact: true }).waitFor();
    await dialog.getByText(/the orchard keeper is revealed to be the moon/i).waitFor();
    assert.equal(requests[1].allowSpoilers, true);
    assert.deepEqual(requests[1].history, []);
    assert.equal(typeof requests[1].bookId, "string");

    await input.fill("Give me a spoiler-free overview of this book");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await dialog.getByText("Book Club · Spoiler-free", { exact: true }).nth(1).waitFor();
    assert.equal(requests[2].allowSpoilers, false);
    assert.deepEqual(requests[2].history, []);
    assert.equal(requests[1].bookId, requests[2].bookId);
    assert.doesNotMatch(await dialog.locator(".book-chat-line").last().innerText(), /keeper is revealed to be the moon/i);

    await page.route("**/chat", async route => {
      await route.abort("failed");
      await page.unroute("**/chat");
    }, { times: 1 });
    await input.fill("Who picked it?");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await dialog.getByRole("button", { name: "Retry same message" }).click();
    await dialog.getByText("Book Club · Spoiler-free", { exact: true }).nth(2).waitFor();
    assert.equal(requests[3].requestId, requests[4].requestId);

    await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
    await dialog.getByRole("button", { name: "Sign in to chat" }).waitFor();
    assert.equal(await dialog.getByRole("log").count(), 0);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(publicCacheReads, []);
    console.log("PASS: mobile drawer, keyboard focus & Escape, local sign-in, ranking, validated deep link, per-turn spoilers, same-ID retry, logout");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
