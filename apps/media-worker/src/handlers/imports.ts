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

/** POST …/imports { source: "imgbed-export" | "host-backup", instanceUrl, backup, label? } */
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
  const fields: Record<string, string[]> = {};
  // "host-backup" is the app's neutral name for the same source (the app ships no upstream names).
  if (b.source !== "imgbed-export" && b.source !== "host-backup") fields.source = ["Must be imgbed-export (or host-backup)"];
  const origin = publicOrigin(b.instanceUrl, ctx.env.ALLOW_TEST_IMPORT_SOURCES === "true");
  if (!origin) fields.instanceUrl = ["The ImgBed site's address, like https://img.example.com (a public https address)"];
  if (b.label !== undefined && (typeof b.label !== "string" || b.label.length > 100)) fields.label = ["At most 100 characters"];
  const parsed = parseImgbedBackup(b.backup);
  if (!parsed.ok) fields.backup = [parsed.error];
  else if (!parsed.items.length) fields.backup = ["The backup lists no files that can be imported"];
  if (Object.keys(fields).length) return validationError(ctx.requestId, fields);
  if (!parsed.ok) return unavailable(ctx);

  const a = await loadAuthorized(ctx, orgId, libraryId, "library.update");
  if (!a.ok) return a.response;
  if (ctx.actor.subjectType !== "user" || ctx.actor.key) return errorResponse("not_found", "Not found", 404, ctx.requestId);
  if (!ctx.env.MEDIA_BUCKET || !ctx.env.IMPORT_FILES) return unavailable(ctx);
  const active = await ctx.repo.countActiveImports(orgId, libraryId);
  if (!active.ok) return unavailable(ctx);
  if (active.value > 0) return errorResponse("import_running", "An import is already running in this library", 409, ctx.requestId);

  const manifestKey = `org/${orgId}/imports/${crypto.randomUUID()}/manifest.json`;
  await ctx.env.MEDIA_BUCKET.put(manifestKey, JSON.stringify(parsed.items), { httpMetadata: { contentType: "application/json" } });
  const stats: ImportStats = { total: parsed.items.length + parsed.skipped.length, imported: 0, deduplicated: 0, skipped: parsed.skipped.length, failed: 0, failures: parsed.skipped.slice(0, 100) };
  const job = await ctx.repo.createImportJob({
    orgId,
    libraryId,
    source: "imgbed-export",
    sourceRef: origin!,
    label: typeof b.label === "string" ? b.label.trim() : "",
    stats,
    manifestKey,
    createdBy: actorUuid(ctx.actor.subjectId),
    at: ctx.now(),
  });
  if (!job.ok) return unavailable(ctx);
  try {
    await ctx.env.IMPORT_FILES.create({ id: job.value.id, params: { jobId: job.value.id, orgId, libraryId, origin: origin!, manifestKey } });
  } catch {
    await ctx.repo.updateImportJob(orgId, libraryId, job.value.id, { status: "failed", error: "start_failed", finishedAt: ctx.now() }, ctx.now());
    return unavailable(ctx);
  }
  return successResponse({ import: toPublic(job.value) }, ctx.requestId, 202);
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
