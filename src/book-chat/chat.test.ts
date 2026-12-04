import { approvedBaseUrl } from "../siteConfig";
import { safeReturnState } from "./auth";
import { ChatRequest, knownSourceLink, postChat, referencesPriorBook } from "./client";
import { resolveChatConfig } from "./config";

const fake = {
  enabled: "true",
  apiUrl: "https://example-api.execute-api.us-east-2.amazonaws.com/dev",
  domain: "https://example.auth.us-east-2.amazoncognito.com",
  issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_synthetic",
  clientId: "FakeClientId",
};

describe("deployment config", () => {
  it.each(["fork", "upstream"])("uses the exact %s origin and path for managed login", host => {
    const site = approvedBaseUrl("https://" + host + ".github.io/book-club/")!;
    const current = new URL(site.href + "?code=temporary&state=temporary");
    expect(resolveChatConfig({ ...fake, site }, current, false)?.siteUrl.href).toBe(site.href);
    expect(resolveChatConfig({ ...fake, site }, new URL("https://other.github.io/book-club/"), false)).toBeUndefined();
    expect(resolveChatConfig({ ...fake, site }, new URL(site.origin + "/"), false)).toBeUndefined();
  });

  it("fails closed for default-off, invalid credentials origins, and production attempts to enable demo", () => {
    const site = approvedBaseUrl("https://fork.github.io/book-club/")!;
    expect(resolveChatConfig({ ...fake, enabled: undefined, site }, site, false)).toBeUndefined();
    expect(resolveChatConfig({ ...fake, domain: "http://login.invalid", site }, site, false)).toBeUndefined();
    expect(resolveChatConfig({ enabled: "true", demo: "true" }, new URL("http://localhost:3000/"), false)).toBeUndefined();
    expect(approvedBaseUrl("https://fork.github.io/book-club")).toBeUndefined();
    expect(approvedBaseUrl("https://username@fork.github.io/book-club/")).toBeUndefined();
  });

  it("only enables local fixture mode against a loopback API", () => {
    const local = new URL("http://localhost:3000/");
    expect(resolveChatConfig({ enabled: "true", demo: "true" }, local, true)?.apiUrl).toBe("http://localhost:8787");
    expect(resolveChatConfig({ enabled: "true", demo: "true", apiUrl: "https://example.invalid" }, local, true)).toBeUndefined();
  });
});

describe("routing and source anchors", () => {
  it("only retains a supported hash return route and drawer state", () => {
    expect(safeReturnState({ route: "#/book/the_martian", drawerOpen: true, token: "not retained" }))
      .toEqual({ route: "#/book/the_martian", drawerOpen: true });
    expect(safeReturnState({ route: "https://example.invalid", drawerOpen: "true" }))
      .toEqual({ route: "#/", drawerOpen: false });
    expect(safeReturnState({ route: "#//example.invalid" }).route).toBe("#/");
    expect(safeReturnState({ route: "#/book/foo?state=not-a-route" }).route).toBe("#/");
  });

  it("only follows a server source link if it matches a known local ID exactly", () => {
    const source = { id: "id", bookId: "a_book,_part_ii", title: "Fixture", href: "#/book/a_book%2C_part_ii" };
    const ids = new Set([source.bookId]);
    expect(knownSourceLink(source, ids)).toBe(source.href);
    expect(knownSourceLink({ ...source, href: "https://example.invalid" }, ids)).toBeUndefined();
    expect(knownSourceLink(source, new Set())).toBeUndefined();
    expect(knownSourceLink({ ...source, href: undefined }, ids)).toBeUndefined();
  });

  it("recognizes a follow-up without treating named books as references", () => {
    expect(referencesPriorBook("Tell me more")).toBe(true);
    expect(referencesPriorBook("Who picked it?")).toBe(true);
    expect(referencesPriorBook("Summarize A New Book")).toBe(false);
  });
});

describe("chat transport", () => {
  const request: ChatRequest = {
    requestId: "00000000-0000-4000-8000-000000000000",
    message: "What did we think of this book?", history: [], allowSpoilers: false,
  };
  const send = () => postChat("https://api.invalid", "fixture-token", request, new AbortController().signal);
  const oldFetch = global.fetch;
  afterEach(() => { global.fetch = oldFetch; });

  function mockReply(status: number, body: unknown) {
    const mock = jest.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => body });
    global.fetch = mock;
    return mock;
  }

  it("sends a scoped bearer header and accepts only the matching response ID", async () => {
    const mock = mockReply(200, { answer: "<em>plain model text</em>", requestId: request.requestId, sources: [] });
    await expect(send()).resolves.toMatchObject({ answer: "<em>plain model text</em>", requestId: request.requestId });
    expect(mock.mock.calls[0][1]).toMatchObject({ headers: { Authorization: "Bearer fixture-token" }, redirect: "error" });
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual(request);
    mockReply(200, { answer: "stale", requestId: "different" });
    await expect(send()).rejects.toMatchObject({ retry: "same" });
  });

  it("reuses the original request after an interrupted response body", async () => {
    const controller = new AbortController();
    global.fetch = jest.fn().mockResolvedValue({ status: 200, ok: true, json: async () => {
      controller.abort();
      throw new Error("fixture transport interruption");
    } });
    await expect(postChat("https://api.invalid", "fixture-token", request, controller.signal))
      .rejects.toMatchObject({ retry: "same" });
  });

  it.each([ [202, "same"], [400, "none"], [401, "none"], [403, "none"], [409, "new"], [429, "same"], [504, "same"] ])
    ("gives actionable feedback for a gateway %s", async (status, retry) => {
      mockReply(status as number, {});
      await expect(send()).rejects.toMatchObject({ status, retry });
    });
});
