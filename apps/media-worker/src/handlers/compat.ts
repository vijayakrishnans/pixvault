// The upload API that existing image-host clients speak (PV9, PV-52). Adapted from the contract of CloudFlare-ImgBed's
// functions/upload/index.js and uploadTools.js at 611153e (MIT): `POST /upload` with a multipart `file`, the query
// options uploadFolder, uploadNameType (default | index | origin | short), returnFormat and responseFormat=object,
// and a `[{ "src": … }]` response. PicGo, ShareX, uPic and scripts can point at Pixvault unchanged apart from the
// URL and the key.
//
// Differences, on purpose: the key (`pvk_…`, a library API key) picks the library and the member it acts as;
// uploadChannel, channelName, autoRetry and serverCompress are accepted and ignored (storage is the library's);
// src is always a full URL (a relative one would point at the API host); a private file's src is a signed link
// valid for 7 days; chunked uploads aren't offered (files up to 50 MB here; larger ones use /v1 uploads).
//
// Internally the request becomes the same upload session, parts and commit as the app's, through the same
// handlers, so quotas, the library's type and size rules, the key's cap, dedup and the safety pipeline all apply.

import type { Ctx } from "../ctx.js";
import { parseSessionPublicId } from "../ids.js";
import { publicSharingAllowed } from "../sharing.js";
import { fileUrl, signedFileUrl } from "../serving.js";
import { handleCommitUpload, handleCreateUpload, handlePutPart } from "./uploads.js";

/** The largest file this endpoint takes: Workers read a multipart body into memory. */
export const COMPAT_MAX_FILE_BYTES = 50 * 1024 * 1024;
const PRIVATE_LINK_S = 7 * 24 * 3600;
const NAME_TYPES = new Set(["default", "index", "origin", "short"]);

const EXT_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
  bmp: "image/bmp", ico: "image/x-icon", heic: "image/heic", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg",
  pdf: "application/pdf", txt: "text/plain", json: "application/json", zip: "application/zip",
};

/** A MIME type for a file name, by extension (application/octet-stream when unknown). */
export function mimeFor(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase();
  return (ext && EXT_MIME[ext]) || "application/octet-stream";
}

/** ImgBed's error shape: `{ code, error }` with an HTTP status. */
function fail(status: number, code: string, error: string): Response {
  return Response.json({ code, error }, { status, headers: { "cache-control": "no-store" } });
}

/** A folder from uploadFolder or the file name's directory: `..` and lone `.` segments become `_`, as ImgBed does. */
export function compatFolder(raw: string): string {
  let f = raw;
  if (/%[0-9a-fA-F]{2}/.test(f)) {
    try {
      f = decodeURIComponent(f);
    } catch {
      /* keep as given */
    }
  }
  const segs = f
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.replace(/\.\./g, "_").replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .map((s) => (s === "." ? "_" : s))
    .filter((s) => s.length > 0)
    .map((s) => s.slice(0, 100));
  return segs.length ? `/${segs.slice(0, 20).join("/")}` : "/";
}

export function compatBaseName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return clean && clean !== "." && clean !== ".." ? clean : "file";
}

function extOf(name: string, mime: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  if (m) return m[1]!.toLowerCase();
  const hit = Object.entries(EXT_MIME).find(([, v]) => v === mime);
  return hit ? hit[0] : "bin";
}

/** The stored name for an upload, by ImgBed's uploadNameType. */
export function compatName(nameType: string, base: string, mime: string, now: Date, rand: () => string): string {
  const ext = extOf(base, mime);
  const stamp = String(now.getTime() + Math.floor(Math.random() * 10000));
  if (nameType === "index") return `${stamp}.${ext}`;
  if (nameType === "origin") return base;
  if (nameType === "short") return `${rand()}.${ext}`;
  return `${stamp}_${base}`;
}

function shortId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, (x) => chars[x % chars.length]).join("");
}

/** `foo.png` → `foo(2).png`, as ImgBed numbers duplicates. */
function numbered(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}(${n})${name.slice(dot)}` : `${name}(${n})`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

const json = (body: unknown) => new Request("https://media.internal/compat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Map an inner API error to ImgBed's shape, keeping the status and code. */
async function relay(res: Response): Promise<Response> {
  let code = "upload_failed";
  let message = "Upload failed";
  try {
    const j = (await res.json()) as { error?: { code?: string; message?: string } };
    code = j.error?.code ?? code;
    message = j.error?.message ?? message;
  } catch {
    /* keep defaults */
  }
  return fail(res.status, code, message);
}

/** POST /v1/media/compat/upload (from api-edge's `/upload`), with a library API key only. */
export async function handleCompatUpload(ctx: Ctx, request: Request, url: URL): Promise<Response> {
  const key = ctx.actor.key;
  if (!key) return fail(404, "not_found", "Not found");
  const q = url.searchParams;
  if (q.get("initChunked") === "true" || q.get("chunked") === "true" || q.get("merge") === "true" || q.get("cleanup") === "true") {
    return fail(400, "CHUNKED_NOT_SUPPORTED", `Chunked uploads aren't supported here; send files up to ${COMPAT_MAX_FILE_BYTES / 1024 / 1024} MB in one request, or use the /v1 uploads API`);
  }
  const nameType = q.get("uploadNameType") || "default";
  if (!NAME_TYPES.has(nameType)) return fail(400, "validation_failed", "uploadNameType must be default, index, origin or short");
  const visibility = q.get("visibility");
  if (visibility !== null && visibility !== "public" && visibility !== "private") return fail(400, "validation_failed", "visibility must be public or private");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > COMPAT_MAX_FILE_BYTES + 1024 * 1024) return fail(413, "too_large", `Files up to ${COMPAT_MAX_FILE_BYTES / 1024 / 1024} MB; use the /v1 uploads API for larger ones`);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "validation_failed", "Expected multipart/form-data with a file field");
  }
  const entry = form.get("file") as unknown;
  if (!entry || typeof entry === "string") return fail(400, "validation_failed", "Error: No file provided");
  const file = entry as { size: number; name: string; type: string; arrayBuffer(): Promise<ArrayBuffer> };
  if (file.size > COMPAT_MAX_FILE_BYTES) return fail(413, "too_large", `Files up to ${COMPAT_MAX_FILE_BYTES / 1024 / 1024} MB; use the /v1 uploads API for larger ones`);

  const rawName = file.name || "file";
  const folderParam = q.get("uploadFolder") ?? "";
  const folder = compatFolder(folderParam || rawName.replace(/\\/g, "/").split("/").slice(0, -1).join("/"));
  const base = compatBaseName(rawName);
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(base)?.[1]?.toLowerCase();
  const mime = (file.type && file.type !== "application/octet-stream" ? file.type : (ext && EXT_MIME[ext]) || "application/octet-stream").toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  let name = compatName(nameType, base, mime, ctx.now(), shortId);

  // Create the session; a taken name gets a number, as ImgBed does (or a fresh id for short names).
  let created: Response | null = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    created = await handleCreateUpload(ctx, json({ name, folder, size: bytes.length, sha256, mime, ...(visibility ? { visibility } : {}) }), key.orgId, key.libraryId);
    if (created.status !== 409) break;
    const err = (await created.clone().json().catch(() => null)) as { error?: { code?: string; details?: { reason?: string } } } | null;
    if (err?.error?.code !== "conflict" || err.error.details?.reason) break;
    name = nameType === "short" ? compatName("short", base, mime, ctx.now(), shortId) : numbered(compatName(nameType, base, mime, ctx.now(), shortId), attempt + 1);
  }
  if (!created || (created.status !== 201 && created.status !== 200)) return relay(created!);
  const c = (await created.json()) as { data: { session?: { id: string; partSize: number; partCount: number }; file?: { id: string } } };

  let fileId: string;
  if (c.data.session) {
    const s = c.data.session;
    const ups = parseSessionPublicId(s.id);
    if (!ups) return fail(500, "upload_failed", "Upload failed");
    for (let n = 1; n <= s.partCount; n++) {
      const part = bytes.subarray((n - 1) * s.partSize, Math.min(n * s.partSize, bytes.length));
      const r = await handlePutPart(ctx, new Request("https://media.internal/compat", { method: "PUT", body: part }), key.orgId, key.libraryId, ups, n);
      if (!r.ok) return relay(r);
    }
    const done = await handleCommitUpload(ctx, key.orgId, key.libraryId, ups);
    if (!done.ok) return relay(done);
    fileId = ((await done.json()) as { data: { file: { id: string } } }).data.file.id;
  } else {
    fileId = c.data.file!.id; // deduplicated: the bytes were already here
  }

  const lib = await ctx.repo.getLibrary(key.orgId, key.libraryId);
  if (!lib.ok) return fail(503, "unavailable", "Service unavailable");
  const path = folder === "/" ? `/${name}` : `${folder}/${name}`;
  const committedPublic = (visibility ?? (publicSharingAllowed(ctx.env) ? lib.value.visibilityDefault : "private")) === "public" && publicSharingAllowed(ctx.env);
  const result: Record<string, unknown> = { id: fileId, name, folder };
  if (committedPublic) {
    const u = fileUrl(ctx.env, lib.value, path);
    if (u) result.src = result.publicUrl = u;
  } else {
    const signed = await signedFileUrl(ctx.env, lib.value, path, PRIVATE_LINK_S, ctx.now());
    if (signed) {
      result.src = signed.url;
      result.expiresAt = signed.expiresAt;
    }
  }
  if (!result.src) result.src = null;
  const body = q.get("responseFormat") === "object" ? result : [result];
  return Response.json(body, { status: 200, headers: { "cache-control": "no-store" } });
}
