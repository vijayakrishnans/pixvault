// WebDAV for one library (PV9, PV-54), ported from CloudFlare-ImgBed's functions/dav/[[path]].js at 611153e (MIT)
// and extended. Clients mount `https://<api>/dav/` with Basic auth whose password is a library API key (`pvk_…`);
// the key picks the library and acts as its maker within its cap, so WebDAV can never do more than the app.
//
// Class 1 only: OPTIONS, PROPFIND (Depth 0 or 1), GET, HEAD, PUT, DELETE, MKCOL, MOVE and COPY (files). No LOCK, so
// clients that insist on locking (macOS Finder) mount read-only. Every operation goes through the same handlers as
// the app: quotas, type and size rules, trash (DELETE moves to trash, never purges), the pipeline and the audit.
// XML is escaped (ImgBed's wasn't). Errors carry no detail beyond the status.

import { normalizeFolder } from "./uploads.js";
import type { Ctx } from "../ctx.js";
import type { FileRow, FolderRow } from "../index-do/core.js";

import { indexFor } from "../index-do/client.js";
import { canRead, handleDeleteFile, handleFileContent, handleListFiles, handleUpdateFile, toPublicFile } from "./files.js";
import { handleCreateFolder, handleListFolders, handleMoveFolder, handleTrashFolder } from "./browse.js";
import { handleCommitUpload, handleCreateUpload, handlePutPart } from "./uploads.js";
import { loadAuthorized } from "./libraries.js";
import { parseSessionPublicId } from "../ids.js";

export const DAV_MAX_PUT_BYTES = 50 * 1024 * 1024;
/** Entries a PROPFIND lists per folder. */
export const DAV_LIST_MAX = 1000;
const ALLOW = "OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY";

type Ok<T> = { ok: true; value: T };
type Bad = { ok: false; response: Response };

const status = (code: number, extra: Record<string, string> = {}) => new Response(null, { status: code, headers: { "cache-control": "no-store", ...extra } });

export function xmlEscape(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

/** `/a/b%20c/d.png` → ["a", "b c", "d.png"]; null for `.`/`..` segments or bad encoding. */
export function davSegments(rawPath: string): string[] | null {
  const out: string[] = [];
  for (const seg of rawPath.split("/")) {
    if (!seg) continue;
    let s: string;
    try {
      s = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (s === "." || s === ".." || s.includes("/") || /[\u0000-\u001f\u007f]/.test(s)) return null;
    out.push(s);
  }
  return out;
}

const hrefOf = (segs: string[], collection: boolean) => `/dav/${segs.map(encodeURIComponent).join("/")}${collection && segs.length ? "/" : ""}`;
const httpDate = (iso: string) => new Date(iso).toUTCString();

function propResponse(href: string, p: { name: string; collection: boolean; size?: number; mime?: string; created?: string; modified?: string; etag?: string }): string {
  const props = [
    `<D:displayname>${xmlEscape(p.name)}</D:displayname>`,
    p.collection ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>",
    p.created ? `<D:creationdate>${new Date(p.created).toISOString()}</D:creationdate>` : "",
    p.modified ? `<D:getlastmodified>${httpDate(p.modified)}</D:getlastmodified>` : "",
    p.collection ? "" : `<D:getcontentlength>${p.size ?? 0}</D:getcontentlength>`,
    p.collection ? "" : `<D:getcontenttype>${xmlEscape(p.mime ?? "application/octet-stream")}</D:getcontenttype>`,
    p.etag ? `<D:getetag>"${p.etag}"</D:getetag>` : "",
  ].join("");
  return `<D:response><D:href>${xmlEscape(href)}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

const multistatus = (responses: string[]) =>
  new Response(`<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`, {
    status: 207,
    headers: { "content-type": 'application/xml; charset="utf-8"', "cache-control": "no-store" },
  });

const folderOf = (segs: string[]) => (segs.length ? `/${segs.join("/")}` : "/");

interface Lib {
  orgId: string;
  libraryId: string;
}

async function data<T>(res: Response): Promise<T> {
  return ((await res.json()) as { data: T }).data;
}

async function folders(ctx: Ctx, l: Lib): Promise<Ok<FolderRow[]> | Bad> {
  const r = await handleListFolders(ctx, l.orgId, l.libraryId);
  if (!r.ok) return { ok: false, response: status(r.status === 404 ? 404 : r.status) };
  return { ok: true, value: (await data<{ folders: FolderRow[] }>(r)).folders };
}

/** The live file at a path, if the caller may read it. */
async function fileAt(ctx: Ctx, l: Lib, path: string): Promise<FileRow | null> {
  const a = await loadAuthorized(ctx, l.orgId, l.libraryId, "library.read");
  if (!a.ok) return null;
  const f = await indexFor(ctx.env, { orgId: l.orgId, libraryId: l.libraryId, actor: ctx.actor.subjectId }).call<FileRow | null>({ op: "liveFileAt", path });
  return f && f.status !== "trashed" && (await canRead(ctx, a, f)) ? f : null;
}

type Node = { kind: "root" } | { kind: "folder"; row: FolderRow } | { kind: "file"; row: FileRow } | { kind: "none" };

async function resolve(ctx: Ctx, l: Lib, segs: string[]): Promise<Ok<Node> | Bad> {
  if (!segs.length) {
    const a = await loadAuthorized(ctx, l.orgId, l.libraryId, "library.read");
    return a.ok ? { ok: true, value: { kind: "root" } } : { ok: false, response: status(404) };
  }
  const path = folderOf(segs);
  const f = await fileAt(ctx, l, path);
  if (f) return { ok: true, value: { kind: "file", row: f } };
  const fs = await folders(ctx, l);
  if (!fs.ok) return fs;
  const d = fs.value.find((x) => x.path === path);
  return { ok: true, value: d ? { kind: "folder", row: d } : { kind: "none" } };
}

async function folderExists(ctx: Ctx, l: Lib, path: string): Promise<boolean> {
  if (path === "/") return true;
  const fs = await folders(ctx, l);
  return fs.ok && fs.value.some((x) => x.path === path);
}

async function listFiles(ctx: Ctx, l: Lib, folder: string): Promise<FileRow[] | null> {
  const out: FileRow[] = [];
  let cursor: string | null = null;
  do {
    const u = new URL("https://media.internal/x");
    u.searchParams.set("folder", folder);
    u.searchParams.set("limit", "200");
    if (cursor) u.searchParams.set("cursor", cursor);
    const r = await handleListFiles(ctx, u, l.orgId, l.libraryId);
    if (!r.ok) return null;
    const d = await data<{ files: (ReturnType<typeof toPublicFile> & { createdAt: string; updatedAt: string })[]; nextCursor: string | null }>(r);
    for (const f of d.files) out.push({ id: f.id, path: f.path, name: f.name, folder: f.folder, size: f.size, mime: f.mime, blob_sha256: f.sha256, created_at: f.createdAt, updated_at: f.updatedAt } as unknown as FileRow);
    cursor = d.nextCursor;
  } while (cursor && out.length < DAV_LIST_MAX);
  return out.slice(0, DAV_LIST_MAX);
}

async function propfind(ctx: Ctx, l: Lib, segs: string[], depth: string | null): Promise<Response> {
  const d = depth ?? "1";
  if (d !== "0" && d !== "1") {
    return new Response(`<?xml version="1.0" encoding="utf-8"?>\n<D:error xmlns:D="DAV:"><D:propfind-finite-depth/></D:error>`, { status: 403, headers: { "content-type": 'application/xml; charset="utf-8"' } });
  }
  const n = await resolve(ctx, l, segs);
  if (!n.ok) return n.response;
  const node = n.value;
  if (node.kind === "none") return status(404);
  if (node.kind === "file") {
    const f = node.row;
    return multistatus([propResponse(hrefOf(segs, false), { name: f.name, collection: false, size: f.size, mime: f.mime, created: f.created_at, modified: f.updated_at, etag: f.blob_sha256 })]);
  }
  const here = folderOf(segs);
  const out = [propResponse(hrefOf(segs, true), { name: segs.at(-1) ?? "/", collection: true })];
  if (d === "1") {
    const fs = await folders(ctx, l);
    if (!fs.ok) return fs.response;
    for (const sub of fs.value.filter((x) => x.parent === here)) out.push(propResponse(hrefOf([...segs, sub.name], true), { name: sub.name, collection: true }));
    const files = await listFiles(ctx, l, here);
    if (!files) return status(404);
    for (const f of files) out.push(propResponse(hrefOf([...segs, f.name], false), { name: f.name, collection: false, size: f.size, mime: f.mime, created: f.created_at, modified: f.updated_at, etag: f.blob_sha256 }));
  }
  return multistatus(out);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

const json = (method: string, body: unknown) => new Request("https://media.internal/dav", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Map an inner API status to WebDAV's: 404 stays 404 (no hint), quota 507, too large 413, type 415, conflicts 409. */
function mapped(code: number): Response {
  if (code === 412) return status(507);
  if (code === 404 || code === 401) return status(404);
  if ([409, 413, 415, 422, 423].includes(code)) return status(code === 422 ? 409 : code);
  return status(code >= 500 ? 503 : 403);
}

async function put(ctx: Ctx, l: Lib, segs: string[], request: Request): Promise<Response> {
  if (!segs.length) return status(405);
  const name = segs.at(-1)!;
  const folder = folderOf(segs.slice(0, -1));
  if (normalizeFolder(folder) === null) return status(400);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > DAV_MAX_PUT_BYTES) return status(413);
  const existing = await resolve(ctx, l, segs);
  if (!existing.ok) return existing.response;
  if (existing.value.kind === "folder" || existing.value.kind === "root") return status(405);
  if (!(await folderExists(ctx, l, folder))) return status(409);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > DAV_MAX_PUT_BYTES) return status(413);
  const sha256 = await sha256Hex(bytes);
  const mime = (request.headers.get("content-type") || "application/octet-stream").split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
  const replace = existing.value.kind === "file";
  const created = await handleCreateUpload(ctx, json("POST", { name, folder, size: bytes.length, sha256, mime, replace }), l.orgId, l.libraryId);
  if (created.status !== 201 && created.status !== 200) return mapped(created.status);
  const c = await data<{ session?: { id: string; partSize: number; partCount: number } }>(created);
  if (c.session) {
    const ups = parseSessionPublicId(c.session.id);
    if (!ups) return status(503);
    for (let n = 1; n <= c.session.partCount; n++) {
      const part = bytes.subarray((n - 1) * c.session.partSize, Math.min(n * c.session.partSize, bytes.length));
      const r = await handlePutPart(ctx, new Request("https://media.internal/dav", { method: "PUT", body: part }), l.orgId, l.libraryId, ups, n);
      if (!r.ok) return mapped(r.status);
    }
    const done = await handleCommitUpload(ctx, l.orgId, l.libraryId, ups);
    if (!done.ok) return mapped(done.status);
  }
  return status(replace ? 204 : 201);
}

async function remove(ctx: Ctx, l: Lib, node: Node, segs: string[]): Promise<Response> {
  if (node.kind === "none") return status(404);
  if (node.kind === "root") return status(403);
  if (node.kind === "file") {
    const r = await handleDeleteFile(ctx, new URL("https://media.internal/x"), l.orgId, l.libraryId, node.row.id);
    return r.ok ? status(204) : mapped(r.status);
  }
  const r = await handleTrashFolder(ctx, json("POST", { path: folderOf(segs) }), l.orgId, l.libraryId);
  return r.ok ? status(204) : mapped(r.status);
}

async function mkcol(ctx: Ctx, l: Lib, segs: string[], request: Request): Promise<Response> {
  if (request.headers.get("content-length") && request.headers.get("content-length") !== "0") return status(415);
  const n = await resolve(ctx, l, segs);
  if (!n.ok) return n.response;
  if (n.value.kind !== "none") return status(405);
  if (!(await folderExists(ctx, l, folderOf(segs.slice(0, -1))))) return status(409);
  const r = await handleCreateFolder(ctx, json("POST", { path: folderOf(segs) }), l.orgId, l.libraryId);
  return r.ok ? status(201) : mapped(r.status);
}

/** MOVE and COPY. `dest` is the destination path below /dav/ (still URL-encoded). */
async function transfer(ctx: Ctx, l: Lib, segs: string[], dest: string | null, overwrite: boolean, copy: boolean): Promise<Response> {
  if (!segs.length) return status(403);
  const to = dest === null ? null : davSegments(dest);
  if (!to || !to.length) return status(400);
  const src = await resolve(ctx, l, segs);
  if (!src.ok) return src.response;
  if (src.value.kind === "none") return status(404);
  if (folderOf(to) === folderOf(segs)) return status(403);
  if (!(await folderExists(ctx, l, folderOf(to.slice(0, -1))))) return status(409);
  const target = await resolve(ctx, l, to);
  if (!target.ok) return target.response;
  const exists = target.value.kind !== "none";
  if (exists && !overwrite) return status(412);
  if (exists) {
    const gone = await remove(ctx, l, target.value, to);
    if (gone.status !== 204) return gone;
  }
  const s = src.value;
  if (s.kind === "file") {
    if (copy) {
      // A copy is a new file over the same bytes (dedup): nothing is uploaded again.
      const r = await handleCreateUpload(ctx, json("POST", { name: to.at(-1), folder: folderOf(to.slice(0, -1)), size: s.row.size, sha256: s.row.blob_sha256, mime: s.row.mime }), l.orgId, l.libraryId);
      if (r.status !== 200) return r.status === 201 ? status(403) : mapped(r.status);
    } else {
      const r = await handleUpdateFile(ctx, json("PATCH", { folder: folderOf(to.slice(0, -1)), name: to.at(-1) }), l.orgId, l.libraryId, s.row.id);
      if (!r.ok) return mapped(r.status);
    }
  } else if (s.kind === "folder") {
    if (copy) return status(403); // folder copies aren't offered
    const r = await handleMoveFolder(ctx, json("POST", { from: folderOf(segs), to: folderOf(to) }), l.orgId, l.libraryId);
    if (!r.ok) return mapped(r.status);
  } else {
    return status(403);
  }
  return status(exists ? 204 : 201);
}

/**
 * /v1/media/dav/<path>, from api-edge's /dav/<path> with a library key. `x-dav-destination` carries MOVE and COPY's
 * Destination as a path below /dav/ (the edge checks its host).
 */
export async function handleDav(ctx: Ctx, request: Request, rawPath: string): Promise<Response> {
  const key = ctx.actor.key;
  if (!key) return status(404);
  const l = { orgId: key.orgId, libraryId: key.libraryId };
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return status(200, { DAV: "1", Allow: ALLOW, "MS-Author-Via": "DAV" });
  const segs = davSegments(rawPath);
  if (!segs) return status(400);
  if (segs.length && segs[0]!.startsWith("_") && method !== "PROPFIND" && method !== "GET" && method !== "HEAD") return status(403);
  switch (method) {
    case "PROPFIND":
      return propfind(ctx, l, segs, request.headers.get("depth"));
    case "GET":
    case "HEAD": {
      const n = await resolve(ctx, l, segs);
      if (!n.ok) return n.response;
      if (n.value.kind === "none") return status(404);
      if (n.value.kind !== "file") return status(405, { Allow: ALLOW });
      const r = await handleFileContent(ctx, l.orgId, l.libraryId, n.value.row.id);
      if (!r.ok) return mapped(r.status);
      const headers = new Headers(r.headers);
      headers.set("last-modified", httpDate(n.value.row.updated_at));
      headers.delete("content-disposition");
      return new Response(method === "HEAD" ? null : r.body, { status: 200, headers });
    }
    case "PUT":
      return put(ctx, l, segs, request);
    case "DELETE": {
      const n = await resolve(ctx, l, segs);
      return n.ok ? remove(ctx, l, n.value, segs) : n.response;
    }
    case "MKCOL":
      return mkcol(ctx, l, segs, request);
    case "MOVE":
    case "COPY":
      return transfer(ctx, l, segs, request.headers.get("x-dav-destination"), (request.headers.get("overwrite") ?? "T").toUpperCase() !== "F", method === "COPY");
    case "PROPPATCH":
    case "LOCK":
    case "UNLOCK":
      return status(405, { Allow: ALLOW });
    default:
      return status(405, { Allow: ALLOW });
  }
}

