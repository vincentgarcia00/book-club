# Public asset audit

This is an inventory, not a privacy migration. The feature does not remove or change existing public club data. Treat all GitHub Pages assets as public even if the UI does not link to them.

## Before the assistant

Inspected the fork's `master` at `f7fac99`, and the latest successful deployment's `gh-pages` reference at `d416b16` (GitHub Pages deployment history). The files below exist in both the tracked `public/cache/` and deployed `cache/` directory. The fork's and upstream's existing Build Pages workflows run on pushes to `master`; their Thursday / manual cache workflows can separately publish to `gh-pages`. Neither site's publishing settings were changed. The observed publisher branches and approved site URLs are recorded in the deployment runbook.

| Public asset | Rows | Member-related fields and exposure |
| --- | ---: | --- |
| `cache/books.json` | 189 | `picked_by` is nonempty on 182 rows and identifies the recorded book selector. Other fields describe titles, dates, reading status and club distinctions. No member rating fields. |
| `cache/stats.json` | 189 | No structured member identifiers, ratings or read flags. `summary` and `general_thoughts` are public free-text source fields, not verified anonymous summaries. |
| `cache/readerStats.json` | 128 | `title`, `year`, and seven identifiable `reader.<alias>` fields. Across 896 slots, 861 are blank, 30 say read with the club, four say not read and one says did not finish. These are identifiable reading statuses, not numeric ratings. |
| `cache/libraries.json` | 5 | `key`, `name`, `websiteId` describe public library systems, not library accounts. |
| `cache/config.json` | 1 object | `last_updated` only. |

The Pages deployment also includes `index.html`, asset and app manifests, JS/CSS/browser source maps, and static images (including bylaws) and robots metadata. The ratings-tab export is not one of the pre-existing cache assets.

## Checking an assistant build

`node scripts/check-pages-build.mjs build [baseline-build]` requires `SITE_BASE_URL`, checks the produced resource URLs and denies unexpected JSON, private-catalog-like paths and backend markers. It also byte-checks every existing cache file against its corresponding public source. With a synced baseline build, it checks byte equality of all data caches except the operational timestamp config. Run the audit for both build bases and keep the existing `readerStats` concern separate from any decision to remove public member data.

The new publisher stages the named ratings snapshot outside the frontend, then writes only a validated complete snapshot to a private versioned S3 object. The authenticated chat endpoint can return scoped data to signed-in club members; it is not a Pages asset or a public ratings endpoint.
