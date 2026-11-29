// Library API keys (PV9, PV-49), for scripts, CI and upload clients (PicGo, ShareX, uPic). A key belongs to one
// library and acts as the member who made it, capped at a role: viewer, uploader or editor, never manager. Every
// request with a key is decided as that member, and then the cap, so a key stops working when its maker loses
// access, and can never do more than its cap (OWASP A01). Keys never reach member, storage, link or key routes.
//
// The key is `pvk_` + 256 random bits, shown once at creation; only a salted SHA-256 is stored (A02, A07). api-edge
// hashes the bearer and forwards just the hash; the edge's per-bearer rate limit applies to each key.

import { LIBRARY_ROLE_ACTIONS } from "@saas/policy-engine";
import type { LibraryRole } from "@saas/contracts/media";
import { LIBRARY_KEY_PREFIX_LEN, libraryKeyHash } from "@saas/contracts/library-keys";
import type { ApiKey, ApiKeyRole } from "@saas/db/media";
import { uuidToHex } from "@saas/db/ids";
import { audit, type Ctx } from "../ctx.js";
import { displayRole } from "../access.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { actorUuid, apiKeyPublicId } from "../ids.js";
import type { ActorContext } from "../router.js";
import { b64url } from "../shares/secrets.js";
import { loadAuthorized } from "./libraries.js";

export const API_KEY_ROLES: readonly ApiKeyRole[] = ["viewer", "uploader", "editor"];
/** Active keys per library. */
export const MAX_ACTIVE_KEYS = 25;
const MAX_EXPIRY_DAYS = 365;
const LABEL_MAX = 100;
/** last_used_at is written at most this often per key (one D1 write, not one per request). */
const TOUCH_EVERY_MS = 5 * 60_000;

export interface PublicApiKey {
  id: string;
  label: string;
  role: ApiKeyRole;
  prefix: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: "active" | "expired" | "revoked";
}

function statusOf(k: ApiKey, now: Date): PublicApiKey["status"] {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt <= now.toISOString()) return "expired";
  return "active";
}

/** created_by holds the maker's UUID; the actor id policy and membership know them by is `usr_<hex>`. */
const makerId = (k: ApiKey) => (/^[0-9a-f-]{36}$/.test(k.createdBy) ? `usr_${uuidToHex(k.createdBy as never)}` : k.createdBy);

function toPublic(k: ApiKey, now: Date): PublicApiKey {
  return {
    id: apiKeyPublicId(k.id),
    label: k.label,
    role: k.role,
    prefix: k.prefix,
    createdBy: makerId(k),
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    lastUsedAt: k.lastUsedAt,
    revokedAt: k.revokedAt,
    status: statusOf(k, now),
  };
}

/** True when everything `cap` allows, `role` allows too. */
export function capWithin(cap: ApiKeyRole, role: LibraryRole | null): boolean {
  if (!role) return false;
  const have = LIBRARY_ROLE_ACTIONS[role];
  for (const a of LIBRARY_ROLE_ACTIONS[cap]) if (!have.has(a)) return false;
  return true;
}

const noStore = (r: Response) => {
  r.headers.set("cache-control", "no-store");
  return r;
};

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = (await request.json()) as unknown;
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** POST …/api-keys { role, label?, expiresInDays? }: the secret is in this response and nowhere else. */
export async function handleCreateApiKey(ctx: Ctx, request: Request, orgId: string, libraryId: string): Promise<Response> {
  const b = await readJson(request);
  if (!b) return validationError(ctx.requestId, { body: ["Must be a JSON object"] });
  const fields: Record<string, string[]> = {};
  if (typeof b.role !== "string" || !(API_KEY_ROLES as readonly string[]).includes(b.role)) fields.role = ["Must be viewer, uploader or editor"];
  if (b.label !== undefined && (typeof b.label !== "string" || b.label.length > LABEL_MAX)) fields.label = [`At most ${LABEL_MAX} characters`];
  let expiresAt: Date | null = null;
  if (b.expiresInDays !== undefined && b.expiresInDays !== null) {
    const d = b.expiresInDays;
    if (typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= MAX_EXPIRY_DAYS) expiresAt = new Date(ctx.now().getTime() + d * 86400_000);
    else fields.expiresInDays = [`Must be whole days from 1 to ${MAX_EXPIRY_DAYS}, or null for no expiry`];
  }
  if (Object.keys(fields).length) return validationError(ctx.requestId, fields);
  const role = b.role as ApiKeyRole;

  const a = await loadAuthorized(ctx, orgId, libraryId, "library.read");
  if (!a.ok) return a.response;
  // Only people make keys (not service principals), and never one that can do more than they can.
  if (ctx.actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, ctx.requestId);
  if (!capWithin(role, displayRole(a.lib, a.facts))) {
    return errorResponse("forbidden_role", "A key can't do more than your own role in this library", 409, ctx.requestId);
  }
  const count = await ctx.repo.countActiveApiKeys(orgId, libraryId, ctx.now());
  if (!count.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  if (count.value >= MAX_ACTIVE_KEYS) {
    return errorResponse("too_many_keys", `A library can have at most ${MAX_ACTIVE_KEYS} active keys; revoke one first`, 409, ctx.requestId, { limit: MAX_ACTIVE_KEYS });
  }

  const secret = `pvk_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const created = await ctx.repo.createApiKey({
    orgId,
    libraryId,
    label: typeof b.label === "string" ? b.label.trim() : "",
    role,
    prefix: secret.slice(0, LIBRARY_KEY_PREFIX_LEN),
    keyHash: await libraryKeyHash(secret),
    createdBy: actorUuid(ctx.actor.subjectId),
    expiresAt,
    at: ctx.now(),
  });
  if (!created.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  const key = toPublic(created.value, ctx.now());
  await audit(ctx, a.lib, "library.api_key.created", `Created a ${role} API key for library "${a.lib.name}"`, { keyId: key.id, role, prefix: key.prefix });
  return noStore(successResponse({ apiKey: key, secret }, ctx.requestId, 201));
}

/** GET …/api-keys: managers see every key in the library; anyone else, their own. */
export async function handleListApiKeys(ctx: Ctx, orgId: string, libraryId: string): Promise<Response> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.read");
  if (!a.ok) return a.response;
  const r = await ctx.repo.listApiKeys(orgId, libraryId);
  if (!r.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  const manager = displayRole(a.lib, a.facts) === "manager";
  const now = ctx.now();
  const keys = r.value.filter((k) => manager || k.createdBy === actorUuid(ctx.actor.subjectId)).map((k) => toPublic(k, now));
  return noStore(successResponse({ apiKeys: keys, limit: MAX_ACTIVE_KEYS }, ctx.requestId));
}

/** DELETE …/api-keys/{key}: its maker or a manager. The next request with it gets 401. */
export async function handleRevokeApiKey(ctx: Ctx, orgId: string, libraryId: string, id: string): Promise<Response> {
  const a = await loadAuthorized(ctx, orgId, libraryId, "library.read");
  if (!a.ok) return a.response;
  const list = await ctx.repo.listApiKeys(orgId, libraryId);
  if (!list.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  const k = list.value.find((x) => x.id === id);
  const manager = displayRole(a.lib, a.facts) === "manager";
  if (!k || (!manager && k.createdBy !== actorUuid(ctx.actor.subjectId))) return errorResponse("not_found", "Not found", 404, ctx.requestId);
  const r = await ctx.repo.revokeApiKey(orgId, libraryId, id, actorUuid(ctx.actor.subjectId), ctx.now());
  if (!r.ok) return errorResponse("internal_error", "Service unavailable", 503, ctx.requestId);
  const key = toPublic(r.value, ctx.now());
  await audit(ctx, a.lib, "library.api_key.revoked", `Revoked an API key for library "${a.lib.name}"`, { keyId: key.id, prefix: key.prefix });
  return noStore(successResponse({ apiKey: key }, ctx.requestId));
}

/**
 * The actor for a request made with a key, from the hash api-edge forwarded: the key's maker, carrying the key's
 * library and cap. Null for an unknown, revoked or expired key.
 */
export async function keyActor(ctx: Ctx, keyHash: string): Promise<ActorContext | null> {
  if (!/^[0-9a-f]{64}$/.test(keyHash)) return null;
  const r = await ctx.repo.getApiKeyByHash(keyHash);
  if (!r.ok) {
    if (r.error.kind !== "not_found") throw new Error("api_key_lookup_failed");
    return null;
  }
  const k = r.value;
  const now = ctx.now();
  if (statusOf(k, now) !== "active") return null;
  if (!k.lastUsedAt || now.getTime() - Date.parse(k.lastUsedAt) > TOUCH_EVERY_MS) await ctx.repo.touchApiKey(k.id, now);
  return { subjectId: makerId(k), subjectType: "user", email: "", key: { id: k.id, orgId: k.orgId, libraryId: k.libraryId, role: k.role } };
}
