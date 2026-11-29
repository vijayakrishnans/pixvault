// Running an import (PV10, PV-61) as ImportFilesWorkflow: the manifest (the normalised list of files) is read from
// R2, and each page of items is one retried step. Each item is downloaded from the source with a GET (redirects off,
// a size cap and a deadline) and brought in through the app's own upload handlers, as the person who started the
// import. So permissions, quotas, the library's type and size rules, dedup and the safety pipeline (location data
// removed, moderation) all apply as for any upload.
//
// A step that dies halfway is safe to retry: a file already at its path with the same SHA-256 counts as already
// imported, so nothing is brought in twice. Canceling stops at the next page. The source is never written to.

import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import { createMediaRepository, type ImportStats } from "@saas/db/media";
import { uuidToHex } from "@saas/db/ids";
import type { Ctx } from "../ctx.js";
import type { Env } from "../env.js";
import { parseFilePublicId, parseSessionPublicId } from "../ids.js";
import { indexFor } from "../index-do/client.js";
import type { FileRow } from "../index-do/core.js";
import type { Step, StepConfig } from "../pipeline/run.js";
import { handleCreateFolder } from "../handlers/browse.js";
import { handleCommitUpload, handleCreateUpload, handlePutPart } from "../handlers/uploads.js";
import { imgbedFileUrl, type ImportItem } from "./source.js";

export interface ImportParams {
  jobId: string;
  orgId: string;
  libraryId: string;
  /** The source's https origin (ImgBed: the instance). */
  origin: string;
  manifestKey: string;
}

export const IMPORT_PAGE = 20;
/** The largest file an import brings in (the Worker holds it in memory to hash it). */
export const IMPORT_MAX_FILE_BYTES = 100 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;
const RETRY: StepConfig = { retries: { limit: 3, delay: "20 seconds", backoff: "exponential" }, timeout: "15 minutes" };
const MAX_FAILURES_KEPT = 100;

/** Fetch for sources; tests replace it with a recording fake. */
export type SourceFetch = (url: string, init: RequestInit) => Promise<Response>;
const defaultFetch: SourceFetch = (url, init) => fetch(url, init);

type Outcome = "imported" | "deduplicated" | { failed: string };

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Read a body up to `max` bytes; null when it's larger. */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

const jsonReq = (body: unknown) => new Request("https://media.internal/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const numbered = (name: string, n: number) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}(${n})${name.slice(dot)}` : `${name}(${n})`;
};
const codeOf = async (res: Response) => {
  try {
    return ((await res.json()) as { error?: { code?: string } }).error?.code ?? `http_${res.status}`;
  } catch {
    return `http_${res.status}`;
  }
};

/** Bring one item in. */
export async function importItem(ctx: Ctx, p: ImportParams, item: ImportItem, sourceFetch: SourceFetch): Promise<Outcome> {
  if (item.size !== null && item.size > IMPORT_MAX_FILE_BYTES) return { failed: "too_large" };
  let res: Response;
  try {
    res = await sourceFetch(imgbedFileUrl(p.origin, item.ref), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    return { failed: "unreachable" };
  }
  if (res.status >= 300 && res.status < 400) return { failed: "redirected" };
  if (!res.ok) return { failed: `source_${res.status}` };
  const bytes = await readCapped(res, IMPORT_MAX_FILE_BYTES);
  if (!bytes) return { failed: "too_large" };
  const sha256 = await sha256Hex(bytes);

  if (item.folder !== "/") {
    const f = await handleCreateFolder(ctx, jsonReq({ path: item.folder }), p.orgId, p.libraryId);
    if (!f.ok && f.status !== 409) return { failed: await codeOf(f) };
  }
  const idx = indexFor(ctx.env, { orgId: p.orgId, libraryId: p.libraryId, actor: ctx.actor.subjectId });
  let name = item.name;
  for (let attempt = 1; ; attempt++) {
    const path = item.folder === "/" ? `/${name}` : `${item.folder}/${name}`;
    const there = await idx.call<FileRow | null>({ op: "liveFileAt", path });
    if (there && there.blob_sha256 === sha256) return "deduplicated"; // already brought in (a retried page, or a re-run)
    if (!there) break;
    if (attempt >= 20) return { failed: "name_taken" };
    name = numbered(item.name, attempt + 1);
  }

  const created = await handleCreateUpload(ctx, jsonReq({ name, folder: item.folder, size: bytes.length, sha256, mime: item.mime, ...(item.private ? { visibility: "private" } : {}) }), p.orgId, p.libraryId);
  if (created.status !== 201 && created.status !== 200) return { failed: await codeOf(created) };
  const c = (await created.json()) as { data: { session?: { id: string; partSize: number; partCount: number }; file?: { id: string } } };
  let fileId = c.data.file?.id ?? null;
  let outcome: Outcome = "deduplicated";
  if (c.data.session) {
    const ups = parseSessionPublicId(c.data.session.id)!;
    for (let n = 1; n <= c.data.session.partCount; n++) {
      const part = bytes.subarray((n - 1) * c.data.session.partSize, Math.min(n * c.data.session.partSize, bytes.length));
      const r = await handlePutPart(ctx, new Request("https://media.internal/import", { method: "PUT", body: part as Uint8Array<ArrayBuffer> }), p.orgId, p.libraryId, ups, n);
      if (!r.ok) return { failed: await codeOf(r) };
    }
    const done = await handleCommitUpload(ctx, p.orgId, p.libraryId, ups);
    if (!done.ok) return { failed: await codeOf(done) };
    fileId = ((await done.json()) as { data: { file: { id: string } } }).data.file.id;
    outcome = "imported";
  }
  if (item.tags.length && fileId) {
    const id = parseFilePublicId(fileId);
    if (id) await idx.call({ op: "addTags", id, tags: item.tags, nowIso: ctx.now().toISOString() });
  }
  return outcome;
}

/** The person the import acts as, as the edge would have forwarded them. */
function actorFor(createdBy: string): string {
  return /^[0-9a-f-]{36}$/.test(createdBy) ? `usr_${uuidToHex(createdBy as never)}` : createdBy;
}

export async function runImport(env: Env, p: ImportParams, step: Step, now: () => Date = () => new Date(), sourceFetch: SourceFetch = defaultFetch): Promise<string> {
  if (!env.PLATFORM_DB || !env.MEDIA_BUCKET) throw new Error("import_unavailable");
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const repo = createMediaRepository(executor);
  const job = await repo.getImportJob(p.orgId, p.libraryId, p.jobId);
  if (!job.ok) return "missing";
  if (job.value.status !== "queued" && job.value.status !== "running") return job.value.status;
  const ctx: Ctx = { env, repo, events: createEventsRepository(executor), actor: { subjectId: actorFor(job.value.createdBy), subjectType: "user", email: "" }, requestId: `import-${p.jobId}`, now };

  const items = await step.do("manifest", RETRY, async () => {
    const obj = await env.MEDIA_BUCKET!.get(p.manifestKey);
    if (!obj) throw new Error("manifest_missing");
    return JSON.parse(await new Response(obj.body).text()) as ImportItem[];
  });
  const stats: ImportStats = { ...job.value.stats, failures: [...job.value.stats.failures] };
  await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { status: "running" }, now());

  try {
    for (let page = 0; page * IMPORT_PAGE < items.length; page++) {
      const current = await repo.getImportJob(p.orgId, p.libraryId, p.jobId);
      if (current.ok && current.value.status === "canceled") return "canceled";
      const slice = items.slice(page * IMPORT_PAGE, (page + 1) * IMPORT_PAGE);
      const results = await step.do(`page-${page}`, RETRY, async () => {
        const out: { ref: string; outcome: Outcome }[] = [];
        for (const item of slice) out.push({ ref: item.ref, outcome: await importItem(ctx, p, item, sourceFetch) });
        return out;
      });
      for (const r of results) {
        if (r.outcome === "imported") stats.imported++;
        else if (r.outcome === "deduplicated") stats.deduplicated++;
        else {
          stats.failed++;
          if (stats.failures.length < MAX_FAILURES_KEPT) stats.failures.push({ item: r.ref.slice(0, 300), reason: r.outcome.failed });
        }
      }
      await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { stats }, now());
    }
    await step.do("finish", RETRY, async () => {
      await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { status: "succeeded", stats, finishedAt: now(), manifestKey: null }, now());
      await env.MEDIA_BUCKET!.delete(p.manifestKey);
      return true;
    });
    return "succeeded";
  } catch (e) {
    const code = /^[a-z_]{2,40}$/.test(String((e as Error)?.message)) ? String((e as Error).message) : "import_failed";
    await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { status: "failed", stats, error: code, finishedAt: now() }, now());
    return "failed";
  } finally {
    await executor.dispose();
  }
}
