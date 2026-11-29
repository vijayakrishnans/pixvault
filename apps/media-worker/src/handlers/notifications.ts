// In-app notifications (PV-51): mentions, a new role in a library, and files arriving through your upload links,
// shown in the app whether or not email is delivered. Each person reads only their own (OWASP A01), and only for
// libraries they can still read: a notification about a library someone has left is hidden, not shown with its
// file names. Rows hold display text only; they're pruned after 90 days.

import type { MediaNotification, NotificationInput } from "@saas/db/media";
import { uuidFromPublicId } from "@saas/db/ids";
import { authorizeOnLibrary, loadFacts } from "../access.js";
import type { Ctx } from "../ctx.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { filePublicId, libraryPublicId, notificationPublicId, orgPublicId, parseNotificationPublicId } from "../ids.js";
import { logError } from "../log.js";

export const NOTIFICATION_DAYS = 90;
const PAGE = 30;
/** How far back unread notifications are counted for the badge. */
const SCAN = 100;

export interface PublicNotification {
  id: string;
  kind: MediaNotification["kind"];
  orgId: string;
  libraryId: string;
  fileId: string | null;
  actorId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
  read: boolean;
}

function toPublic(n: MediaNotification): PublicNotification {
  return {
    id: notificationPublicId(n.id),
    kind: n.kind,
    orgId: orgPublicId(n.orgId),
    libraryId: libraryPublicId(n.libraryId),
    fileId: n.fileId ? filePublicId(n.fileId) : null,
    actorId: n.actor && /^[0-9a-f-]{36}$/.test(n.actor) ? `usr_${n.actor.replace(/-/g, "")}` : n.actor,
    data: n.data,
    createdAt: n.createdAt,
    read: n.readAt !== null,
  };
}

/** Write notifications, best effort: a failure is logged and never fails the action that caused it. */
export async function notify(ctx: Pick<Ctx, "repo" | "requestId">, inputs: NotificationInput[]): Promise<void> {
  if (!inputs.length) return;
  const r = await ctx.repo.addNotifications(inputs);
  if (!r.ok) logError(ctx.requestId, "notify", r.error.kind);
}

/** The recipient as stored: the UUID of `usr_…`. */
export const recipientOf = (subjectId: string) => uuidFromPublicId(subjectId) ?? subjectId;

/** Keep only notifications for libraries the caller can still read. */
async function visible(ctx: Ctx, rows: MediaNotification[]): Promise<MediaNotification[]> {
  const libs = new Map<string, boolean>();
  const facts = new Map<string, Awaited<ReturnType<typeof loadFacts>>>();
  for (const n of rows) {
    const k = `${n.orgId}/${n.libraryId}`;
    if (libs.has(k)) continue;
    let f = facts.get(n.orgId);
    if (!f) {
      f = await loadFacts(ctx.env, ctx.repo, ctx.actor, n.orgId, ctx.requestId);
      facts.set(n.orgId, f);
    }
    const lib = await ctx.repo.getLibrary(n.orgId, n.libraryId);
    libs.set(k, f.ok && lib.ok && lib.value.status === "active" && (await authorizeOnLibrary(ctx.env, ctx.actor, "library.read", lib.value, f.facts, ctx.requestId)));
  }
  return rows.filter((n) => libs.get(`${n.orgId}/${n.libraryId}`));
}

/** GET /v1/media/notifications?before=<iso> → { notifications, unread, cursor } */
export async function handleListNotifications(ctx: Ctx, url: URL): Promise<Response> {
  if (ctx.actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, ctx.requestId);
  const before = url.searchParams.get("before");
  if (before !== null && Number.isNaN(Date.parse(before))) return validationError(ctx.requestId, { before: ["Must be a timestamp"] });
  const me = recipientOf(ctx.actor.subjectId);
  const since = new Date(ctx.now().getTime() - NOTIFICATION_DAYS * 86400_000);
  const r = await ctx.repo.listNotifications(me, since, before, SCAN);
  if (!r.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  const shown = await visible(ctx, r.value);
  const page = shown.slice(0, PAGE);
  // The badge counts unread among the most recent notifications (the first page of a fresh list).
  const unread = before === null ? shown.filter((n) => n.readAt === null).length : null;
  const cursor = r.value.length === SCAN || shown.length > PAGE ? (page[page.length - 1]?.createdAt ?? null) : null;
  return successResponse({ notifications: page.map(toPublic), unread, cursor }, ctx.requestId);
}

/** POST /v1/media/notifications/read { ids: [ntf_…] } | { all: true }. Also prunes the caller's old rows. */
export async function handleReadNotifications(ctx: Ctx, request: Request): Promise<Response> {
  if (ctx.actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, ctx.requestId);
  let b: Record<string, unknown> | null = null;
  try {
    const v = (await request.json()) as unknown;
    b = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    b = null;
  }
  const all = b?.all === true;
  const raw = b?.ids;
  if (!b || (!all && (!Array.isArray(raw) || raw.length < 1 || raw.length > 100 || raw.some((x) => typeof x !== "string")))) {
    return validationError(ctx.requestId, { ids: ["Give 1 to 100 notification ids, or all: true"] });
  }
  const ids = all ? null : (raw as string[]).map((x) => parseNotificationPublicId(x)).filter((x): x is NonNullable<typeof x> => !!x);
  const me = recipientOf(ctx.actor.subjectId);
  const r = await ctx.repo.markNotificationsRead(me, ids, ctx.now());
  if (!r.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  await ctx.repo.pruneNotifications(me, new Date(ctx.now().getTime() - NOTIFICATION_DAYS * 86400_000));
  return successResponse({ marked: r.value }, ctx.requestId);
}

