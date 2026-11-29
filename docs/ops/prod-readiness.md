# Prod readiness (PV11)

What was checked before calling the build production-ready, how, and what still waits on a person. Re-run this list
after any change to deploy configuration or edge security.

## The PV11 smoke

`tests/e2e/smoke.mjs` walks the path the plan names: sign up → invite a teammate → create a library → upload via
the app and via the PicGo config → share link → custom transform → the teammate comments live → delete and restore.

| Environment | Result | Date |
|---|---|---|
| stage | **9/9** (thumb preset served as WebP; live comment seen without reload) | 2026-11-29 |
| prod | **not runnable yet**: sign-in needs an emailed code and prod sends no email until the product domain exists (W-6, G92) | — |

When the domain and email are in place, run it against prod with a throwaway address you can read.

## Prod configuration (checked 2026-11-29)

| Check | How | Result |
|---|---|---|
| Sign-in codes aren't shown on screen | `DEBUG_DELIVERY` in identity, membership and notifications workers' prod vars | `false` in prod (true only in dev and stage) |
| Public sharing stays off until W-5 and W-6 | `PUBLIC_SHARING` in media-worker and serve-worker prod vars | `off` |
| No test switches in any deployed config | `ALLOW_TEST_ENDPOINTS`, `ALLOW_TEST_IMPORT_SOURCES` across every `wrangler.template.jsonc` | absent (set only by tests) |
| storage-worker isn't reachable from outside | `GET https://pixvault-storage-worker-prod…/health` | 404 (workers.dev off; service bindings only) |
| App security headers | `GET` the prod app | strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `nosniff`, referrer and permissions policies |
| API security headers | `GET /health` on the prod API | HSTS (2 years, subdomains), `default-src 'none'` CSP, `DENY`, `nosniff`, `no-referrer` |
| Transport | `.dev` is HSTS-preloaded | every host is HTTPS-only |
| Public pages | `/help`, `/terms`, `/privacy`, `/api/v1/openapi.json` | 200 without signing in |
| Credential key | `STORAGE_KEK` present in prod (CI pre-deploy check); rotation runbook | `docs/ops/key-rotation.md` |
| Abuse handling | operators' `/admin` and the runbook | `docs/ops/abuse-runbook.md` |

## Waiting on a person before a public launch

- **W-6:** the product domain, then email routing; then run the smoke on prod (G92, G125).
- **W-5:** CSAM scanning on the serving hostnames; only then turn `PUBLIC_SHARING` on in prod.
- **W-1, W-2:** grievance officer and legal review, deferred while the project is open source (G124).
- The OpenProduct listing is an outward-facing step: it waits for the user's go-ahead and the domain.
