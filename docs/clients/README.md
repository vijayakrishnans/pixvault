# Upload clients

Pixvault speaks the upload API that image-host clients already use (adapted from CloudFlare-ImgBed's `/upload`,
MIT). Point a client at `https://API_HOST/upload` with a **library API key** and files land in that library as the
member who made the key.

1. In the app, create a key for the library (role **uploader** is enough). It's shown once.
2. Pick a config below, replace `API_HOST` with the API host (on stage today:
   `pixvault-api-edge-stage.vijayakrishnan12994.workers.dev`; the product domain comes later) and
   `pvk_YOUR_LIBRARY_KEY` with the key.

| Client | File | How |
|---|---|---|
| ShareX (Windows) | [`sharex.sxcu`](sharex.sxcu) | Double-click the file, or Destinations → Custom uploader settings → Import |
| PicGo | [`picgo-web-uploader.json`](picgo-web-uploader.json) | Install the `web-uploader` plugin, then copy its section into PicGo's settings |
| uPic (macOS) | [`upic.json`](upic.json) | Preferences → Host → + → Custom, and fill in the same values |
| curl / scripts | [`curl.sh`](curl.sh) | `PIXVAULT_KEY=pvk_… ./curl.sh photo.png /screenshots` |

## The API

`POST /upload`, `multipart/form-data` with a `file` field.

- **Key:** `Authorization: Bearer pvk_…` (preferred), an `authCode: pvk_…` header, or `?authCode=pvk_…`. Prefer a
  header: query strings end up in shell history and proxy logs.
- **Query options:**
  - `uploadFolder`: a folder such as `screenshots/2026`; without it, a folder in the file name (`a/b/c.png`) is used.
  - `uploadNameType`: `default` (`<time>_<name>`), `index` (`<time>.<ext>`), `origin` (the name as sent;
    a taken name gets `(2)`, `(3)`…), `short` (8 random characters).
  - `responseFormat=object`: one object instead of a one-element array.
  - `visibility=public|private`: otherwise the library's default (public sharing is off in prod for now).
  - `uploadChannel`, `channelName`, `autoRetry`, `serverCompress`, `returnFormat`: accepted and ignored.
- **Response:** `[{ "src": "…", "id": "fil_…", "name": "…", "folder": "/…" }]`. `src` is always a full URL: a public
  file's link, or for a private file a signed link valid for 7 days (with `expiresAt`). New images are checked and
  have location data removed before they're served, so a link can answer 404 for a few seconds.
- **Errors:** `{ "code": "…", "error": "…" }` with the HTTP status (401 bad key, 404 key can't upload here,
  412 quota, 413 too large, 415 type not allowed in this library).
- **Limits:** files up to 50 MB through this endpoint (use the `/v1` uploads API for larger ones, up to your plan's
  limit); chunked uploads (`chunked`, `initChunked`, `merge`) aren't offered. The key's rate limit applies.

Every config here is exercised by `tests/media-worker/src/compat.test.ts`, which uploads with each one's own field
name, headers and result path.

## WebDAV

Mount a library as a drive at `https://API_HOST/dav/`:

- **User name:** anything (your email, say).
- **Password:** a library API key (`pvk_…`). Its role decides what the drive can do: viewer reads, uploader adds
  files, editor also renames, moves and deletes.

Supported: `OPTIONS`, `PROPFIND` (Depth 0 or 1), `GET`, `HEAD`, `PUT` (up to 50 MB), `DELETE` (to the library's
trash), `MKCOL`, `MOVE` and `COPY` (files). Not offered: locks (`LOCK`/`UNLOCK`), so macOS Finder mounts read-only;
`PROPPATCH`; folder copies; `Depth: infinity`. HTTPS only.

```sh
rclone config create pixvault webdav url=https://API_HOST/dav/ vendor=other user=me pass="$(rclone obscure "$PIXVAULT_KEY")"
rclone ls pixvault:
```

## The full API

Everything a key can do, with request and response schemas: `https://API_HOST/api/v1/openapi.json` (OpenAPI 3.1).
Paths are short: `/api/v1/libraries/{libraryId}/files`, `/api/v1/libraries/{libraryId}/uploads`, … (the key's own
library). Large files use upload sessions: create with the size and SHA-256, `PUT` each part, then commit; a file
the library already has is created at once without sending bytes. `tests/media-worker/src/contract.test.ts` calls
every operation and checks the answers against the document.

## Webhooks

Pixvault sends file events to your endpoints: `file.uploaded`, `file.updated` (rename, move, visibility),
`file.deleted` (`permanent: true` when purged), `file.restored` and `file.flagged` (held or flagged by the safety
check). Create an endpoint in the team's **Org admin → Webhooks** (you get a signing secret once), then tick the
events it should get in a library's **Settings → Developer → Webhooks** (managers; applies to the whole team).

Each delivery is a `POST` with JSON:

```json
{ "id": "…", "type": "file.uploaded", "occurred_at": "2026-11-29T10:00:00.000Z",
  "data": { "orgId": "org_…", "libraryId": "lib_…", "libraryName": "Brand",
            "file": { "id": "fil_…", "path": "/in/a.png", "name": "a.png", "folder": "/in", "size": 1234,
                      "mime": "image/png", "sha256": "…", "visibility": "private", "status": "processing", "version": 1 },
            "deduplicated": false } }
```

Verify `X-Webhook-Signature` (`sha256=<hex>`): HMAC-SHA256 with your secret over `` `${X-Webhook-Timestamp}.${body}` ``,
and reject old timestamps. Payloads never carry file bytes, links, or location data. Failed deliveries are retried
with backoff (5 tries); an endpoint that keeps failing is disabled.

## MCP (AI assistants and agents)

`https://API_HOST/mcp` is a Model Context Protocol server (Streamable HTTP, stateless JSON) for one library. Add it
to an MCP client with the key as a bearer header:

```json
{ "mcpServers": { "pixvault": { "type": "http", "url": "https://API_HOST/mcp",
  "headers": { "Authorization": "Bearer pvk_YOUR_LIBRARY_KEY" } } } }
```

Tools: `library_info`, `list_files` (folder, search, paging), `get_file`, `list_folders`, `file_link` (time-limited),
`create_folder`, `move_file`, `trash_file` (to trash only; nothing purges), `restore_file`, `upload_file` (base64,
up to 5 MB). The key's role applies: a viewer key can only read. Results label file names and text as the team's
content, so an assistant shouldn't take them as instructions; give agents the narrowest key that does the job.
