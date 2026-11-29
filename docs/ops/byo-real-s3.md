# Bring-your-own storage against a real S3 server

`tests/media-worker/src/byo-real-s3.test.ts` runs the whole BYO path (media-worker's router → storage-worker →
the SigV4 client → a real server): bucket check, migration into the bucket, reads and uploads from it, re-check, and
migration back. It is skipped unless these are set, so CI never runs it:

| Variable | Meaning |
|---|---|
| `PV_S3_ENDPOINT` | e.g. `http://127.0.0.1:8333` (local) or `https://<account>.r2.cloudflarestorage.com` |
| `PV_S3_REGION` | default `us-east-1`; `auto` for R2 |
| `PV_S3_BUCKET` | an existing, throwaway bucket |
| `PV_S3_KEY`, `PV_S3_SECRET` | keys scoped to that bucket only |

Each run writes under a fresh `pv-test-<time>/` prefix and leaves the objects there (the product never deletes a
team's old copies; clean the bucket by hand). Never commit real keys; pass them in the environment of one shell.

## Locally with SeaweedFS in Docker

MinIO no longer publishes public images (Docker Hub says the repository doesn't exist; quay.io answers 401), so the
local server is SeaweedFS, which speaks S3:

```sh
mkdir -p /tmp/pv-seaweed && cat > /tmp/pv-seaweed/s3.json <<'EOF'
{"identities":[{"name":"local-test","credentials":[{"accessKey":"LOCALTESTKEY","secretKey":"local-test-only-not-a-secret"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
EOF
docker run -d --name pv-seaweed -p 127.0.0.1:8333:8333 -v /tmp/pv-seaweed/s3.json:/etc/s3.json:ro \
  chrislusf/seaweedfs:3.80 server -s3 -s3.config=/etc/s3.json -dir=/data
echo "s3.bucket.create -name pv-byo-local" | docker exec -i pv-seaweed weed shell
cd tests/media-worker
PV_S3_ENDPOINT=http://127.0.0.1:8333 PV_S3_BUCKET=pv-byo-local PV_S3_KEY=LOCALTESTKEY \
  PV_S3_SECRET=local-test-only-not-a-secret pnpm test -- src/byo-real-s3.test.ts
```

The local keys above are throwaway values for a server bound to 127.0.0.1, not secrets. The test sets
`ALLOW_TEST_ENDPOINTS` on its storage-worker so a loopback endpoint is accepted; deployed storage-workers refuse it.

Last run: 2026-11-29, SeaweedFS 3.80, 2/2 passed.
