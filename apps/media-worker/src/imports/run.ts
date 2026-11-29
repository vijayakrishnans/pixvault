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
import { compatBaseName, compatFolder, mimeFor } from "../handlers/compat.js";

export interface ImportParams {
  jobId: string;
  orgId: string;
  libraryId: string;
  /** "imgbed" (the default, for runs started before PV-63), or a credentialed source held by storage-worker. */
  kind?: "imgbed" | "s3" | "webdav";
  /** ImgBed: the instance's https origin, and the R2 key of the manifest. */
  origin?: string;
  manifestKey?: string;
  /** S3 / WebDAV (PV-63): the source's id in storage-worker. */
  sourceId?: string;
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

/** Where an import reads from: pages of items, and one item's bytes. Reads only. */
interface Source {
  page(cursor: string | null): Promise<{ items: ImportItem[]; next: string | null }>;
  get(item: ImportItem): Promise<Response>;
  /** Called once the job has ended, however it ended (wipes a source's credentials). */
  close(): Promise<void>;
}

function imgbedSource(env: Env, p: ImportParams, sourceFetch: SourceFetch): Source {
  let items: ImportItem[] | null = null;
  return {
    async page(cursor) {
      if (!items) {
        const obj = await env.MEDIA_BUCKET!.get(p.manifestKey!);
        if (!obj) throw new Error("manifest_missing");
        items = JSON.parse(await new Response(obj.body).text()) as ImportItem[];
      }
      const at = cursor ? Number(cursor) : 0;
      const next = at + IMPORT_PAGE < items.length ? String(at + IMPORT_PAGE) : null;
      return { items: items.slice(at, at + IMPORT_PAGE), next };
    },
    async get(item) {
      // The old site first (no credentials needed); then, if the team gave tokens, the channel the file lived on.
      let res: Response | null = null;
      try {
        res = await sourceFetch(imgbedFileUrl(p.origin!, item.ref), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      } catch {
        res = null;
      }
      if (res && res.ok) return res;
      if (item.channel && p.sourceId && env.STORAGE_WORKER) {
        const viaChannel = await env.STORAGE_WORKER.fetch("https://storage.internal/v1/storage/sources/channel-get", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orgId: p.orgId, libraryId: p.libraryId, sourceId: p.sourceId, ref: item.channel }),
        });
        if (viaChannel.ok) return viaChannel;
        const code = ((await viaChannel.json().catch(() => null)) as { error?: { code?: string; details?: { code?: string } } } | null)?.error;
        return new Response(null, { status: viaChannel.status === 404 ? 404 : 502, statusText: String(code?.details?.code ?? code?.code ?? "") });
      }
      if (!res) throw new Error("unreachable");
      return res;
    },
    async close() {
      if (p.manifestKey) await env.MEDIA_BUCKET!.delete(p.manifestKey);
      if (p.sourceId && env.STORAGE_WORKER) {
        await env.STORAGE_WORKER.fetch("https://storage.internal/v1/storage/sources/forget", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orgId: p.orgId, libraryId: p.libraryId, sourceId: p.sourceId }) });
      }
    },
  };
}

/** S3 and WebDAV sources, through storage-worker (the only place their credentials are opened). */
function storageSource(env: Env, p: ImportParams): Source {
  const call = (op: string, extra: Record<string, unknown>) =>
    env.STORAGE_WORKER!.fetch(`https://storage.internal/v1/storage/sources${op}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId: p.orgId, libraryId: p.libraryId, sourceId: p.sourceId, ...extra }),
    });
  return {
    async page(cursor) {
      const res = await call("/list", { cursor });
      if (!res.ok) {
        const code = ((await res.json().catch(() => null)) as { error?: { details?: { code?: string }; code?: string } } | null)?.error;
        throw new Error(`source_${String(code?.details?.code ?? code?.code ?? res.status).replace(/[^A-Za-z0-9_]/g, "").slice(0, 30)}`.toLowerCase());
      }
      const d = ((await res.json()) as { data: { items: { ref: string; path: string; size: number }[]; next: string | null } }).data;
      return {
        items: d.items.map((i) => {
          const name = compatBaseName(i.path);
          return { ref: i.ref, name, folder: compatFolder(i.path.split("/").slice(0, -1).join("/")), tags: [], mime: mimeFor(name), size: i.size, private: false };
        }),
        next: d.next,
      };
    },
    get: (item) => call("/get", { ref: item.ref }),
    async close() {
      await call("/forget", {});
    },
  };
}

/** Bring one item in. */
export async function importItem(ctx: Ctx, p: ImportParams, item: ImportItem, source: Pick<Source, "get">): Promise<Outcome> {
  if (item.size !== null && item.size > IMPORT_MAX_FILE_BYTES) return { failed: "too_large" };
  let res: Response;
  try {
    res = await source.get(item);
  } catch {
    return { failed: "unreachable" };
  }
  if (res.status >= 300 && res.status < 400) return { failed: "redirected" };
  if (!res.ok) return { failed: res.statusText && /^[A-Za-z]{3,40}$/.test(res.statusText) ? `channel_${res.statusText}` : `source_${res.status}` };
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
  const source: Source = (p.kind ?? "imgbed") === "imgbed" ? imgbedSource(env, p, sourceFetch) : storageSource(env, p);
  const end = async (status: "succeeded" | "failed" | "canceled", extra: { error?: string } = {}) => {
    await step.do(`end-${status}`, RETRY, async () => {
      if (status !== "canceled") await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { status, stats, finishedAt: now(), manifestKey: null, ...extra }, now());
      await source.close().catch(() => undefined);
      return true;
    });
  };
  const stats: ImportStats = { ...job.value.stats, failures: [...job.value.stats.failures] };
  if (job.value.status !== "queued" && job.value.status !== "running") {
    await source.close().catch(() => undefined);
    return job.value.status;
  }
  const ctx: Ctx = { env, repo, events: createEventsRepository(executor), actor: { subjectId: actorFor(job.value.createdBy), subjectType: "user", email: "" }, requestId: `import-${p.jobId}`, now };
  await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { status: "running" }, now());
  const listsTotal = (p.kind ?? "imgbed") !== "imgbed"; // S3 and WebDAV learn the total as they list

  try {
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
      const current = await repo.getImportJob(p.orgId, p.libraryId, p.jobId);
      if (current.ok && current.value.status === "canceled") {
        await end("canceled");
        return "canceled";
      }
      const from: string | null = cursor;
      const r: { next: string | null; results: { ref: string; outcome: Outcome }[] } = await step.do(`page-${page}`, RETRY, async () => {
        const pg = await source.page(from);
        const out: { ref: string; outcome: Outcome }[] = [];
        for (const item of pg.items) out.push({ ref: item.ref, outcome: await importItem(ctx, p, item, source) });
        return { next: pg.next, results: out };
      });
      if (listsTotal) stats.total += r.results.length;
      for (const x of r.results) {
        if (x.outcome === "imported") stats.imported++;
        else if (x.outcome === "deduplicated") stats.deduplicated++;
        else {
          stats.failed++;
          if (stats.failures.length < MAX_FAILURES_KEPT) stats.failures.push({ item: x.ref.slice(0, 300), reason: x.outcome.failed });
        }
      }
      await repo.updateImportJob(p.orgId, p.libraryId, p.jobId, { stats }, now());
      if (!r.next) break;
      cursor = r.next;
    }
    await end("succeeded");
    return "succeeded";
  } catch (e) {
    const code = /^[a-z0-9_]{2,40}$/.test(String((e as Error)?.message)) ? String((e as Error).message) : "import_failed";
    await end("failed", { error: code }).catch(() => undefined);
    return "failed";
  } finally {
    await executor.dispose();
  }
}
