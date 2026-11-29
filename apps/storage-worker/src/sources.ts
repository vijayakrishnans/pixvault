// Import sources (PV10, PV-63): an S3-compatible bucket or a WebDAV server that an import reads from. storage-worker
// stays the only place a customer's credentials are opened: it tests a source, stores its credential sealed (bound
// to org, library and source id), lists its files a page at a time, reads one file at a time, and wipes the
// credential when the import ends.
//
// Sources are only ever read. The test is a listing (S3 GET ?list-type=2, WebDAV PROPFIND Depth 0), never a write;
// listings and reads are GET/PROPFIND only, and every key or path must sit under the source's prefix or root.
// WebDAV hrefs from the server are followed only on the same origin and under the root (no SSRF through hrefs).

import { createSqlExecutor } from "@saas/db/d1";
import { createMediaRepository, type ImportSourceRow } from "@saas/db/media";
import { S3Error, s3Client } from "@saas/shared/s3";
import { open, sealWith, type BucketSecret, type Keyring } from "./envelope.js";
import { validateBucket, validateSecret } from "./endpoint.js";
import { channelCode, checkTokens, fetchChannelFile, parseChannelRef, validateTokens, type ChannelTokens } from "./channels.js";

export interface SourceEnv {
  PLATFORM_DB?: D1Database;
  ALLOW_TEST_ENDPOINTS?: string;
}

interface Deps {
  fetch?: typeof fetch;
  now?: () => Date;
}

const enc = new TextEncoder();
export const sourceAad = (orgId: string, libraryId: string, id: string) => enc.encode(`pixvault-import-source:${orgId}:${libraryId}:${id}`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SOURCE_PAGE = 50;
const MAX_QUEUE = 2000;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : { error: data }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => json({ code, message, details }, status);
const codeOf = (e: unknown) => (e instanceof S3Error ? e.code : ["AbortError", "TimeoutError"].includes((e as { name?: string } | null)?.name ?? "") ? "Timeout" : (e as Error)?.message && /^[A-Za-z_]{2,40}$/.test((e as Error).message) ? (e as Error).message : "Unreachable");

const BLOCKED_HOST = /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$|\.home$|\.corp$|^metadata(\.|$)|^instance-data(\.|$))/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** A WebDAV folder URL: https, a public host name, no credentials, query or odd port. Normalised to end with "/". */
export function validateWebdav(raw: Record<string, unknown>, allowTest = false): { ok: true; value: { url: string } } | { ok: false; fields: Record<string, string[]> } {
  try {
    const u = new URL(String(raw.url ?? ""));
    const host = u.hostname.toLowerCase();
    const isIp = IPV4.test(host) || host.startsWith("[") || host.includes(":");
    if (!(u.protocol === "https:" || (allowTest && u.protocol === "http:"))) return { ok: false, fields: { url: ["Must start with https://"] } };
    if (u.username || u.password) return { ok: false, fields: { url: ["Put the user name and password in their own fields"] } };
    if (!allowTest && (isIp || BLOCKED_HOST.test(host) || !host.includes("."))) return { ok: false, fields: { url: ["Must be a public host name, not an IP address or a local name"] } };
    if (!allowTest && u.port && u.port !== "443") return { ok: false, fields: { url: ["Use the standard https port"] } };
    if (u.search || u.hash) return { ok: false, fields: { url: ["Give the folder's address without ? or #"] } };
    const path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
    return { ok: true, value: { url: `${u.protocol}//${u.host}${path}` } };
  } catch {
    return { ok: false, fields: { url: ["Must be a URL like https://dav.example.com/photos/"] } };
  }
}

const basic = (s: BucketSecret) => `Basic ${btoa(String.fromCharCode(...enc.encode(`${s.accessKeyId}:${s.secretAccessKey}`)))}`;

interface DavEntry {
  path: string;
  collection: boolean;
  size: number;
}

/** PROPFIND one folder; entries on the same origin and under `root` only. */
async function propfind(f: typeof fetch, url: string, root: URL, secret: BucketSecret, depth: "0" | "1"): Promise<DavEntry[]> {
  const res = await f(url, { method: "PROPFIND", redirect: "manual", headers: { authorization: basic(secret), depth, "content-type": 'application/xml; charset="utf-8"' }, body: '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/><getcontentlength/></prop></propfind>' });
  if (res.status === 401 || res.status === 403) throw new Error("AccessDenied");
  if (res.status === 404) throw new Error("NoSuchFolder");
  if (res.status !== 207) throw new Error(`DavStatus${res.status}`);
  const xml = await res.text();
  const out: DavEntry[] = [];
  for (const m of xml.matchAll(/<(?:[\w-]+:)?response\b[\s\S]*?<\/(?:[\w-]+:)?response>/g)) {
    const block = m[0];
    const href = block.match(/<(?:[\w-]+:)?href>([^<]*)<\/(?:[\w-]+:)?href>/)?.[1]?.trim();
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(href.replace(/&amp;/g, "&"), root);
    } catch {
      continue;
    }
    if (u.origin !== root.origin || !u.pathname.startsWith(root.pathname)) continue;
    out.push({ path: u.pathname, collection: /<(?:[\w-]+:)?collection\s*\/?>/.test(block), size: Number(block.match(/<(?:[\w-]+:)?getcontentlength>(\d+)</)?.[1] ?? 0) });
  }
  return out;
}

function sourceRef(kind: string, config: Record<string, unknown>): string {
  if (kind === "channels") return `channels: ${((config.channels as string[]) ?? []).join(", ")}`;
  if (kind === "s3") return `s3://${config.bucket}/${config.prefix ?? ""} (${new URL(String(config.endpoint)).host})`;
  return String(config.url);
}

async function openSource(kek: Keyring, row: ImportSourceRow): Promise<BucketSecret | null> {
  if (!row.credentialRef) return null;
  return open(kek, row.credentialRef, sourceAad(row.orgId, row.libraryId, row.id));
}

/** Routes under /v1/storage/sources; null for any other path. */
export async function handleSources(request: Request, url: URL, env: SourceEnv, kek: Keyring | null, deps: Deps): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/storage/sources")) return null;
  if (request.method !== "POST") return fail(405, "unsupported", "Method not allowed");
  if (!env.PLATFORM_DB) return fail(503, "unavailable", "Storage unavailable");
  if (!kek) return fail(503, "unavailable", "Storage isn't ready yet");
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const allowTest = env.ALLOW_TEST_ENDPOINTS === "true";
  let body: Record<string, unknown> = {};
  try {
    const b = (await request.json()) as unknown;
    if (b && typeof b === "object" && !Array.isArray(b)) body = b as Record<string, unknown>;
  } catch {
    /* empty */
  }
  const orgId = String(body.orgId ?? "");
  const libraryId = String(body.libraryId ?? "");
  if (!UUID.test(orgId) || !UUID.test(libraryId)) return fail(422, "validation_error", "Bad scope");
  const repo = createMediaRepository(createSqlExecutor(env.PLATFORM_DB));

  // POST /v1/storage/sources { orgId, libraryId, createdBy, kind: "s3" | "webdav", … }: test (read-only), seal, store.
  if (url.pathname === "/v1/storage/sources") {
    const kind = body.kind;
    let config: Record<string, unknown>;
    let secret: BucketSecret;
    if (kind === "s3") {
      const b = validateBucket(body, allowTest);
      const s = validateSecret(body);
      if (!b.ok || !s.ok) return fail(422, "validation_error", "Check the bucket settings", { fields: { ...(b.ok ? {} : b.fields), ...(s.ok ? {} : s.fields) } });
      config = { ...b.value };
      secret = s.value;
      try {
        await s3Client({ endpoint: b.value.endpoint, region: b.value.region, bucket: b.value.bucket, pathStyle: b.value.pathStyle, ...secret }, { fetch: f }).listPage(b.value.prefix, null, 1);
      } catch (e) {
        return fail(409, "source_check_failed", "The bucket couldn't be listed", { code: codeOf(e) });
      }
    } else if (kind === "webdav") {
      const w = validateWebdav(body, allowTest);
      const user = typeof body.username === "string" ? body.username : "";
      const pass = typeof body.password === "string" ? body.password : "";
      const fields: Record<string, string[]> = w.ok ? {} : { ...w.fields };
      if (user.length < 1 || user.length > 256 || /[\u0000-\u001f:]/.test(user)) fields.username = ["1 to 256 characters, without ':'"];
      if (pass.length < 1 || pass.length > 512 || /[\u0000-\u001f]/.test(pass)) fields.password = ["1 to 512 characters"];
      if (!w.ok || Object.keys(fields).length) return fail(422, "validation_error", "Check the WebDAV settings", { fields });
      config = { url: w.value.url };
      secret = { accessKeyId: user, secretAccessKey: pass };
      try {
        await propfind(f, w.value.url, new URL(w.value.url), secret, "0");
      } catch (e) {
        return fail(409, "source_check_failed", "The folder couldn't be listed", { code: codeOf(e) });
      }
    } else if (kind === "channels") {
      const t = validateTokens(body);
      if (!t.ok) return fail(422, "validation_error", "Check the tokens", { fields: t.fields });
      const bad = await checkTokens(f, t.value);
      if (bad) return fail(409, "source_check_failed", "A token was refused", { code: bad });
      config = { channels: Object.keys(t.value) };
      secret = { accessKeyId: "channels", secretAccessKey: JSON.stringify(t.value) };
    } else {
      return fail(422, "validation_error", "Unknown source", { fields: { kind: ["Must be s3, webdav or channels"] } });
    }
    const id = crypto.randomUUID();
    const sealed = await sealWith(kek, secret, sourceAad(orgId, libraryId, id));
    const created = await repo.createImportSource({ id, orgId, libraryId, kind, config, credentialRef: sealed, createdBy: String(body.createdBy ?? "").slice(0, 64) || "unknown", at: now() });
    if (!created.ok) return fail(503, "unavailable", "Storage unavailable");
    return json({ source: { id, kind, ref: sourceRef(kind, config) } }, 201);
  }

  const sourceId = String(body.sourceId ?? "");
  if (!UUID.test(sourceId)) return fail(422, "validation_error", "Bad source");
  const row = await repo.getImportSource(orgId, libraryId, sourceId);
  if (!row.ok) return fail(404, "not_found", "No such source");

  // POST /v1/storage/sources/forget: wipe the credential.
  if (url.pathname === "/v1/storage/sources/forget") {
    await repo.forgetImportSource(orgId, libraryId, sourceId, now());
    return json({ forgotten: true });
  }

  const secret = await openSource(kek, row.value);
  if (!secret) return fail(410, "source_forgotten", "This source's credentials are gone");
  const c = row.value.config;

  // POST /v1/storage/sources/channel-get { ref: { kind, … } }: one channel file (PV-64), read-only and host-locked.
  if (url.pathname === "/v1/storage/sources/channel-get") {
    if (row.value.kind !== "channels") return fail(404, "not_found", "Not a channel source");
    const ref = parseChannelRef(body.ref);
    if (!ref) return fail(422, "validation_error", "Bad channel reference");
    let tokens: ChannelTokens;
    try {
      tokens = JSON.parse(secret.secretAccessKey) as ChannelTokens;
    } catch {
      return fail(410, "source_forgotten", "This source's credentials are gone");
    }
    try {
      const res = await fetchChannelFile(f, tokens, ref);
      if (res.status === 404) return fail(404, "NoSuchKey", "Not found");
      if (!res.ok) return fail(502, "source_failed", "The channel didn't answer", { code: `ChannelStatus${res.status}` });
      return new Response(res.body, { headers: { "content-type": "application/octet-stream", ...(res.headers.get("content-length") ? { "content-length": res.headers.get("content-length")! } : {}) } });
    } catch (e) {
      return fail(502, "source_failed", "The channel didn't answer", { code: channelCode(e) });
    }
  }
  if (row.value.kind === "channels") return fail(422, "validation_error", "Channel sources aren't listed; give references");

  // POST /v1/storage/sources/list { cursor }: one page of files, with the cursor for the next (null at the end).
  if (url.pathname === "/v1/storage/sources/list") {
    const cursor = typeof body.cursor === "string" ? body.cursor : null;
    try {
      if (row.value.kind === "s3") {
        const prefix = String(c.prefix ?? "");
        const page = await s3Client({ endpoint: String(c.endpoint), region: String(c.region ?? "auto"), bucket: String(c.bucket), pathStyle: c.pathStyle === true, ...secret }, { fetch: f }).listPage(prefix, cursor, SOURCE_PAGE);
        const items = page.items.filter((i) => i.key.startsWith(prefix) && !i.key.endsWith("/")).map((i) => ({ ref: i.key, path: i.key.slice(prefix.length), size: i.size }));
        return json({ items, next: page.next });
      }
      const root = new URL(String(c.url));
      let queue: string[] = [root.pathname];
      if (cursor) {
        const parsed = JSON.parse(cursor) as unknown;
        if (!Array.isArray(parsed) || parsed.some((p) => typeof p !== "string" || !p.startsWith(root.pathname))) return fail(422, "validation_error", "Bad cursor");
        queue = parsed as string[];
      }
      const dir = queue.shift();
      if (!dir) return json({ items: [], next: null });
      const entries = await propfind(f, `${root.origin}${dir}`, root, secret, "1");
      const items: { ref: string; path: string; size: number }[] = [];
      for (const e of entries) {
        if (e.path === dir || e.path === `${dir}/` || `${e.path}/` === dir) continue;
        if (e.collection) {
          if (queue.length < MAX_QUEUE) queue.push(e.path.endsWith("/") ? e.path : `${e.path}/`);
        } else {
          items.push({ ref: e.path, path: e.path.slice(root.pathname.length).split("/").map((s) => decodeURIComponent(s)).join("/"), size: e.size });
        }
      }
      return json({ items, next: queue.length ? JSON.stringify(queue) : null });
    } catch (e) {
      return fail(502, "source_failed", "The source didn't answer", { code: codeOf(e) });
    }
  }

  // POST /v1/storage/sources/get { ref }: one file's bytes (GET only, under the prefix or root).
  if (url.pathname === "/v1/storage/sources/get") {
    const ref = String(body.ref ?? "");
    try {
      if (row.value.kind === "s3") {
        if (!ref.startsWith(String(c.prefix ?? "")) || ref.length > 1024) return fail(404, "not_found", "Not under this source");
        const res = await s3Client({ endpoint: String(c.endpoint), region: String(c.region ?? "auto"), bucket: String(c.bucket), pathStyle: c.pathStyle === true, ...secret }, { fetch: f }).get(ref);
        if (!res) return fail(404, "NoSuchKey", "Not found");
        return new Response(res.body, { headers: { "content-type": "application/octet-stream", ...(res.headers.get("content-length") ? { "content-length": res.headers.get("content-length")! } : {}) } });
      }
      const root = new URL(String(c.url));
      if (!ref.startsWith(root.pathname) || ref.includes("..")) return fail(404, "not_found", "Not under this source");
      const res = await f(`${root.origin}${ref}`, { method: "GET", redirect: "manual", headers: { authorization: basic(secret) } });
      if (res.status === 404) return fail(404, "NoSuchKey", "Not found");
      if (!res.ok) return fail(502, "source_failed", "The source didn't answer", { code: `DavStatus${res.status}` });
      return new Response(res.body, { headers: { "content-type": "application/octet-stream", ...(res.headers.get("content-length") ? { "content-length": res.headers.get("content-length")! } : {}) } });
    } catch (e) {
      return fail(502, "source_failed", "The source didn't answer", { code: codeOf(e) });
    }
  }
  return fail(404, "not_found", "Not found");
}
