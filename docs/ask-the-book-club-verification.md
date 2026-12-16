# Local release verification

No real member scores, AWS credentials, or production sign-ins were used by the tests. Browser smoke tests intercept production-shaped hosts and external library traffic with synthetic responses; they did not visit or publish either live site.

| Check | Result |
| --- | --- |
| Upstream-sync production build | Passed on the stock synced tree with Yarn Classic frozen lockfile. |
| Node integration, normalization/publication, config and artifact guards | 35 passed. Includes keyed joins, scores/ties, zero exclusion, partial/truncated input retention, atomic digest/version approval, quota/idempotency/rollover, shared deadline, mocked Bedrock and DynamoDB, and private source isolation. |
| React unit tests and TypeScript | 16 tests passed; `tsc --noEmit` passed. |
| Chromium demo | Passed mobile drawer width, keyboard and focus, mock sign-in, rankings and source links, one-turn recap consent, subsequent clean overview, same-ID retry and sign-out. |
| Chromium mocked hosted login | Passed S256 challenge/verifier, return to the same book and drawer, OAuth query cleanup, scoped bearer token, rejecting bad state/nonce, and logout. No live Cognito. |
| Fork-shaped production build | Passed with chat disabled. Chromium passed history, book details, theme, mocked library search, and bylaws. |
| Upstream-shaped production build | Passed with a synthetic enabled configuration; Chromium also verified the signed-out drawer and no anonymous chat POST. |
| Before/after asset audit | Both build configs passed; compared all five legacy public cache assets with source files and four data caches byte-for-byte with the synced baseline. No new ratings snapshot or private catalog public asset. |
| SAM 1.174.1 | Source and built-template `sam validate --lint` passed; `sam build` and Lambda import passed. The SAM transform retained exact CORS and scoped JWT authorization. |
| GitHub Actions definitions | `actionlint` passed for both workflows. They were not dispatched. |

The production build emitted an outdated Browserslist database notice and runtime deprecation notices from the existing toolchain; the builds completed.

## Reproduce the local checks

Run the two local demo commands in the repository README. With Playwright and its Chromium browser available, run `node scripts/test/chat-browser.cjs` while the UI and demo server are up. The auth smoke test uses the fixture Site base and intercepts requests; supply its arguments as documented in that script. Tests accept an optional `CHROMIUM_PATH` for an existing compatible Chromium binary.

```sh
node --test backend/test/*.test.mjs backend/catalog/catalog.test.mjs backend/config/configure.test.mjs scripts/test/check-pages-build.test.mjs
CI=true yarn test --watchAll=false --runInBand
yarn tsc --noEmit
actionlint .github/workflows/build-pages.yml .github/workflows/weekly-cache-update.yml
```

The [deployment runbook](ask-the-book-club-deployment.md) covers the two fixture build configurations, local PKCE probe, and source/built SAM commands. For production-shaped local browser checks, run `node scripts/test/pages-browser.cjs <build-directory> <site-base-url> <true-or-false>`. The script reads build files locally and substitutes a synthetic book and library response.

## Not run against production

No fork/upstream master merge, Pages publish, AWS deployment, live SheetDB fetch/private object publication, Cognito/Ergo test, or membership invitation. Use the runbook's operator checklist to verify those after review. The browser and mock tests are not substitutes for live authorization, availability, rate-limit, or real-model spoiler checks.
