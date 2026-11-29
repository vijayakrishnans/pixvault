// Imports (PV10, PV-61): bring a library's files over from elsewhere, one way. Managers start, watch and cancel
// imports (library.update). The first source is an ImgBed instance: its backup file (metadata) plus the instance's
// address (where each file's bytes are read from, with GETs only). One import runs per library at a time.

import type { ImportJob, ImportStats } from "@saas/db/media";
import type { Ctx } from "../ctx.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { importPublicId } from "../ids.js";
import { loadAuthorized } from "./libraries.js";
import { actorUuid } from "../ids.js";
import { parseImgbedBackup, publicOrigin } from "../imports/source.js";
import type { ImportParams } from "../imports/run.js";

/** The largest backup file accepted (metadata only; 20,000 files is a few MB). */
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

export interface PublicImport {
  id: string;
  source: ImportJob["source"];
  sourceRef: string;
  label: string;
  status: ImportJob["status"];
  stats: ImportStats;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

const toPublic = (j: ImportJob): PublicImport => ({
  id: importPublicId(j.id),
  source: j.source,
  sourceRef: j.sourceRef,
  label: j.label,
  status: j.status,
  stats: j.stats,
  error: j.error,
  createdAt: j.createdAt,
  finishedAt: j.finishedAt,
});

const unavailable = (ctx: Ctx) => errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);

/**
 * POST …/imports
 *   { source: "imgbed-export" | "host-backup", instanceUrl, backup, label? }
 *   { source: "s3", endpoint, region?, bucket, prefix?, pathStyle?, accessKeyId, secretAccessKey, label? }
 *   { source: "webdav", url, username, password, label? }
 * S3 and WebDAV credentials go straight to storage-worker, which tests the source with a listing (never a write),
 * seals them and wipes them when the import ends; media-worker never stores them.
 */
export async function handleCreateImport(ctx: Ctx, request: Request, orgId: string, libraryId: string): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BACKUP_BYTES) return errorResponse("too_large", "The backup file is too large", 413, ctx.requestId, { max: MAX_BACKUP_BYTES });
  const text = await request.text();
  if (text.length > MAX_BACKUP_BYTES) return errorResponse("too_large", "The backup file is too large", 413, ctx.requestId, { max: MAX_BACKUP_BYTES });
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return validationError(ctx.requestId, { body: ["Must be JSON"] });
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return validationError(ctx.requestId, { body: ["Must be a JSON object"] });
  if (b.label !== undefined && (typeof b.label !== "string" || b.label.length > 100)) return validationError(ctx.requestId, { label: ["At most 100 characters"] });
  const label = typeof b.label === "string" ? b.label.trim() : "";
  if (b.source === "s3" || b.source === "webdav") return startStorageImport(ctx, orgId, libraryId, b, label);

  const fields: Record<string, string[]> = {};
  // "host-backup" is the app's neutral name for the same source (the app ships no upstream names).
  if (b.source !== "imgbed-export" && b.source !== "host-backup") fields.source = ["Must be imgbed-export (or host-backup), s3 or webdav"];
  const origin = publicOrigin(b.instanceUrl, ctx.env.ALLOW_TEST_IMPORT_SOURCES === "true");
  if (!origin) fields.instanceUrl = ["The old site's address, like https://img.example.com (a public https address)"];
  const parsed = parseImgbedBackup(b.backup);
  if (!parsed.ok) fields.backup = [parsed.error];
  else if (!parsed.items.length) fields.backup = ["The backup lists no files that can be imported"];
  if (Object.keys(fields).length) return validationError(ctx.requestId, fields);
  if (!parsed.ok) return unavailable(ctx);

  const ready = await ready_(ctx, orgId, libraryId);
  if (ready) return ready;
  // Optional (PV-64): the tokens the old host kept its files with, for files its site no longer serves. They go
  // straight to storage-worker, which checks them read-only, seals them, and wipes them when the import ends.
  let sourceId: string | undefined;
  if (b.channels !== undefined && b.channels !== null) {
    if (typeof b.channels !== "object" || Array.isArray(b.channels)) return validationError(ctx.requestId, { channels: ["Must be an object of tokens"] });
    if (!ctx.env.STORAGE_WORKER) return unavailable(ctx);
    const res = await ctx.env.STORAGE_WORKER.fetch("https://storage.internal/v1/storage/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId, libraryId, createdBy: actorUuid(ctx.actor.subjectId), kind: "channels", ...(b.channels as Record<string, unknown>) }),
    });
    const body = (await res.json().catch(() => null)) as { data?: { source: { id: string } }; error?: { details?: { fields?: Record<string, string[]>; code?: string } } } | null;
    if (res.status === 422) return validationError(ctx.requestId, body?.error?.details?.fields ?? { channels: ["Check the tokens"] });
    if (res.status === 409) return errorResponse("source_check_failed", "A token was refused", 409, ctx.requestId, { code: body?.error?.details?.code ?? "Unknown" });
    if (!res.ok || !body?.data) return unavailable(ctx);
    sourceId = body.data.source.id;
  }
  const manifestKey = `org/${orgId}/imports/${crypto.randomUUID()}/manifest.json`;
  await ctx.env.MEDIA_BUCKET!.put(manifestKey, JSON.stringify(parsed.items), { httpMetadata: { contentType: "application/json" } });
  const stats: ImportStats = { total: parsed.items.length + parsed.skipped.length, imported: 0, deduplicated: 0, skipped: parsed.skipped.length, failed: 0, failures: parsed.skipped.slice(0, 100) };
  const job = await ctx.repo.createImportJob({ orgId, libraryId, source: "imgbed-export", sourceRef: origin!, label, stats, manifestKey, createdBy: actorUuid(ctx.actor.subjectId), at: ctx.now() });
  if (!job.ok) return unavailable(ctx);
  return launch(ctx, orgId, libraryId, job.value, { kind: "imgbed", origin: origin!, manifestKey, ...(sourceId ? { sourceId } : {}) });
}

/** Authorised, a person, bound, and no import already running; or the response that says why not. */
async function ready_(ctx: Ctx, orgId: string, libraryId: string): Promise<Response | null> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.update");
  if (!a.ok) return a.response;
  if (ctx.actor.subjectType !== "user" || ctx.actor.key) return errorResponse("not_found", "Not found", 404, ctx.requestId);
  if (!ctx.env.MEDIA_BUCKET || !ctx.env.IMPORT_FILES) return unavailable(ctx);
  const active = await ctx.repo.countActiveImports(orgId, libraryId);
  if (!active.ok) return unavailable(ctx);
  if (active.value > 0) return errorResponse("import_running", "An import is already running in this library", 409, ctx.requestId);
  return null;
}

async function launch(ctx: Ctx, orgId: string, libraryId: string, job: ImportJob, params: Omit<ImportParams, "jobId" | "orgId" | "libraryId">): Promise<Response> {
  try {
    await ctx.env.IMPORT_FILES!.create({ id: job.id, params: { jobId: job.id, orgId, libraryId, ...params } });
  } catch {
    await ctx.repo.updateImportJob(orgId, libraryId, job.id, { status: "failed", error: "start_failed", finishedAt: ctx.now() }, ctx.now());
    return unavailable(ctx);
  }
  return successResponse({ import: toPublic(job) }, ctx.requestId, 202);
}

async function startStorageImport(ctx: Ctx, orgId: string, libraryId: string, b: Record<string, unknown>, label: string): Promise<Response> {
  const kind = b.source as "s3" | "webdav";
  // Authorise before anything is sent anywhere, so a caller can't use this to probe addresses.
  const ready = await ready_(ctx, orgId, libraryId);
  if (ready) return ready;
  if (!ctx.env.STORAGE_WORKER) return unavailable(ctx);
  const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  const res = await ctx.env.STORAGE_WORKER.fetch("https://storage.internal/v1/storage/sources", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      orgId,
      libraryId,
      createdBy: actorUuid(ctx.actor.subjectId),
      kind,
      ...(kind === "s3" ? pick(["endpoint", "region", "bucket", "prefix", "pathStyle", "accessKeyId", "secretAccessKey"]) : pick(["url", "username", "password"])),
    }),
  });
  const body = (await res.json().catch(() => null)) as { data?: { source: { id: string; ref: string } }; error?: { code?: string; details?: { fields?: Record<string, string[]>; code?: string } } } | null;
  if (res.status === 422) return validationError(ctx.requestId, body?.error?.details?.fields ?? { source: ["Check the settings"] });
  if (res.status === 409) return errorResponse("source_check_failed", "The source couldn't be listed with these settings", 409, ctx.requestId, { code: body?.error?.details?.code ?? "Unknown" });
  if (!res.ok || !body?.data) return unavailable(ctx);
  const src = body.data.source;
  const stats: ImportStats = { total: 0, imported: 0, deduplicated: 0, skipped: 0, failed: 0, failures: [] };
  const job = await ctx.repo.createImportJob({ orgId, libraryId, source: kind, sourceRef: src.ref.slice(0, 300), label, stats, manifestKey: null, createdBy: actorUuid(ctx.actor.subjectId), at: ctx.now() });
  if (!job.ok) return unavailable(ctx);
  return launch(ctx, orgId, libraryId, job.value, { kind, sourceId: src.id });
}

/** GET …/imports */
export async function handleListImports(ctx: Ctx, orgId: string, libraryId: string): Promise<Response> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.update");
  if (!a.ok) return a.response;
  const r = await ctx.repo.listImportJobs(orgId, libraryId);
  if (!r.ok) return unavailable(ctx);
  return successResponse({ imports: r.value.map(toPublic) }, ctx.requestId);
}

/** GET …/imports/{imp} */
export async function handleGetImport(ctx: Ctx, orgId: string, libraryId: string, id: string): Promise<Response> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.update");
  if (!a.ok) return a.response;
  const r = await ctx.repo.getImportJob(orgId, libraryId, id);
  if (!r.ok) return r.error.kind === "not_found" ? errorResponse("not_found", "Not found", 404, ctx.requestId) : unavailable(ctx);
  return successResponse({ import: toPublic(r.value) }, ctx.requestId);
}

/** POST …/imports/{imp}/cancel: stops at the next page; files already brought in stay. */
export async function handleCancelImport(ctx: Ctx, orgId: string, libraryId: string, id: string): Promise<Response> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.update");
  if (!a.ok) return a.response;
  const r = await ctx.repo.updateImportJob(orgId, libraryId, id, { status: "canceled", finishedAt: ctx.now() }, ctx.now());
  if (!r.ok) return r.error.kind === "not_found" ? errorResponse("not_found", "Not found", 404, ctx.requestId) : unavailable(ctx);
  return successResponse({ import: toPublic(r.value) }, ctx.requestId);
}
