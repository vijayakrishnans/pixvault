// An org's media limits (PV11, PV-65), from the most specific source that sets each one:
//   1. media_org_limits: a per-org override set by an operator (raised limits for a customer, say);
//   2. billing_entitlements: what billing-worker materialised for the org's plan (or a billing override);
//   3. MEDIA_PLAN_LIMITS for the org's plan code;
//   4. the free plan.
// null means unlimited. A read failure falls back to the free plan's limits, the safer side.

import { MEDIA_ENTITLEMENTS, MEDIA_PLAN_LIMITS } from "@saas/contracts/media";
import type { MediaRepository } from "@saas/db/media";

export interface MediaLimits {
  plan: { code: string; name: string };
  storageBytesLimit: number | null;
  uploadsPerMonthLimit: number | null;
  maxFileBytes: number;
  byoStorage: boolean;
}

export async function resolveMediaLimits(repo: MediaRepository, orgId: string): Promise<MediaLimits | null> {
  const [o, plan] = await Promise.all([repo.getLimitOverrides(orgId), repo.getMediaPlan(orgId)]);
  if (!o.ok) return null;
  const code = plan.ok && plan.value.planCode && MEDIA_PLAN_LIMITS[plan.value.planCode] ? plan.value.planCode : "free";
  const base = MEDIA_PLAN_LIMITS[code]!;
  const ent = plan.ok ? plan.value.entitlements : {};
  const quantity = (key: string, fallback: number | null): number | null => {
    const e = ent[key];
    if (!e) return fallback;
    return e.enabled ? e.limit : 0;
  };
  return {
    plan: { code, name: plan.ok && plan.value.planName ? plan.value.planName : code === "free" ? "Free" : code },
    storageBytesLimit: o.value?.storageBytesLimit ?? quantity(MEDIA_ENTITLEMENTS.storageBytesLimit, base.storageBytesLimit),
    uploadsPerMonthLimit: o.value?.uploadsPerMonthLimit ?? quantity(MEDIA_ENTITLEMENTS.uploadsPerMonthLimit, base.uploadsPerMonthLimit),
    maxFileBytes: o.value?.maxFileBytes ?? quantity(MEDIA_ENTITLEMENTS.maxFileBytes, base.maxFileBytes) ?? Number.MAX_SAFE_INTEGER,
    byoStorage: ent[MEDIA_ENTITLEMENTS.byoStorage] ? ent[MEDIA_ENTITLEMENTS.byoStorage]!.enabled : base.byoStorage,
  };
}

/** True when `used + adding` stays within `limit` (null = unlimited). */
export const within = (used: number, adding: number, limit: number | null) => limit === null || used + adding <= limit;
