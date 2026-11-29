// The public API for library API keys (PV9, PV-57): OpenAPI 3.1, served at /api/v1/openapi.json. Paths are the short
// /api/v1/libraries/{libraryId}/… forms a key uses (the key's own library only); the same operations exist under
// /v1/organizations/{orgId}/libraries/{libraryId}/… for the app. contract.test.ts calls every operation here and
// checks the answers against these schemas, so this document can't drift from the service.

type Json = Record<string, unknown>;

const id = (prefix: string) => ({ type: "string", pattern: `^${prefix}_[0-9a-f]{32}$` });
const str = { type: "string" };
const int = { type: "integer" };
const nstr = { type: ["string", "null"] };
const nint = { type: ["integer", "null"] };

const File: Json = {
  type: "object",
  required: ["id", "libraryId", "path", "name", "folder", "size", "mime", "sha256", "visibility", "status", "version", "createdAt", "updatedAt", "url", "tags"],
  properties: {
    id: id("fil"), libraryId: id("lib"), path: str, name: str, folder: str, size: int, mime: str,
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, visibility: { enum: ["public", "private"] },
    status: { enum: ["processing", "public", "private", "held", "flagged", "trashed", "removed"] }, version: int,
    uploadedBy: str, createdAt: str, updatedAt: str, trashedAt: nstr, url: nstr, width: nint, height: nint,
    tags: { type: "array", items: str }, moderation: nstr, pipelineNote: nstr,
  },
};
const Session: Json = {
  type: "object",
  required: ["id", "libraryId", "path", "size", "sha256", "mode", "partSize", "partCount", "uploadedParts", "expiresAt"],
  properties: { id: id("ups"), libraryId: id("lib"), path: str, size: int, sha256: str, mode: { enum: ["single", "multipart"] }, partSize: int, partCount: int, uploadedParts: { type: "array", items: int }, expiresAt: str },
};
const Folder: Json = { type: "object", required: ["path", "name", "files"], properties: { path: str, parent: nstr, name: str, files: int } };
const Library: Json = {
  type: "object",
  required: ["id", "orgId", "slug", "name", "visibilityDefault", "status", "createdAt"],
  properties: { id: id("lib"), orgId: id("org"), projectId: str, slug: str, name: str, visibilityDefault: { enum: ["public", "private"] }, everyoneInOrg: { type: "boolean" }, status: str, myRole: nstr, createdAt: str, updatedAt: str, publicSharing: { type: "boolean" } },
};
const ErrorBody: Json = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "object", required: ["code", "message"], properties: { code: str, message: str, details: { type: "object" }, requestId: str } } },
};

const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
/** `{ data: { …props } }` with every prop required. */
const envelope = (props: Json): Json => ({
  type: "object",
  required: ["data"],
  properties: { data: { type: "object", required: Object.keys(props), properties: props } },
});
const ok = (props: Json, status = "200", description = "OK") => ({ [status]: { description, content: { "application/json": { schema: envelope(props) } } } });
const err = (...codes: string[]) =>
  Object.fromEntries(codes.map((c) => [c, { description: ERROR_TEXT[c] ?? "Error", content: { "application/json": { schema: ref("Error") } } }]));
const ERROR_TEXT: Record<string, string> = {
  "401": "Missing, unknown, revoked or expired key",
  "404": "Not found, or not allowed for this key (never 403)",
  "409": "Conflict (e.g. a file already at that path, or storage changing)",
  "412": "Quota exceeded",
  "413": "Too large",
  "415": "Type not allowed in this library",
  "422": "Validation failed",
};

const libParam = { name: "libraryId", in: "path", required: true, schema: id("lib") };
const fileParam = { name: "fileId", in: "path", required: true, schema: id("fil") };
const sessionParam = { name: "sessionId", in: "path", required: true, schema: id("ups") };
const jsonBody = (schema: Json, required = true) => ({ required, content: { "application/json": { schema } } });

export const OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "Pixvault API",
    version: "1.0.0",
    description:
      "Files in one library, for scripts, CI and upload clients. Authenticate with a library API key (create one in the app's Developer tab): `Authorization: Bearer pvk_…`. A key acts as the member who made it, limited to its role, in its own library only; anything else is 404.",
  },
  servers: [{ url: "/api/v1" }],
  security: [{ libraryKey: [] }],
  components: {
    securitySchemes: { libraryKey: { type: "http", scheme: "bearer", description: "A library API key, pvk_…" } },
    schemas: { File, Session, Folder, Library, Error: ErrorBody },
  },
  paths: {
    "/libraries/{libraryId}": {
      parameters: [libParam],
      get: { operationId: "getLibrary", summary: "The key's library", responses: { ...ok({ library: ref("Library") }), ...err("401", "404") } },
    },
    "/libraries/{libraryId}/files": {
      parameters: [libParam],
      get: {
        operationId: "listFiles",
        summary: "Files, newest first",
        parameters: [
          { name: "folder", in: "query", schema: str, description: "Only files directly in this folder, e.g. /screens" },
          { name: "q", in: "query", schema: str, description: "Search names" },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200 } },
          { name: "cursor", in: "query", schema: str },
        ],
        responses: { ...ok({ files: { type: "array", items: ref("File") }, nextCursor: nstr }), ...err("401", "404", "422") },
      },
    },
    "/libraries/{libraryId}/files/{fileId}": {
      parameters: [libParam, fileParam],
      get: { operationId: "getFile", responses: { ...ok({ file: ref("File") }), ...err("401", "404") } },
      patch: {
        operationId: "updateFile",
        summary: "Rename, move or change visibility",
        requestBody: jsonBody({ type: "object", properties: { name: str, folder: str, visibility: { enum: ["public", "private"] } } }),
        responses: { ...ok({ file: ref("File") }), ...err("401", "404", "409", "422") },
      },
      delete: { operationId: "trashFile", summary: "Move to the library's trash", responses: { ...ok({ file: ref("File") }), ...err("401", "404") } },
    },
    "/libraries/{libraryId}/files/{fileId}/content": {
      parameters: [libParam, fileParam],
      get: { operationId: "downloadFile", responses: { "200": { description: "The file's bytes", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } }, ...err("401", "404") } },
    },
    "/libraries/{libraryId}/files/{fileId}/restore": {
      parameters: [libParam, fileParam],
      post: { operationId: "restoreFile", summary: "Bring a file back from the trash", responses: { ...ok({ file: ref("File") }), ...err("401", "404", "409") } },
    },
    "/libraries/{libraryId}/files/{fileId}/signed-url": {
      parameters: [libParam, fileParam],
      post: {
        operationId: "signFile",
        summary: "A time-limited link to a private file",
        requestBody: jsonBody({ type: "object", properties: { expiresIn: { type: "integer", minimum: 60, maximum: 604800 } } }, false),
        responses: { ...ok({ url: str, expiresAt: str }), ...err("401", "404", "422") },
      },
    },
    "/libraries/{libraryId}/files/{fileId}/versions": {
      parameters: [libParam, fileParam],
      get: { operationId: "listVersions", responses: { ...ok({ versions: { type: "array" } }), ...err("401", "404") } },
    },
    "/libraries/{libraryId}/folders": {
      parameters: [libParam],
      get: { operationId: "listFolders", responses: { ...ok({ folders: { type: "array", items: ref("Folder") } }), ...err("401", "404") } },
      post: { operationId: "createFolder", requestBody: jsonBody({ type: "object", required: ["path"], properties: { path: str } }), responses: { ...ok({ folder: ref("Folder") }, "201", "Created"), ...err("401", "404", "409", "422") } },
    },
    "/libraries/{libraryId}/folders/move": {
      parameters: [libParam],
      post: { operationId: "moveFolder", requestBody: jsonBody({ type: "object", required: ["from", "to"], properties: { from: str, to: str } }), responses: { ...ok({ folder: ref("Folder"), moved: int }), ...err("401", "404", "409", "422") } },
    },
    "/libraries/{libraryId}/folders/trash": {
      parameters: [libParam],
      post: { operationId: "trashFolder", requestBody: jsonBody({ type: "object", required: ["path"], properties: { path: str } }), responses: { ...ok({ trashed: int }), ...err("401", "404", "422") } },
    },
    "/libraries/{libraryId}/tags": {
      parameters: [libParam],
      get: { operationId: "listTags", responses: { ...ok({ tags: { type: "array", items: { type: "object", required: ["tag", "files"], properties: { tag: str, files: int } } } }), ...err("401", "404") } },
    },
    "/libraries/{libraryId}/uploads": {
      parameters: [libParam],
      post: {
        operationId: "createUpload",
        summary: "Start an upload: send the file's size and SHA-256 first",
        requestBody: jsonBody({
          type: "object",
          required: ["name", "size", "sha256"],
          properties: { name: str, folder: str, size: int, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, mime: str, visibility: { enum: ["public", "private"] }, replace: { type: "boolean" } },
        }),
        responses: {
          ...ok({ session: ref("Session") }, "201", "Send the parts, then commit"),
          ...ok({ file: ref("File"), deduplicated: { type: "boolean" } }, "200", "Already stored: the file exists now, no bytes needed"),
          ...err("401", "404", "409", "412", "413", "415", "422"),
        },
      },
    },
    "/libraries/{libraryId}/uploads/{sessionId}": {
      parameters: [libParam, sessionParam],
      get: { operationId: "getUpload", summary: "Which parts are stored (to resume)", responses: { ...ok({ session: ref("Session") }), ...err("401", "404") } },
      delete: { operationId: "abortUpload", responses: { ...ok({ aborted: { type: "boolean" } }), ...err("401", "404") } },
    },
    "/libraries/{libraryId}/uploads/{sessionId}/parts/{partNumber}": {
      parameters: [libParam, sessionParam, { name: "partNumber", in: "path", required: true, schema: { type: "integer", minimum: 1 } }],
      put: {
        operationId: "uploadPart",
        summary: "One part's raw bytes (exactly partSize, except the last)",
        requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
        responses: { ...ok({ session: ref("Session") }), ...err("401", "404", "409", "422") },
      },
    },
    "/libraries/{libraryId}/uploads/{sessionId}/commit": {
      parameters: [libParam, sessionParam],
      post: { operationId: "commitUpload", summary: "Check size and SHA-256, and make the file", responses: { ...ok({ file: ref("File"), deduplicated: { type: "boolean" } }), ...err("401", "404", "409", "422") } },
    },
    "/upload": {
      post: {
        operationId: "uploadForm",
        summary: "One-request upload in the image-host format (PicGo, ShareX, uPic); files up to 50 MB",
        security: [{ libraryKey: [] }],
        parameters: [
          { name: "uploadFolder", in: "query", schema: str },
          { name: "uploadNameType", in: "query", schema: { enum: ["default", "index", "origin", "short"] } },
          { name: "responseFormat", in: "query", schema: { enum: ["object"] } },
          { name: "visibility", in: "query", schema: { enum: ["public", "private"] } },
        ],
        requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } } } },
        responses: {
          "200": {
            description: "Where the file is",
            content: { "application/json": { schema: { type: "array", items: { type: "object", required: ["src", "id", "name", "folder"], properties: { src: nstr, id: id("fil"), name: str, folder: str, publicUrl: str, expiresAt: str } } } } },
          },
          "4XX": { description: "`{ code, error }`", content: { "application/json": { schema: { type: "object", required: ["code", "error"], properties: { code: str, error: str } } } } },
        },
      },
    },
  },
} as const;
