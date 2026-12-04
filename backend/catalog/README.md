# Private catalog contract

The publisher reads Book List, Book Stats and ⭐️ Ratings from the configured
SheetDB API, using the exact tab names and the existing bearer authorization.
The sources must all return a structurally valid, nonempty JSON array; a green
public cache job does not prove the private reads succeeded. Worksheet
inspection verified the three tabs, their header names, eight rating-reader
columns, and 189/189/166 reading-title rows at kickoff. The 416 numeric values
observed in the bounded ratings grid were all between 0 and 5, inclusive;
there was no formal validation rule on the inspected sample. The rating
normalizer therefore treats zero and blanks as unrated and accepts numeric
values greater than zero and no more than five. Inspect the source rubric
before changing that ceiling or raising the loss threshold.

A snapshot at schema version 1 contains:

- `generatedAt`: UTC time of the validated candidate.
- `sourceTabs`: exact source tab names keyed `list`, `stats`, and `ratings`.
- `counts`: each source's nonempty row count before joining and output
  `records` count; publication rejects any source loss greater than 10%
  relative to the current snapshot without an exact manual approval.
- `warnings`: aggregate `{tab,code,count}` diagnostics, never row contents.
- `readers`: rating-column display aliases.
- `records`: list-ordered rows with `id` (internal), nullable `siteId`,
  `title`, `author`, `series`, `year`, `status` (`read`, `current`, or
  `upcoming`), `pickedBy`, `dateRead`, `goodreadsLink`, `bestOf`, `worstOf`,
  `yearPublished`, `pages`, `genres`, `summary`, `generalThoughts`,
  `ratings` (alias to eligible numeric vote or null), and `sheetAverage`
  (source value, not the displayed recalculation). Ambiguous enrichment is
  omitted. Colliding website IDs are null for all affected records.

The reviewed digest hashes the canonical normalized snapshot content excluding
the refresh timestamp, so it can be reproduced on a fresh manual re-read.
Run the active publisher first without inputs for the candidate counts and
digest; a first publication requires the reviewed digest and prior version
`NONE`. An approved row-loss override requires the reviewed digest and exact
current S3 version. The scoped GitHub role does not list the bucket, so an
absent key may look like an S3 access error; bootstrap never overwrites an
existing object, because even an approved bootstrap uses S3's create-only
precondition. Routine updates condition on the current object's ETag. Never
delete the previous catalog to bypass review. Verify the returned S3 version
after publishing.

For synthetic development:

```sh
node --test backend/catalog/catalog.test.mjs
node backend/catalog/seed.mjs --fixture --output /tmp/bookclub-fixture.json
```

For an operator-only seed, export each required tab as CSV or an equivalent
JSON array keyed by exact headers. Keep all exports and the generated snapshot
outside the repository. Use a new, private output path:

```sh
node backend/catalog/seed.mjs \
  --list /private/BookList.csv --stats /private/BookStats.csv \
  --ratings /private/Ratings.csv --output /private/catalog.json
```

The seed command only validates/writes a local file; it never uses AWS or
modifies the workbook. Treat seed data as private, including its member
ratings, and consult the deployment runbook before operator upload. A local
seed does not substitute for the active publisher's successful manual refresh
before first production activation.
