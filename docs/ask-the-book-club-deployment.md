# Ask the Book Club: launch, verify, and roll back

The website stays public; Cognito protects only the chat. The chat panel and private publisher both start **disabled**. No AWS deployment or live-site change is part of the implementation PR. Vincent performs deployment, release approval, production tests and invitations. Coordinate the later cutover with the upstream maintainer.

## Review order and preflight

- Review and merge the upstream-sync PR before the implementation PR. Do not merge either before you intend to publish the relevant website changes. On both repositories `master` is the default and is the only push branch for **Build Pages**. Both existing workflow definitions push the built site to `gh-pages`; public deployment records showed `gh-pages` on both repositories at preflight. The public site URLs are `https://vincentgarcia00.github.io/book-club/` (initial rollout) and `https://mknabe.github.io/book-club/` (later rollout). In each repo, verify **Settings → Pages** actually points at the intended source, and **Actions → Weekly Cache Update** is enabled on its default branch. At preflight, **Weekly Cache Update** and GitHub’s managed Pages deployment workflow were active in both repositories. The fork’s **Build Pages** was active, while upstream had **Build Pages** manually disabled; do not assume a push will publish upstream at cutover. Confirm with its maintainer which approved release path to use. Fork schedules can also be disabled by GitHub. Do not alter the current Pages source as part of this release unless you deliberately plan and test that change.
- A successful push to `gh-pages` alone is not a successful site deployment. Verify the Pages deployment job and the served URL. If branch deployment does not trigger, investigate the [GitHub documented restriction](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) that pushes made with `GITHUB_TOKEN` do not trigger branch-source Pages builds; do not add a broad credential or change the publishing source as an incidental fix. Use the currently approved publisher or plan an explicit migration to the official Actions artifact deployment.
- Begin with `BOOKCLUB_CHAT_ENABLED=false` and `BOOKCLUB_CATALOG_PUBLISH_ENABLED=false` in both repositories. No PR, feature branch, or fixture run should deploy or sync public data. Keep public website checks separate from private publisher checks.
- Review the repository’s public-asset inventory. The pre-existing `public/cache/readerStats.json` is not part of the private snapshot. Do not publish the private export, upload it as an Actions artifact, or use it for an issue/PR attachment. Legacy exposure changes need separate review.

## Local and static checks (no AWS account)

Use Node 22 and Yarn Classic; SAM CLI currently uses Node 22 for the Lambda runtime. From the repo root:

```bash
yarn install --frozen-lockfile
npm ci --prefix backend
npm test --prefix backend
node --test backend/catalog/catalog.test.mjs backend/config/configure.test.mjs
CI=true yarn test --watchAll=false
```

In two terminals from the repo root (synthetic data, no credentials):

```bash
npm run demo --prefix backend
```

```bash
REACT_APP_BOOKCLUB_CHAT_ENABLED=true REACT_APP_BOOKCLUB_DEMO=true \
REACT_APP_SITE_BASE_URL=http://localhost:3000/ \
REACT_APP_BOOKCLUB_API_URL=http://localhost:8787 yarn start
```

Visit `http://localhost:3000/`. The fixture endpoint listens on loopback; synthetic answers do not use Bedrock, Cognito or a real workbook. Open the drawer, use the fixture sign-in control, ask for highest-rated books, and compare spoiler-free versus an explicit full recap. The demo flag is not honored in production. For a standalone fixture snapshot, run `node backend/catalog/seed.mjs --fixture --output /tmp/bookclub-fixture.json` (use an unused path).

Both Pages builds share `backend/config/pages-env.mjs` and `scripts/check-pages-build.mjs`; the first generates `PUBLIC_URL` and frontend settings and the second checks asset paths and public cache boundaries. With public placeholder settings, both hosted layouts can be checked without deploying:

```bash
for host in fork upstream; do
  (
    set -a
    . "backend/config/pages.${host}.example.env"
    export BOOKCLUB_CHAT_ENABLED=true
    . <(node backend/config/pages-env.mjs)
    set +a
    CI=false BUILD_PATH="/tmp/bookclub-build-${host}" yarn build
    node scripts/check-pages-build.mjs "/tmp/bookclub-build-${host}"
  ) || exit 1
done
```

Use Bash for this block; do not source an untrusted file. To prove the normal build is off, repeat without the `export BOOKCLUB_CHAT_ENABLED=true` line. These builds use placeholders, so they verify routes/assets only, not login.

Validate and build the exact template to be deployed:

```bash
cd backend
sam validate --lint --region us-east-2
sam build
sam validate --lint --region us-east-2 --template-file .aws-sam/build/template.yaml
cd ..
```

SAM CLI installation and local static validation do not provision any resources. The Lambda build runs `npm ci --omit=dev --ignore-scripts` against committed dependency pins and copies only the runtime source and manifests; test fixtures, catalog exports and local operator files must never enter the deployable ZIP.

## Worksheet and AWS deployment (operator only)

1. Use your intended AWS profile and confirm the caller/account with `aws sts get-caller-identity`. Use Ohio (`us-east-2`). In Bedrock’s Chat/Text playground, select **Amazon Ergo → US inference profile** and verify a short prompt. The model ID is `us.amazon.ergo-1.0`. Obtain the source profile and exact destination model ARNs from the API:

   ```bash
   aws bedrock get-inference-profile --region us-east-2 \
     --inference-profile-identifier us.amazon.ergo-1.0 \
     --query '{profileArn:inferenceProfileArn,destinationArns:models[].modelArn}' --output json
   ```

   If using a Bedrock project, record its exact Ohio account ARN. Use the default project only if it meets the club’s data handling requirements. Configure account-level model invocation logging and project data retention so member transcripts, ratings and prompts are not copied to analytics destinations; do not enable prompt/response logging for this app. If cross-region use is denied, review the [destination Region requirements](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html) rather than widening the scoped IAM policy indiscriminately.
2. Locate the account’s existing `token.actions.githubusercontent.com` IAM OIDC provider ARN (audience `sts.amazonaws.com`). If absent, create it separately following the [GitHub OIDC AWS guide](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws). Do not create a duplicate. For the delivered publisher workflow the exact subject is `repo:vincentgarcia00/book-club:ref:refs/heads/master`. A protected environment subject is supported by the worksheet only if you explicitly configure that environment on the publisher job, enforce the branch/reviewer rules, and verify its token claim. No wildcard subjects.
3. From repo root, copy the sample into a **private directory outside Git**, then edit the placeholders. `approvedSites` holds one exact production URL initially; add the second for overlap only. `localCallbacks` holds exact localhost callback URLs separately. Keep `http://localhost:8788/` for the local PKCE test. An optional `developmentStage` adds `/dev` to the same API, same Cognito pool and same data/quota store; use only a test member. Pure local demo uses synthetic data, not this stage. Remove local callback(s) and set `developmentStage=false` when done if you don't intend to retain local AWS testing. The generator preserves the trailing path slash in OAuth callbacks/logout and extracts only origins for CORS.

   ```bash
   WORK=$(mktemp -d)
   chmod 700 "$WORK"
   cp backend/config/deployment.example.json "$WORK/deployment.json"
   # Edit "$WORK/deployment.json" before continuing: account, profile/destinations, domain, site, publisher.
   cd backend
   node config/configure.mjs parameters "$WORK/deployment.json"
   node config/configure.mjs samconfig "$WORK/deployment.json" > "$WORK/samconfig.toml"
   sam validate --lint --region us-east-2
   sam build
   sam deploy --guided --region us-east-2 --config-file "$WORK/samconfig.toml" --no-execute-changeset
   cd ..
   ```

   Review the CloudFormation change set before executing. Keep the same AWS account, stack name, bucket logical ID/key, Cognito pool/client IDs, chat API, quota table, and request digest secret across updates. Confirm no unexpected replacements. Use the change-set identifier SAM printed if executing via CLI: `aws cloudformation execute-change-set --change-set-name "$CHANGE_SET_ARN" --region us-east-2`. Deployments after the first use the same config generation and `sam deploy --region us-east-2 --config-file "$WORK/samconfig.toml" --no-execute-changeset`; review before executing. Do not accept an anonymous `POST /chat` route. The generated HMAC secret stays in Secrets Manager, resolved by CloudFormation; don't display the Lambda environment or rotate it casually (it is used to detect retry mismatches). Don't put real AWS settings, passwords, temporary exports or secrets into Git.
4. Record the stack outputs after success (read the exact names in `backend/template.yaml`):

   ```bash
   aws cloudformation describe-stacks --region us-east-2 --stack-name "$STACK" \
     --query 'Stacks[0].Outputs[].{Key:OutputKey,Value:OutputValue}' --output table
   ```

   `ApiUrl` (or optional `DevelopmentApiUrl`), `CatalogBucketName`, `CatalogObjectKey`, `PublisherRoleArn`, `UserPoolId`, `ClientId`, `Scope`, `Issuer`, `LoginDomain`. Verify Cognito Essentials managed sign-in, email sign-in, no public self-sign-up, resource scope `bookclub/chat`, and exact callbacks/logout. Default Cognito email is for a small group; check the email delivery quota before bulk invites. Callback and logout use the Pages root, not the hash route; bare domain and missing trailing slash are different from the configured `/book-club/` callback.
5. Create a $5 monthly AWS Budget alert from the Billing console for the app’s spend, using reliable cost-allocation attribution where available; otherwise use a low account-wide alert and review project detail separately. Budget notifications may lag and are not a hard cap. Initial settings: 2 requests/sec with burst 5 per API stage and 20 accepted requests/member/UTC day across stages; Lambda 25 seconds with a 20-second application deadline. Check 429s, API 5xx, Latency, DynamoDB throttles, and model errors in CloudWatch. Application/API logs retain 14 days; S3 noncurrent catalog versions retain 90 days. Only collect IDs, timestamps, version metadata, statuses, usage totals and latency, not prompt or rating text.

## Publish the private catalog and verify before enabling chat

Set GitHub repository **variables** on the active publisher only:

| Variable | Value |
|---|---|
| `BOOKCLUB_CATALOG_PUBLISH_ENABLED` | Keep `false` until ready for the first reviewed run, then `true` on the active repo only |
| `BOOKCLUB_CATALOG_PUBLISH_ROLE_ARN` | `PublisherRoleArn` output |
| `BOOKCLUB_CATALOG_BUCKET` | `CatalogBucketName` output |
| `BOOKCLUB_CATALOG_KEY` | `CatalogObjectKey` output, normally `catalog/current.json` |
| `BOOKCLUB_AWS_REGION` | `us-east-2` |

Retain the existing values for GitHub repository **secrets** `SHEETDB_URL`, `SHEETDB_API_ID`, `SHEETDB_API_KEY`. Verify the correct active SheetDB integration and the exact tabs **Book List**, **Book Stats**, **⭐️ Ratings** can be read. The independent private publisher job must finish successfully; the legacy cache script's suppressed errors are not evidence that all three private reads succeeded.

1. Dispatch **Weekly Cache Update** on verified `master` with approval inputs empty. The first private publisher run refuses to write until you approve the candidate; read the count and digest from the job. Check all three row counts against the live workbook. Copy the exact digest into `expected_candidate_digest`, and set `expected_prior_version=NONE` for first publish only. Re-run on `master`. A changed digest, malformed source or missing tab is a hard stop. Never mark first publish approved based on local synthetic counts.
2. Record repository, branch, job/run URL, fresh `generatedAt`, counts and S3 VersionId. Operator check (metadata only): `aws s3api head-object --bucket "$BUCKET" --key "$CATALOG_KEY" --region us-east-2 --query '{Version:VersionId,Updated:LastModified}'`. Validate that the schedule is enabled for Thursdays at 07:00 UTC. The publisher trusts only its exact IAM subject and has `GetObject`/`PutObject` on the one object key; it cannot enumerate or delete catalog history.
3. Subsequent runs compare nonempty source row counts against the current snapshot; more than 10% loss in any tab is blocked. For a legitimate reduction, inspect previous/new counts, then submit the freshly printed digest and exact prior S3 VersionId on a manual dispatch. A changed digest or prior version is rejected. An approval bypasses only the row-loss check for that exact candidate/version, not source validity. Failed runs don't update the current snapshot's timestamp.
4. If SheetDB cannot read the ratings tab, fix the integration scope. You can use a **private** local export as interim seed once you have verified the count and digest yourself; it is not sufficient for production sign-off. Export each tab as separate CSV or header-keyed JSON. Export to a private path, and run from repo root:

   ```bash
   SEED_DIR=$(mktemp -d)
   chmod 700 "$SEED_DIR"
   node backend/catalog/seed.mjs --list /private/BookList.csv --stats /private/BookStats.csv \
     --ratings /private/Ratings.csv --output "$SEED_DIR/catalog.json"
   # Only after count/digest review and while the publisher is paused; this cannot overwrite a current object:
   aws s3api put-object --bucket "$BUCKET" --key "$CATALOG_KEY" --body "$SEED_DIR/catalog.json" \
     --content-type application/json --if-none-match '*' --region us-east-2 --query '{Version:VersionId}'
   ```

   Never place production exports in the repo, Library, CI artifacts, app distribution or public Pages output. Securely remove operator copies when no longer needed. Do not approve production launch until the active publisher has demonstrated a successful live refresh.

## Test one member, then enable the Pages panel

1. In Cognito, invite one consenting test member with email delivery and a temporary password. Verify the required new password flow and email password recovery before inviting anyone else. Confirm the app client is secretless and use authorization code + PKCE. Keep member addresses, passwords, tokens and logs out of the PR.
2. For first-token smoke testing, run the local PKCE test client with the exact `http://localhost:8788/` callback registered on that client. It starts a temporary loopback server, prints one authorization URL, exchanges the code itself, and uses the access token in memory. It reports results without printing the token, response text, or ratings. Sign in using the test member; the request may consume one allowance. Set `BOOKCLUB_API_URL` to **the production `ApiUrl`** when testing the production API and `SITE_BASE_URL` to the approved production Pages base; optionally repeat with `DevelopmentApiUrl` when validating the dev stage.

   ```bash
   SITE_BASE_URL="$SITE_BASE_URL" BOOKCLUB_API_URL="$API_URL" \
     BOOKCLUB_COGNITO_DOMAIN="$LOGIN_DOMAIN" BOOKCLUB_COGNITO_CLIENT_ID="$CLIENT_ID" \
     BOOKCLUB_SMOKE_CALLBACK=http://localhost:8788/ node backend/config/pkce-smoke.mjs
   ```

   Expect anonymous 401/403, an allowed preflight for the exact approved origin, and authenticated 200 with a fresh catalog timestamp. Repeat the command with `BOOKCLUB_SMOKE_WITHOUT_SCOPE=true` in the environment; expect unscoped 401/403. Before member invitations also verify a token from a separate pool/client (if you have a test token issuer) is denied by the production JWT authorizer, and verify a request from an unapproved origin receives no `Access-Control-Allow-Origin`. No access tokens in terminal transcript, URLs or release evidence. The one-time authorization URL is for the person at the terminal, not a shareable link.
3. Set these **public** repository variables on the active Pages repository (both ordinary and weekly Pages workflows consume the same values). Leave `BOOKCLUB_CHAT_ENABLED=false` until AWS, the live publisher, and the direct production API check above pass.

   | Variable | Value |
   |---|---|
   | `SITE_BASE_URL` | Exact active site URL, with `/book-club/` |
   | `BOOKCLUB_CHAT_ENABLED` | `false` by default; `true` only for the approved release |
   | `BOOKCLUB_API_URL` | `ApiUrl` (including `/prod`, no `/chat` suffix) |
   | `BOOKCLUB_COGNITO_DOMAIN` | `LoginDomain` |
   | `BOOKCLUB_COGNITO_CLIENT_ID` | `ClientId` |
   | `BOOKCLUB_COGNITO_ISSUER` | `Issuer` |
   | `BOOKCLUB_AWS_REGION` | `us-east-2` |

   Changing repo variables alone does not rebuild Pages. Trigger the approved `master` publication or re-run the approved weekly release path with current vars, then verify the actual Pages deployment and served assets. Do not put a client secret, AWS key or SheetDB auth in any public variable. `PUBLIC_URL`, browser callbacks, logout and book links use the same configured site.
4. Verification from the **real Pages URL**, signed out and with the test member on desktop and phone: signed-out site history/bylaws/library/theme; direct `#/book/<known-id>` link; invite/first password and reset; open chat from history and from a book; same-tab Cognito login returns to the same route and drawer; known aggregate (zero/blank excluded) and named score; compatible book source link; no fabricated next date; default spoiler-free overview, full recap opt-in for only that request, following request spoiler-free; logout clears chat and returns to this origin; reopening after expiry requires authentication; drawer/keyboard/focus on mobile. Verify a gateway 401/403/429 has actionable UI state. Record run/version/status and desktop/mobile results without member details or raw source data. Vincent may invite remaining members only after sign-off.

## Cutover from fork to upstream using the same stack and users

1. Add `https://mknabe.github.io/book-club/` to `approvedSites` alongside the fork; keep the same stack and exact fork `publisher` subject for now. Generate a new SAM config, build, review for replacements and apply only callback/logout/CORS expansion. Keep both login addresses exact. Set the upstream Pages variables using its own base and existing AWS outputs; leave chat and private publishing disabled until ready. Provision upstream SheetDB secrets without printing them. Verify both workflows and upstream actual Pages source. Merge the upstream code via its normal review/approval process.
2. Set `BOOKCLUB_CATALOG_PUBLISH_ENABLED=false` on the fork. Wait for pending/in-progress private jobs to finish or cancel them, and verify no publisher job can still write. Do not rely on repository-local concurrency across owners. Keep the upstream publisher disabled while deploying the IAM change to `repo:mknabe/book-club:ref:refs/heads/master` (or the exact approved protected environment subject). Review the change set for no replacements. Verify the old subject is no longer accepted and old role sessions are drained/expired before enabling the new writer if session state is uncertain.
3. Enable upstream publisher only, then dispatch a manual refresh from upstream `master`; compare counts and verify a fresh S3 VersionId and timestamp. Confirm the Thursday schedule there. Do not pass `NONE` for this existing catalog. Repeat direct scoped, anonymous and CORS checks using the upstream origin. Enable the upstream frontend and verify existing-member sign-in, direct browser links, chat and sign-out on its real desktop and phone Pages URL. Members keep their accounts but must sign in on the new site (new browser origin); no new pool or invitations are required for existing accounts.
4. Retire fork chat by setting its flag false and rebuilding; verify it has no chat trigger. Only then remove the fork callback/logout/origin entries in a reviewed change set. Keep the resources, data and account IDs. For rollback during overlap, turn upstream chat off, restore fork frontend with its correct base, disable and drain the upstream publisher, restore the single fork trust subject, enable fork publisher, and do a manual verified refresh. If fork callback/origins were removed, re-register them before turning fork chat back on.

## Incident rollback and recovery

- **UI problem:** set `BOOKCLUB_CHAT_ENABLED=false`, rebuild the active Pages branch, verify trigger hidden and keep public site functional. Hiding the button does not disable API access.
- **Live chat problem:** to stop invocations promptly, use the AWS Lambda console to set reserved concurrency on the chat function to `0` under the operator’s authority; or disable the `POST /chat` route on the API if needed, recording drift and restoring it from the reviewed template. This affects this chat Lambda only, not Libby or system-wide Bedrock. Roll back frontend/backend separately and remove any emergency throttle after a successful smoke check.
- **Bad catalog:** pause the publisher and drain jobs. Use the bucket’s known-good **noncurrent** VersionId to read the prior object to a private temporary location; verify schema/counts/timestamp before writing it back as the current key with the operator role (the publisher does not have version-restore permission). Write conditionally against the current ETag or keep writes drained until the restore is confirmed. Record the *new* restored VersionId. Wait for the warm Lambda snapshot cache to expire (up to five minutes) or use a fresh instance, then check `catalogUpdatedAt` and a known count through the authenticated API. Correct the source tabs and publisher inputs before resuming. Don't delete versions, Cognito users, the quota table, or the bucket during an application rollback.
- **Evidence:** capture deployment and workflow run IDs, stack name, publisher repository/branch, private S3 version/timestamp, test status and URLs; leave tokens, member data, model prompts and secrets out. Treat any unverified AWS steps as pending, not presumed successful.
