# pixvault-team-media: implementation plan

Milestones land in order. Each is one or more tasks under the same Orunbase milestone, each task is one pull
request (`orun/PV-<k>-<slug>`, an `Orun-Task` trailer, a manifest block) and lands only when every check is green.
A milestone is marked ✅ here when its **Done when** list is true, and recorded in `IMPLEMENTATION-STATUS.md` by the
PR that lands its last task. Upstream sources are cited at `CloudFlare-ImgBed@611153e` and `Sanyue-ImgHub@1621525`;
`port/README.md` lists every file.

## PV0: the spec ✅

PV-1 lands this doc set, the task contract and `tools/port-inventory` with its generated `port/*.json`. PV-2 makes
the repo public and ready to list (LICENSE MIT, THIRD_PARTY_NOTICES, SECURITY, CONTRIBUTING, ABUSE, README with the
non-affiliation line, topics, secret scanning, push protection, branch protection). PV-3 records the human items in
`WAITING.md` (grievance officer, `nexo` scopes, the Workers Paid plan, CSAM scanning, the domain).

- **Ported:** none. `tools/port-inventory/inventory.ts` reads both repos at their refs and fails on any file without a decision.
- **Cirrus touched:** none.

**Done when**
- `task_get PV-1` and `task_get PV-2` read `done`
- every ImgBed and ImgHub source has a decision in `port/*.json`
- `gh repo view --json visibility` reads `PUBLIC`

## PV1: libraries and access ✅

This milestone adds migration `200_media_control` (every D1 table in design §1.2), creates a library on a Cirrus
project, adds library roles and guests to `policy-engine`, and adds the `media-worker` skeleton with its `api-edge`
facade (libraries and members). It also adds the `apps/media-web` shell (ImgHub's layout, router and theme)
signed in through Cirrus identity, with the org and library switcher, and the rebrand with a CI brand-mark grep.

- **Ported:** `functions/api/manage/sysConfig/**` becomes library settings. **Replaced:** `functions/api/auth/**`
  and `functions/utils/auth/**` by Cirrus identity, membership and policy, and `apiTokens.js` by Cirrus API keys.
- **Cirrus touched:** `packages/db`, `packages/contracts`, `packages/policy-engine`, `apps/policy-worker`,
  `apps/projects-worker` (default library on org create), `apps/api-edge`, `intent.yaml`.

**Done when**
- the permission matrix (org role × library role × action) passes as a test table
- cross-org and cross-library isolation tests pass on every PV1 table and route (a denied read is 404)
- `pnpm test:brand` finds no ImgBed or Sanyue mark, logo or upstream link in shipped output

## PV2: library index, managed storage and uploads ✅

This milestone adds the `LibraryIndex` DO (SQLite schema from design §1.3, outbox and alarm) and `storage-worker`
(`ObjectStore` with `managed-r2`; presign, multipart, HEAD, copy, delete). It adds upload sessions with presigned
single PUT under 100 MiB and multipart above it, resume, and commit with a size and SHA-256 check. It adds dedup
with refcounts, versions, trash with restore, quota checks at session creation and counting on commit, the expiry
Cron for stale sessions, and the upload page.

- **Adapted:** `functions/upload/**` (`index.js`, `chunkUpload.js`, `chunkMerge.js`, `uploadTools.js`),
  `functions/api/fetchRes.js` (URL upload, with an SSRF guard), `functions/api/manage/{delete/**,expiry.js,dedup/**,quota.js}`, `functions/utils/indexManager.js`, `d1Database.js` and `databaseAdapter.js`
  (replaced by the DO index). `s3Client.js` becomes the BYO store in PV7; managed R2 uses the binding.
- **Cirrus touched:** `packages/contracts`, `apps/metering-worker` (meters), `apps/api-edge`, `infra/` (R2 bucket,
  DO migration).

**Done when**
- end to end on stage: uploads of 1 KB, 10 MB, 200 MB and 2 GB commit with matching hashes
- a multipart upload killed half way resumes from the last part and commits
- uploading the same bytes twice adds no bytes to the bucket (refcount 2)
- delete goes to trash, restore brings back the same file, and purge removes the blob only at refcount 0
- a session over the org's storage or monthly upload quota is refused with `quota_exceeded`
- DO commit throughput is measured and recorded (PV-C)

## PV3: serving ✅

This milestone adds `serve-worker` at `i.<domain>`, the KV route cache filled from the DO outbox (with
`serve_routes` as the rebuild mirror), public serving with immutable caching and ETag, and private files by HMAC
signed URL with per-library rotatable keys. It adds transforms through Image Transformations restricted to
presets, access rules (allowed referrers, IP block and allow lists, per-IP rate limit, blocked list returning 451),
the random-image API and Analytics Engine data points.

- **Adapted:** `functions/file/[[path]].js`, `fileTools.js`, `functions/file/imageTransform.js` (fallback),
  `functions/random/**`, `functions/api/manage/cusConfig/**` (IP lists), `functions/utils/purgeCache.js`,
  `functions/utils/metadata/metadata{Security,View}.js`.
- **Cirrus touched:** `intent.yaml` (new Worker, KV, AE dataset), `packages/contracts`.

**Done when**
- a load test on stage shows p95 TTFB < 100 ms for cached public files (recorded in the ledger)
- an expired, altered or other-library signature returns 404; a valid one returns 200
- a file in library A can't be served through library B's path, slug or domain (test)
- a preset not on the library's list returns 400 and isn't counted

**As built (2026-11-27):** serve-worker on workers.dev rather than `i.<domain>` (GAPS G48), at
`/<orgSlug>/<libSlug>/<path>` (G13). The worker's own time for a cached public file is p95 9 ms over 150 requests
(Server-Timing; client TTFB from the build box is dominated by its network, G53). KV is rebuilt from each library's
index (`requeueAllRoutes`) instead of a `serve_routes` mirror (G54). The 451 blocked list waits for moderation
(G55), key rotation for sharing (G47). Ledger: *Measured*.

## PV4: pipeline and safety ✅

This milestone adds `ProcessFileWorkflow` (metadata, EXIF GPS strip, thumbnail, blurhash, moderation,
held-until-safe for free public uploads, AI tags, index and FTS update, events), Queues with a DLQ and a replay
tool in platform admin, and the review queue. It adds abuse reports (link plus header), `abuse_cases`, takedown
returning 451 with a notice page, org suspension, and CSAM scanning on serving hostnames.

- **Adapted:** `functions/utils/ai/**`, `functions/api/manage/ai/**`, `functions/api/manage/sysConfig/ai.js`,
  `functions/api/manage/{block,white}/**` (moderation actions), `functions/utils/fileExpiry{Service,Helpers}.js`.
- **Cirrus touched:** `apps/admin-worker` (abuse and DLQ views), `apps/notifications-worker`,
  `apps/webhooks-worker` (`file.flagged`).

**Done when**
- a free-plan public upload returns 404 on its public URL until the safety step passes (test)
- a takedown blocks serving within 1 minute, measured on stage
- `docs/ops/abuse-runbook.md` is on `main`
- GPS EXIF is absent from a stored fixture JPEG by default

**As built (2026-11-28):** **Workflows instead of Queues** (the user's decision; GAPS G56): a failed run holds the
file and writes `media_pipeline_failures`, replayed per file or listed for operators. Location removal covers JPEG,
PNG and WebP (G57). Moderation by a Workers AI vision model for free-plan public images; unclear answers hold the
file (G61, G62). Abuse cases, takedown (451) and suspension through operator APIs (G65, G68). CSAM scanning waits for
a serving zone (W-5, G69). Stage: GPS removed and served clean in 14 s; the real model passed a safe synthetic image;
a takedown answered 451 after 3.3 s. Ledger: *Measured*.

## PV5: library browser and live collaboration ✅

This milestone adds folders, grid and list, FTS5 search, filters (type, tag, uploader, date, visibility,
status), bulk actions, the file drawer, and WebSocket live updates and presence through the DO hibernation API.

- **Adapted:** `functions/api/manage/{list.js,move/**,rename/**,metadata/**,tags/**}`,
  `functions/utils/{deleteBatch,tagHelpers,tagService}.js`, `functions/api/directoryTree.js`; ImgHub's
  `AdminDashBoard.vue` and `components/dashboard/**`.

**Done when**
- a two-browser Playwright test shows an upload in one browser appearing in the other within 2 s
- two concurrent moves of the same folder end in one consistent tree
- a bulk move of 1,000 files completes and the index stays consistent

**As built (2026-11-28):** folders keyed by path, FTS5 over names, folders and tags kept current by triggers, and
filters, moves, folder moves and 1,000-file batches in one index transaction (PV-27; GAPS G70–G74). Live updates and
presence on the index's hibernating WebSockets, opened with a one-use ticket instead of a cookie; events carry ids,
folders and states only (PV-28; G75, G76). The app's browser: tree, search, filters, grid and list, bulk bar, file
drawer with versions, folder uploads (PV-29, PV-30; G21 and G25 closed, G77, G78). Stage: two browsers, an upload in
one shown in the other before the uploader's own queue reported it done; a socket hears a commit 0.9–1.3 s after the
request. The concurrency and 1,000-file properties are tested in the index. Ledger: *Measured*.

## PV6: sharing ✅

This milestone adds share links (view or download, expiry, password, download limit, open trail), upload links
with review, collections and public gallery pages, comments with mentions and email, and activity per file and
per library.

- **Adapted:** ImgBed's guest-upload idea, `functions/api/public/list.js`; ImgHub's `PublicBrowse.vue`.

**Done when**
- revoking a link makes the next request 404 (no caching of the grant)
- upload-link size, type, count and expiry limits are enforced (tests)
- a guest holding a link sees only the shared target on every route (test)

**As built (2026-11-28):** first an OWASP review of PV0–PV5 with fixes (PV-31 to PV-33, `docs/security/owasp-review.md`),
patched console dependencies and a CI dependency gate (PV-32), and public sharing enforced off in prod until CSAM
scanning and the domain exist (PV-34, GAPS G2). Then share links for a file, folder or collection, with view or
download, expiry, PBKDF2 password and download limit, on serve-worker's `/_s/` pages (PV-35, G83–G85); upload links
with limits and review, through a script-free form on `/_u/` (PV-36, G86–G88); collections and server-rendered public
galleries (PV-37, G89, G90); comments with mentions emailed through notifications-worker (PV-38, PV-39; delivery waits
for the domain, G91, G92); the app's screens (PV-40) and activity per file and library (PV-41, G93). Stage: share links
13/13, upload link 7/7, gallery 6/6, mention queued, and the deployed app 11/11 (comment, share and open, upload link,
collection, gallery, activity). Each Done-when item is tested in `shares.test.ts`, `uploadlinks.test.ts` and
`collections.test.ts`. Ledger: *Measured*.

## PV7: BYO storage ✅

This milestone adds the `s3-compatible` `ObjectStore` (SigV4, any S3 endpoint) and the setup wizard (put, get,
delete and list test, plus the CORS rule). It adds envelope-encrypted credentials, a per-library backend,
managed ↔ BYO migration by Workflow, and health checks.

- **Adapted:** `functions/utils/storage/s3Client.js`.

**Done when**
- end to end against `BYO_TEST_BUCKET_*` (or MinIO locally until the secret exists)
- migration moves every blob, verifies hashes and leaves the index consistent, in both directions
- a broken BYO bucket shows `error` status and other libraries keep serving

**As built (2026-11-28):** a WebCrypto SigV4 client adapted from `s3Client.js` (PV-42, pinned by AWS's published
signatures); storage-worker, the only place bucket keys are opened, with envelope encryption under a key CI generates,
SSRF refusals and request deadlines (PV-44, G94, G96); each library reads and writes its own store, and serving follows
the library map (PV-45, G97); the storage API with a switch lock in the library's index (PV-46, G98); migration by
MigrateStorageWorkflow with SHA-256 checks, both directions (PV-47, G100, G101); and the app's Storage tab (PV-48).
No CORS rule was needed: uploads stream through the Worker (G7). The end-to-end tests run against s3rver, an
S3-compatible server in the test process, in place of MinIO (Docker couldn't pull images here, W-9): uploads, downloads,
purges and migration both ways, and a broken bucket showing `error` while other libraries serve (`byo.test.ts`,
`storage-api.test.ts`, `migration.test.ts`). Stage: the deployed path reaches a real S3 endpoint (7/7 API checks, 9/9
in the app). **Still open:** a run against a real bucket, which waits for W-7 (G5). Ledger: *Measured*.

## PV8: custom domains

This milestone adds custom hostnames per library through SSL for SaaS: DNS instructions, verification,
certificate status, serving and CSAM scanning on the custom host.

**Done when**
- a test hostname on a zone in the Cloudflare account serves a library's files end to end
- removing the domain stops serving on it

## PV9: developer surface ✅

This milestone adds `/api/v1` with generated OpenAPI, scoped API keys, the ImgBed-compatible `/upload` (and
chunked), WebDAV with per-user app passwords, webhooks, the MCP server, and docs with PicGo, ShareX, uPic and
satellite configs.

- **Adapted:** `functions/upload/index.js` (contract), `functions/dav/**`, `functions/api/manage/apiTokens.js`
  (as key UI).

**Done when**
- contract tests pass for every `/api/v1` endpoint
- each documented client config uploads successfully in an automated test
- WebDAV passes a litmus-style suite for the supported subset

**As built (2026-11-29):** library API keys, capped at a role and acting as their maker (PV-49); the image-host
`/upload` with ShareX, PicGo, uPic and curl configs, each replayed by a test (PV-52); the Developer tab (PV-53);
WebDAV at `/dav/` with a key as the Basic password, class 1 subset, litmus-style suite (PV-54, PV-55; G113 records
the move from a dav-worker with app passwords); idempotency replays scoped to the caller (PV-56); the OpenAPI 3.1
document at `/api/v1/openapi.json` with short `/api/v1/libraries/{lib}` paths and contract tests over every operation
(PV-57); file events for webhooks with subscriptions in the Developer tab (PV-58); and an MCP server at `/mcp`
(PV-59). Alongside: in-app notifications so nothing depends on email (PV-51) and BYO storage against a real S3 server
(PV-50). Stage checks: `browser/pv49-api`, `pv51-ui`, `pv52-api`, `pv53-ui`, `pv54-dav`, `pv57-api`, `pv58-ui`,
`pv59-mcp`, all passing. Open: G106–G117. Ledger: *Measured*.

## PV10: import ✅

This milestone adds one-way import from an ImgBed instance (export file or API), Telegram, Discord and Hugging
Face channels via their APIs, and WebDAV and S3 sources, with progress, dedup and a report.

- **Import-only:** `functions/utils/storage/telegramAPI.js`, `discordAPI.js`, `huggingfaceAPI.js`,
  `webdavAPI.js`, `functions/upload/huggingface/**`, `functions/api/channels.js`. **Adapted:** ImgBed's backup
  format (`functions/api/manage/batch/{list,settings}.js`, `batch/restore/**`) as the importer's input.

**Done when**
- importing a generated ImgBed fixture instance reproduces its folders, tags and files
- the import never writes to the source (asserted against a recording fake)

**As built (2026-11-29):** ImportFilesWorkflow brings files in through the app's own upload path as the manager who
started the import (PV-61): from an ImgBed backup and its site, reproducing folders, names and tags; from an
S3-compatible bucket or a WebDAV folder (PV-63); and, for files the old site no longer serves, from Telegram, Discord
and Hugging Face with the team's tokens (PV-64). Credentials go only to storage-worker, which checks them read-only,
seals them and wipes them when the import ends. Every source is read-only (recorded in tests), re-runs don't
duplicate, and the Import tab starts and follows imports (PV-62). Stage: `browser/pv62-ui` 4/4 (a live import from a
public https site). Not on stage: a WebDAV or S3 import from Pixvault itself, since Workers can't fetch another Worker
of the same account on workers.dev (G121). Open: G118–G122. Ledger: *Measured*.

## PV11: prod and launch (built; prod smoke waits for W-6)

This milestone adds prod hardening, the usage page, plans and quotas through Cirrus billing, help docs, the
abuse, terms and privacy pages, and the OpenProduct listing. Public sharing turns on in prod only now, after PV4.

**Done when**
- the prod smoke passes: sign up → invite a teammate → create a library → upload via the app and via the PicGo
  config → share link → custom transform → the teammate comments live → delete and restore

**As built (2026-11-29):** plans and quotas from Cirrus billing, with bring-your-own storage as a plan feature, and the
Usage page (PV-65); Help, Terms and Privacy as public pages (PV-66; terms and privacy are open-source notices, G124);
the platform admin screen for operators (PV-67); credential key rotation (PV-68); and prod readiness (PV-69). The smoke
above is `tests/e2e/smoke.mjs`: **9/9 on stage**. On prod it can't run yet, because sign-in needs an emailed code and
prod sends no email until the domain exists (W-6, G125); prod configuration and headers were checked instead
(`docs/ops/prod-readiness.md`). Public sharing stays off in prod until W-5 and W-6. Ledger: *Measured* (stage).

## Sequencing note

PV1 (access) and PV2 (index and storage) come first because every later surface is a reader of the library index
and a client of policy. PV3 (serving) needs the outbox routes from PV2. PV4 (safety) lands before PV6 (sharing) is
turned on in prod (PV-A). PV7 and PV8 extend storage and serving and can follow in either order, but PV7 is first
because migration exercises the `ObjectStore` seam. PV9 wraps the stable resources in public contracts. PV10 needs
PV7's S3 adapter and the batch writes measured in PV2. Each milestone checks its Cloudflare scope (R2, Queues,
DO, Workflows, AI, Images, AE, SSL for SaaS) at its start, and a missing scope goes to `WAITING.md`.
