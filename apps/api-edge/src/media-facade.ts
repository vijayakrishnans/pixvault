// Pixvault media facade: libraries, library members and guest invitations (PV1), forwarded to media-worker as
// the resolved actor. The same shape as project-facade: resolve the bearer, rate-limit and replay by
// Idempotency-Key, forward x-actor-* headers, stream the response back.

import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import { bearerToken } from "./actor-cache.js";
import { LIBRARY_KEY_RE, LIBRARY_KEY_SUBJECT, libraryKeyHash } from "@saas/contracts/library-keys";
import { OPENAPI } from "@saas/contracts/openapi";

const OPENAPI_JSON = JSON.stringify(OPENAPI);
import { createTimings } from "@saas/contracts/timing";

const ORG_LIBRARIES_RE = /^\/v1\/organizations\/[^/]+\/libraries$/;
const ORG_LIBRARY_RE = /^\/v1\/organizations\/[^/]+\/libraries\/[^/]+$/;
const ORG_LIBRARY_MEMBERS_RE = /^\/v1\/organizations\/[^/]+\/libraries\/[^/]+\/members$/;
const ORG_LIBRARY_MEMBER_RE = /^\/v1\/organizations\/[^/]+\/libraries\/[^/]+\/members\/[^/]+$/;
const ORG_LIBRARY_INVITATIONS_RE = /^\/v1\/organizations\/[^/]+\/libraries\/[^/]+\/invitations$/;
const ORG_LIBRARY_INVITATION_RE = /^\/v1\/organizations\/[^/]+\/libraries\/[^/]+\/invitations\/[^/]+$/;
const L = "^\\/v1\\/organizations\\/[^/]+\\/libraries\\/[^/]+";
const ORG_LIBRARY_UPLOADS_RE = new RegExp(`${L}\\/uploads$`);
const ORG_LIBRARY_UPLOAD_RE = new RegExp(`${L}\\/uploads\\/[^/]+$`);
const ORG_LIBRARY_UPLOAD_PART_RE = new RegExp(`${L}\\/uploads\\/[^/]+\\/parts\\/\\d{1,5}$`);
const ORG_LIBRARY_UPLOAD_COMMIT_RE = new RegExp(`${L}\\/uploads\\/[^/]+\\/commit$`);
const ORG_LIBRARY_FILES_RE = new RegExp(`${L}\\/files$`);
const ORG_LIBRARY_FILES_BATCH_RE = new RegExp(`${L}\\/files:batch$`);
const ORG_LIBRARY_FOLDERS_RE = new RegExp(`${L}\\/folders$`);
const ORG_LIBRARY_FOLDERS_ACTION_RE = new RegExp(`${L}\\/folders\\/(move|trash)$`);
const ORG_LIBRARY_TAGS_RE = new RegExp(`${L}\\/tags$`);
const ORG_LIBRARY_LIVE_TICKETS_RE = new RegExp(`${L}\\/live-tickets$`);
const ORG_LIBRARY_SHARE_LINKS_RE = new RegExp(`${L}\\/share-links$`);
const ORG_LIBRARY_UPLOAD_LINKS_RE = new RegExp(`${L}\\/upload-links$`);
const ORG_LIBRARY_ACTIVITY_RE = new RegExp(`${L}\\/activity$`);
const ORG_LIBRARY_STORAGE_RE = new RegExp(`${L}\\/storage$`);
const ORG_LIBRARY_STORAGE_CHECK_RE = new RegExp(`${L}\\/storage\\/check$`);
const ORG_LIBRARY_STORAGE_MIGRATIONS_RE = new RegExp(`${L}\\/storage\\/migrations$`);
const ORG_LIBRARY_STORAGE_BACKEND_RE = new RegExp(`${L}\\/storage\\/stb_[0-9a-f]{32}$`);
const ORG_LIBRARY_STORAGE_BACKEND_CHECK_RE = new RegExp(`${L}\\/storage\\/stb_[0-9a-f]{32}\\/check$`);
const ORG_LIBRARY_IMPORTS_RE = new RegExp(`${L}\\/imports$`);
const ORG_LIBRARY_IMPORT_RE = new RegExp(`${L}\\/imports\\/imp_[0-9a-f]{32}$`);
const ORG_LIBRARY_IMPORT_CANCEL_RE = new RegExp(`${L}\\/imports\\/imp_[0-9a-f]{32}\\/cancel$`);
const ORG_LIBRARY_API_KEYS_RE = new RegExp(`${L}\\/api-keys$`);
const ORG_LIBRARY_API_KEY_RE = new RegExp(`${L}\\/api-keys\\/key_[0-9a-f]{32}$`);
const ORG_LIBRARY_FILE_COMMENTS_RE = new RegExp(`${L}\\/files\\/[^/]+\\/comments$`);
const ORG_LIBRARY_FILE_COMMENT_RE = new RegExp(`${L}\\/files\\/[^/]+\\/comments\\/[^/]+$`);
const ORG_LIBRARY_COLLECTIONS_RE = new RegExp(`${L}\\/collections$`);
const ORG_LIBRARY_COLLECTION_RE = new RegExp(`${L}\\/collections\\/[^/]+$`);
const ORG_LIBRARY_COLLECTION_ITEMS_RE = new RegExp(`${L}\\/collections\\/[^/]+\\/items$`);
const ORG_LIBRARY_UPLOAD_LINK_RE = new RegExp(`${L}\\/upload-links\\/[^/]+$`);
const ORG_LIBRARY_SHARE_LINK_RE = new RegExp(`${L}\\/share-links\\/[^/]+$`);
// The live socket: authenticated by a one-use ticket that media-worker's index checks, not by the bearer, and
// forwarded as is (an upgrade can't be replayed, rate-limited per key or re-wrapped).
const ORG_LIBRARY_LIVE_RE = new RegExp(`${L}\\/live$`);
const ORG_LIBRARY_FILE_RE = new RegExp(`${L}\\/files\\/[^/]+$`);
const ORG_LIBRARY_FILE_CONTENT_RE = new RegExp(`${L}\\/files\\/[^/]+\\/content$`);
const ORG_LIBRARY_FILE_RESTORE_RE = new RegExp(`${L}\\/files\\/[^/]+\\/restore$`);
const ORG_LIBRARY_FILE_SIGNED_URL_RE = new RegExp(`${L}\\/files\\/[^/]+\\/signed-url$`);
const ORG_LIBRARY_FILE_REPROCESS_RE = new RegExp(`${L}\\/files\\/[^/]+\\/reprocess$`);
const ORG_LIBRARY_FILE_REVIEW_RE = new RegExp(`${L}\\/files\\/[^/]+\\/review$`);
const ORG_LIBRARY_PIPELINE_FAILURES_RE = new RegExp(`${L}\\/pipeline-failures$`);
const ORG_LIBRARY_FILE_VERSIONS_RE = new RegExp(`${L}\\/files\\/[^/]+\\/versions$`);
const ORG_LIBRARY_FILE_VERSION_RESTORE_RE = new RegExp(`${L}\\/files\\/[^/]+\\/versions\\/\\d{1,6}\\/restore$`);
const ORG_MEDIA_USAGE_RE = /^\/v1\/organizations\/[^/]+\/media-usage$/;
const MEDIA_LIBRARIES = "/v1/media/libraries";
const MEDIA_ACCEPT = "/v1/media/invitations/accept";
const MEDIA_NOTIFICATIONS = "/v1/media/notifications";
// The upload API existing image-host clients speak (PV-52): a library API key only, from the Authorization header,
// an `authCode` header, or the `authCode` query parameter (ImgBed's clients send it there).
const COMPAT_UPLOAD = "/upload";
// The public API (PV-57): the OpenAPI document, the upload alias, and short paths for a library key's own library.
const API_OPENAPI = "/api/v1/openapi.json";
const API_UPLOAD = "/api/v1/upload";
// The MCP server (PV-59): one library, a library key, JSON-RPC over POST.
const MCP_PATH = "/mcp";
const API_LIBRARY_RE = /^\/api\/v1\/libraries\/lib_[0-9a-f]{32}(\/[^?#]*)?$/;
const MEDIA_NOTIFICATIONS_READ = "/v1/media/notifications/read";
// Platform operators (media-worker checks media_platform_operators; anyone else gets 404). The abuse intake
// (/v1/media/abuse-reports) is deliberately absent: only serve-worker reaches it.
const MEDIA_ADMIN_CASES = "/v1/media/admin/abuse-cases";
const MEDIA_ADMIN_CASE_RE = /^\/v1\/media\/admin\/abuse-cases\/[^/]+\/(takedown|dismiss)$/;
const MEDIA_ADMIN_FILE_RE = /^\/v1\/media\/admin\/organizations\/[^/]+\/libraries\/[^/]+\/files\/[^/]+\/(takedown|reinstate|reprocess)$/;
const MEDIA_ADMIN_ORG_RE = /^\/v1\/media\/admin\/organizations\/[^/]+\/(suspend|unsuspend)$/;
const MEDIA_ADMIN_FAILURES = "/v1/media/admin/pipeline-failures";
const MEDIA_ADMIN_RESEAL = "/v1/media/admin/storage/reseal";

const ALLOWED: ReadonlyArray<[RegExp | string, ReadonlySet<string>]> = [
  [ORG_LIBRARIES_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_RE, new Set(["GET", "PATCH", "DELETE"])],
  [ORG_LIBRARY_MEMBERS_RE, new Set(["GET"])],
  [ORG_LIBRARY_MEMBER_RE, new Set(["PUT", "DELETE"])],
  [ORG_LIBRARY_INVITATIONS_RE, new Set(["POST"])],
  [ORG_LIBRARY_INVITATION_RE, new Set(["DELETE"])],
  [ORG_LIBRARY_UPLOADS_RE, new Set(["POST"])],
  [ORG_LIBRARY_UPLOAD_RE, new Set(["GET", "DELETE"])],
  [ORG_LIBRARY_UPLOAD_PART_RE, new Set(["PUT"])],
  [ORG_LIBRARY_UPLOAD_COMMIT_RE, new Set(["POST"])],
  [ORG_LIBRARY_FILES_RE, new Set(["GET"])],
  [ORG_LIBRARY_FILES_BATCH_RE, new Set(["POST"])],
  [ORG_LIBRARY_FOLDERS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_FOLDERS_ACTION_RE, new Set(["POST"])],
  [ORG_LIBRARY_TAGS_RE, new Set(["GET"])],
  [ORG_LIBRARY_LIVE_TICKETS_RE, new Set(["POST"])],
  [ORG_LIBRARY_SHARE_LINKS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_UPLOAD_LINKS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_ACTIVITY_RE, new Set(["GET"])],
  [ORG_LIBRARY_STORAGE_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_STORAGE_CHECK_RE, new Set(["POST"])],
  [ORG_LIBRARY_STORAGE_MIGRATIONS_RE, new Set(["POST"])],
  [ORG_LIBRARY_STORAGE_BACKEND_RE, new Set(["DELETE"])],
  [ORG_LIBRARY_STORAGE_BACKEND_CHECK_RE, new Set(["POST"])],
  [ORG_LIBRARY_IMPORTS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_IMPORT_RE, new Set(["GET"])],
  [ORG_LIBRARY_IMPORT_CANCEL_RE, new Set(["POST"])],
  [ORG_LIBRARY_API_KEYS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_API_KEY_RE, new Set(["DELETE"])],
  [ORG_LIBRARY_FILE_COMMENTS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_FILE_COMMENT_RE, new Set(["PATCH", "DELETE"])],
  [ORG_LIBRARY_COLLECTIONS_RE, new Set(["GET", "POST"])],
  [ORG_LIBRARY_COLLECTION_RE, new Set(["GET", "PATCH", "DELETE"])],
  [ORG_LIBRARY_COLLECTION_ITEMS_RE, new Set(["POST"])],
  [ORG_LIBRARY_UPLOAD_LINK_RE, new Set(["DELETE"])],
  [ORG_LIBRARY_SHARE_LINK_RE, new Set(["DELETE"])],
  [ORG_LIBRARY_LIVE_RE, new Set(["GET"])],
  [ORG_LIBRARY_FILE_RE, new Set(["GET", "DELETE", "PATCH"])],
  [ORG_LIBRARY_FILE_SIGNED_URL_RE, new Set(["POST"])],
  [ORG_LIBRARY_FILE_REPROCESS_RE, new Set(["POST"])],
  [ORG_LIBRARY_FILE_REVIEW_RE, new Set(["POST"])],
  [ORG_LIBRARY_PIPELINE_FAILURES_RE, new Set(["GET"])],
  [ORG_LIBRARY_FILE_CONTENT_RE, new Set(["GET"])],
  [ORG_LIBRARY_FILE_RESTORE_RE, new Set(["POST"])],
  [ORG_LIBRARY_FILE_VERSIONS_RE, new Set(["GET"])],
  [ORG_LIBRARY_FILE_VERSION_RESTORE_RE, new Set(["POST"])],
  [ORG_MEDIA_USAGE_RE, new Set(["GET"])],
  [MEDIA_LIBRARIES, new Set(["GET"])],
  [MEDIA_ACCEPT, new Set(["POST"])],
  [MEDIA_NOTIFICATIONS, new Set(["GET"])],
  [COMPAT_UPLOAD, new Set(["POST"])],
  [API_UPLOAD, new Set(["POST"])],
  [MCP_PATH, new Set(["POST"])],
  [API_OPENAPI, new Set(["GET"])],
  [API_LIBRARY_RE, new Set(["GET", "POST", "PUT", "PATCH", "DELETE"])],
  [MEDIA_NOTIFICATIONS_READ, new Set(["POST"])],
  [MEDIA_ADMIN_CASES, new Set(["GET"])],
  [MEDIA_ADMIN_CASE_RE, new Set(["POST"])],
  [MEDIA_ADMIN_FILE_RE, new Set(["POST"])],
  [MEDIA_ADMIN_ORG_RE, new Set(["POST"])],
  [MEDIA_ADMIN_FAILURES, new Set(["GET"])],
  [MEDIA_ADMIN_RESEAL, new Set(["POST"])],
];

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key"];
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);

function allowedMethods(pathname: string): ReadonlySet<string> | null {
  for (const [pattern, methods] of ALLOWED) {
    if (typeof pattern === "string" ? pattern === pathname : pattern.test(pathname)) return methods;
  }
  return null;
}

export function isMediaRoute(pathname: string): boolean {
  return allowedMethods(pathname) !== null;
}

export async function handleMediaRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const methods = allowedMethods(pathname);
  if (!methods || !methods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_LIBRARY_LIVE_RE.test(pathname)) {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return errorResponse("unsupported", "Expected a WebSocket upgrade", 426, requestId);
    }
    if (!env.MEDIA_WORKER) return errorResponse("internal_error", "Media service unavailable", 503, requestId);
    const url = new URL(request.url);
    const headers = new Headers();
    for (const name of ["upgrade", "connection", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions"]) {
      const v = request.headers.get(name);
      if (v) headers.set(name, v);
    }
    headers.set("x-request-id", requestId);
    return env.MEDIA_WORKER.fetch(new URL(pathname + url.search, "https://media.internal").toString(), { method: "GET", headers });
  }

  if (pathname === COMPAT_UPLOAD || pathname === API_UPLOAD) return handleCompatUpload(request, env, requestId);
  if (pathname === API_OPENAPI) {
    return new Response(OPENAPI_JSON, { headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
  }
  if (API_LIBRARY_RE.test(pathname) || pathname === MCP_PATH) return handleKeyApi(request, env, requestId, pathname);

  // Upload traffic (sessions, parts, commits) has its own budget: a 2 GB file is 60 part requests.
  const family = /\/uploads(\/|$)/.test(pathname) ? "media_upload" : "media";
  return replayOrExecute(request, requestId, env, family, async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
    }
    if (!env.MEDIA_WORKER) {
      return errorResponse("internal_error", "Media service unavailable", 503, requestId);
    }

    const timings = createTimings();
    const endTotal = timings.start("edge_total");
    // A library API key (PV9) is media-worker's to check: forward only its hash, never the key. Anything else that
    // looks like a key but isn't well formed is refused here.
    const bearer = bearerToken(request.headers.get("authorization"));
    const sessionResult = bearer?.startsWith("pvk_")
      ? LIBRARY_KEY_RE.test(bearer)
        ? { subjectId: await libraryKeyHash(bearer), subjectType: LIBRARY_KEY_SUBJECT, email: "" }
        : { error: errorResponse("unauthenticated", "Authentication failed", 401, requestId) }
      : await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
    if ("error" in sessionResult) return sessionResult.error;

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://media.internal");
    const init: RequestInit = { method: request.method, headers };
    if (BODY_METHODS.has(request.method)) init.body = request.body;

    try {
      const downstream = await timings.measure("edge_downstream", () => env.MEDIA_WORKER!.fetch(target.toString(), init));
      const res = new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
      endTotal();
      return withEdgeTimings(res, requestId, "edge.media", timings);
    } catch {
      return errorResponse("internal_error", "Media service unavailable", 503, requestId);
    }
  });
}

/** ImgBed's error shape, which its clients show: `{ code, error }`. */
function compatError(status: number, code: string, error: string): Response {
  return Response.json({ code, error }, { status, headers: { "cache-control": "no-store" } });
}

async function handleCompatUpload(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const key = bearerToken(request.headers.get("authorization")) ?? request.headers.get("authcode") ?? url.searchParams.get("authCode") ?? "";
  if (!LIBRARY_KEY_RE.test(key)) return compatError(401, "unauthenticated", "A library API key (pvk_…) is required");
  if (!env.MEDIA_WORKER) return compatError(503, "unavailable", "Media service unavailable");
  // The key never travels further in the URL; the rate limit keys on it like any bearer.
  url.searchParams.delete("authCode");
  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${key}`);
  headers.delete("authcode");
  // duplex: Node needs it for a streamed body (Workers ignore it).
  const keyed = new Request(url.toString(), { method: request.method, headers, body: request.body, duplex: "half" } as RequestInit);
  return replayOrExecute(keyed, requestId, env, "media_upload", async () => {
    const h = new Headers();
    h.set("x-request-id", requestId);
    h.set("x-actor-subject-id", await libraryKeyHash(key));
    h.set("x-actor-subject-type", LIBRARY_KEY_SUBJECT);
    h.set("x-actor-email", "");
    const ct = request.headers.get("content-type");
    if (ct) h.set("content-type", ct);
    const cl = request.headers.get("content-length");
    if (cl) h.set("content-length", cl);
    const target = new URL(`/v1/media/compat/upload${url.search}`, "https://media.internal");
    try {
      const res = await env.MEDIA_WORKER!.fetch(target.toString(), { method: "POST", headers: h, body: keyed.body });
      return new Response(res.body, { status: res.status, headers: res.headers });
    } catch {
      return compatError(503, "unavailable", "Media service unavailable");
    }
  });
}

/** /api/v1/libraries/{lib}/… (PV-57): library keys only; media-worker maps it onto the key's org. */
async function handleKeyApi(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  const key = bearerToken(request.headers.get("authorization")) ?? "";
  if (!LIBRARY_KEY_RE.test(key)) return errorResponse("unauthenticated", "A library API key (pvk_…) is required", 401, requestId);
  if (!env.MEDIA_WORKER) return errorResponse("internal_error", "Media service unavailable", 503, requestId);
  const family = /\/uploads(\/|$)/.test(pathname) ? "media_upload" : "media";
  return replayOrExecute(request, requestId, env, family, async () => {
    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", await libraryKeyHash(key));
    headers.set("x-actor-subject-type", LIBRARY_KEY_SUBJECT);
    headers.set("x-actor-email", "");
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const url = new URL(request.url);
    const target = new URL(pathname === MCP_PATH ? "/v1/media/mcp" : `/v1/media/api${pathname.slice("/api/v1".length)}${url.search}`, "https://media.internal");
    const init: RequestInit = { method: request.method, headers };
    if (BODY_METHODS.has(request.method)) init.body = request.body;
    try {
      const res = await env.MEDIA_WORKER!.fetch(target.toString(), init);
      return new Response(res.body, { status: res.status, headers: res.headers });
    } catch {
      return errorResponse("internal_error", "Media service unavailable", 503, requestId);
    }
  });
}
