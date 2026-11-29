// Import sources (PV10). Each source turns into a list of items; the runner downloads each item and brings it in
// through the app's own upload path. Sources are only ever read: every request a source makes is a GET (asserted by
// the tests against a recording fake), so an import can never change or delete anything at the source.

import { compatBaseName, compatFolder } from "../handlers/compat.js";

export interface ImportItem {
  /** The source's own id for the file (shown in the report). */
  ref: string;
  name: string;
  folder: string;
  tags: string[];
  mime: string;
  size: number | null;
  private: boolean;
  /** Where the old host kept the bytes (PV-64), for when its site doesn't serve them. References only, no tokens. */
  channel?: { kind: "telegram"; fileId: string } | { kind: "discord"; channelId: string; messageId: string } | { kind: "hf"; repo: string; path: string };
}

export const MAX_IMPORT_ITEMS = 20_000;

const BLOCKED_HOST = /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$|\.home$|\.corp$|^metadata(\.|$)|^instance-data(\.|$))/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * A source's address as an https origin with a public host name (OWASP A10): never an IP literal, a local or internal
 * name, credentials, or an odd port. Requests are then made with redirects off. `allowTest` (tests only) admits
 * http and local hosts.
 */
export function publicOrigin(raw: unknown, allowTest = false): string | null {
  try {
    const u = new URL(String(raw ?? ""));
    const host = u.hostname.toLowerCase();
    const isIp = IPV4.test(host) || host.startsWith("[") || host.includes(":");
    if (!(u.protocol === "https:" || (allowTest && u.protocol === "http:"))) return null;
    if (u.username || u.password) return null;
    if (!allowTest && (isIp || BLOCKED_HOST.test(host) || !host.includes("."))) return null;
    if (!allowTest && u.port && u.port !== "443") return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/**
 * An ImgBed backup file (Settings → Backup in ImgBed: `{ timestamp, version, data: { fileCount, files: { <id>:
 * { metadata, value } }, settings } }`, adapted from functions/api/manage/batch at 611153e, MIT). Only metadata is in
 * the file; the bytes are read from the instance's /file/<id>. Settings are ignored. Files on the External channel
 * (links to elsewhere) have no bytes to bring and are skipped; blocked ("Block") files come in private.
 */
export function parseImgbedBackup(raw: unknown): { ok: true; items: ImportItem[]; skipped: { item: string; reason: string }[] } | { ok: false; error: string } {
  const files = (raw as { data?: { files?: unknown } } | null)?.data?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) return { ok: false, error: "Not an ImgBed backup: expected data.files" };
  const items: ImportItem[] = [];
  const skipped: { item: string; reason: string }[] = [];
  for (const [id, entry] of Object.entries(files as Record<string, unknown>)) {
    if (items.length >= MAX_IMPORT_ITEMS) return { ok: false, error: `At most ${MAX_IMPORT_ITEMS} files per import` };
    if (typeof id !== "string" || !id || id.length > 1024 || id.startsWith("manage@") || id.startsWith("chunk_")) continue;
    const m = ((entry as { metadata?: Record<string, unknown> } | null)?.metadata ?? {}) as Record<string, unknown>;
    if (m.Channel === "External") {
      skipped.push({ item: id, reason: "external_link" });
      continue;
    }
    const dir = typeof m.Directory === "string" && m.Directory ? m.Directory : id.split("/").slice(0, -1).join("/");
    const name = compatBaseName(typeof m.FileName === "string" && m.FileName ? m.FileName : id);
    const mime = typeof m.FileType === "string" && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(m.FileType) ? m.FileType.toLowerCase() : "application/octet-stream";
    const size = typeof m.FileSizeBytes === "number" ? m.FileSizeBytes : typeof m.FileSize === "string" || typeof m.FileSize === "number" ? Math.round(Number(m.FileSize) * 1024 * 1024) || null : null;
    if (m.IsChunked === true) {
      skipped.push({ item: id, reason: "chunked" });
      continue;
    }
    const tags = Array.isArray(m.Tags) ? (m.Tags as unknown[]).filter((t): t is string => typeof t === "string").slice(0, 30) : [];
    const channel = channelOf(m);
    items.push({ ref: id, name, folder: compatFolder(dir), tags, mime, size, private: m.ListType === "Block", ...(channel ? { channel } : {}) });
  }
  return { ok: true, items, skipped };
}

/** A file's channel reference from its backup metadata (the tokens were never in the backup). */
function channelOf(m: Record<string, unknown>): ImportItem["channel"] | undefined {
  const str = (k: string) => (typeof m[k] === "string" && m[k] ? (m[k] as string) : null);
  const ch = String(m.Channel ?? "");
  if ((ch === "TelegramNew" || ch === "Telegram") && str("TgFileId")) return { kind: "telegram", fileId: str("TgFileId")! };
  if (ch === "Discord" && str("DiscordChannelId") && str("DiscordMessageId")) return { kind: "discord", channelId: str("DiscordChannelId")!, messageId: str("DiscordMessageId")! };
  if (ch === "HuggingFace" && str("HfRepo") && str("HfFilePath")) return { kind: "hf", repo: str("HfRepo")!, path: str("HfFilePath")! };
  return undefined;
}

/** Where an ImgBed instance serves a file. */
export function imgbedFileUrl(origin: string, id: string): string {
  return `${origin}/file/${id.split("/").map(encodeURIComponent).join("/")}`;
}
