// File events for webhooks (PV9, PV-58): file.uploaded, file.updated, file.deleted, file.restored and file.flagged go
// to the platform's event log, where the webhooks worker fans them out to each org's subscribed endpoints (signed
// with HMAC-SHA256). They're events only, not audit entries: one upload isn't an administrative act.
//
// The payload names the file (id, path, name, size, type, SHA-256, visibility, status) and never carries its bytes,
// a public or signed URL, EXIF, or anything from the safety pipeline beyond the hold reason's code. Writes are best
// effort: a failure is logged by request id and never fails the action.

import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository, type EventsRepository } from "@saas/db/events";
import type { Ctx } from "./ctx.js";
import type { Env } from "./env.js";
import type { FileRow } from "./index-do/core.js";
import { filePublicId, libraryPublicId, orgPublicId, projectPublicId } from "./ids.js";

export const FILE_EVENT_TYPES = ["file.uploaded", "file.updated", "file.deleted", "file.restored", "file.flagged"] as const;
export type FileEventType = (typeof FILE_EVENT_TYPES)[number];

interface LibLike {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
}

export function fileEventPayload(lib: LibLike, f: FileRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    orgId: orgPublicId(lib.orgId),
    projectId: projectPublicId(lib.projectId),
    libraryId: libraryPublicId(lib.id),
    libraryName: lib.name,
    file: { id: filePublicId(f.id), path: f.path, name: f.name, folder: f.folder, size: f.size, mime: f.mime, sha256: f.blob_sha256, visibility: f.visibility, status: f.status, version: f.version },
    ...extra,
  };
}

export async function appendFileEvent(
  events: EventsRepository,
  e: { type: FileEventType; lib: LibLike; file: FileRow; actorType: string; actorId: string; requestId: string; at: Date; extra?: Record<string, unknown> },
): Promise<void> {
  try {
    const r = await events.appendEvent({
      id: crypto.randomUUID(),
      type: e.type,
      version: 1,
      source: "media-worker",
      occurredAt: e.at,
      actorType: e.actorType,
      actorId: e.actorId,
      orgId: e.lib.orgId,
      projectId: e.lib.projectId,
      subjectKind: "file",
      subjectId: e.file.id,
      subjectName: e.file.name,
      requestId: e.requestId,
      payload: fileEventPayload(e.lib, e.file, e.extra),
    });
    if (!r.ok) console.error(JSON.stringify({ level: "error", msg: "file_event_failed", type: e.type, requestId: e.requestId }));
  } catch {
    console.error(JSON.stringify({ level: "error", msg: "file_event_failed", type: e.type, requestId: e.requestId }));
  }
}

/** From a request handler: the actor is the caller (a key's maker for library keys). */
export function fileEvent(ctx: Ctx, lib: LibLike, type: FileEventType, file: FileRow, extra?: Record<string, unknown>): Promise<void> {
  return appendFileEvent(ctx.events, { type, lib, file, actorType: ctx.actor.subjectType, actorId: ctx.actor.subjectId, requestId: ctx.requestId, at: ctx.now(), ...(extra ? { extra } : {}) });
}

/** Outside a request (pipeline, upload links). */
export function eventsFor(env: Env): EventsRepository | null {
  return env.PLATFORM_DB ? createEventsRepository(createSqlExecutor(env.PLATFORM_DB)) : null;
}
