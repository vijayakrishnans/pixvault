// PV11 (PV-65): media limits from billing plans. An org's limits come from its media_org_limits override, else its
// materialised billing entitlement, else its plan's defaults, else free; bring-your-own storage is a plan feature.

import { randomBytes } from "node:crypto";
import { MEDIA_PLAN_LIMITS } from "@saas/contracts/media";
import { PLAN_CATALOG } from "@billing-worker/plan-catalog";
import { FakeDigestStream, World, sha256hex, type User } from "./harness.js";

beforeAll(() => {
  (globalThis as unknown as { crypto: { DigestStream?: unknown } }).crypto.DigestStream = FakeDigestStream;
});

describe("media plans and quotas", () => {
  let w: World;
  let A: { id: string; pub: string };
  let owner: User;
  let base: string;

  beforeEach(async () => {
    w = new World();
    w.now = new Date();
    A = w.newOrg();
    owner = w.newUser("owner");
    w.grant(A, owner, "owner");
    const lib = (await w.call(owner, "POST", `/v1/organizations/${A.pub}/libraries`, { name: "Plans" })).json.data.library;
    base = `/v1/organizations/${A.pub}/libraries/${lib.id}`;
  });

  const usage = async () => (await w.call(owner, "GET", `/v1/organizations/${A.pub}/media-usage`)).json.data;
  const subscribe = (code: string, cents: number, status = "active") => {
    w.db.prepare(`INSERT INTO billing_plans (id, code, name, price_amount_cents) VALUES (?, ?, ?, ?)`).run(`pln_${code}`, code, code[0]!.toUpperCase() + code.slice(1), cents);
    w.db.prepare(`INSERT INTO billing_subscriptions (id, org_id, billing_customer_id, plan_id, status) VALUES (?, ?, 'cus_1', ?, ?)`).run(`sub_${code}`, A.id, `pln_${code}`, status);
  };
  const entitle = (key: string, enabled: boolean, limit: number | null) =>
    w.db.prepare(`INSERT INTO billing_entitlements (id, org_id, entitlement_key, value_type, enabled, limit_value, source) VALUES (?, ?, ?, 'quantity', ?, ?, 'plan')`).run(crypto.randomUUID(), A.id, key, enabled ? 1 : 0, limit);

  it("billing's catalog and the media defaults agree", () => {
    for (const plan of PLAN_CATALOG) {
      const m = MEDIA_PLAN_LIMITS[plan.code]!;
      const e = Object.fromEntries(plan.entitlements.map((x) => [x.entitlementKey, x]));
      expect([plan.code, e["limit.media_storage_bytes"]?.limitValue, e["limit.media_uploads_month"]?.limitValue, e["limit.media_file_bytes"]?.limitValue, e["feature.byo_storage"]?.enabled]).toEqual([plan.code, m.storageBytesLimit, m.uploadsPerMonthLimit, m.maxFileBytes, m.byoStorage]);
    }
  });

  it("free by default; a paid plan raises the limits; trialing counts; a canceled plan doesn't", async () => {
    expect((await usage()).plan).toMatchObject({ code: "free", byoStorage: true });
    expect((await usage()).usage.storageBytesLimit).toBe(MEDIA_PLAN_LIMITS.free!.storageBytesLimit);
    subscribe("pro", 2000, "canceled");
    expect((await usage()).plan.code).toBe("free");
    w.db.prepare(`UPDATE billing_subscriptions SET status = 'trialing'`).run();
    const u = await usage();
    expect(u.plan).toMatchObject({ code: "pro", name: "Pro" });
    expect(u.usage).toMatchObject({ storageBytesLimit: MEDIA_PLAN_LIMITS.pro!.storageBytesLimit, uploadsPerMonthLimit: 20000, maxFileBytes: MEDIA_PLAN_LIMITS.pro!.maxFileBytes });
    expect(u.usage.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("a materialised entitlement beats the plan default, and an operator override beats both", async () => {
    subscribe("pro", 2000);
    entitle("limit.media_uploads_month", true, 123);
    entitle("limit.media_storage_bytes", true, null); // unlimited
    let u = await usage();
    expect(u.usage.uploadsPerMonthLimit).toBe(123);
    expect(u.usage.storageBytesLimit).toBeNull();
    w.db.prepare(`INSERT INTO media_org_limits (org_id, uploads_per_month_limit) VALUES (?, 7)`).run(A.id);
    u = await usage();
    expect(u.usage.uploadsPerMonthLimit).toBe(7);
  });

  it("uploads stop at the plan's monthly count", async () => {
    entitle("limit.media_uploads_month", true, 1);
    const up = async (n: string) => {
      const b = randomBytes(10);
      return w.call(owner, "POST", `${base}/uploads`, { name: n, size: b.length, sha256: sha256hex(b) });
    };
    expect((await up("a.bin")).status).toBe(201);
    // one upload already counted this month
    w.db.prepare(`INSERT INTO media_usage (org_id, period, uploads, storage_bytes) VALUES (?, ?, 1, 0) ON CONFLICT(org_id, period) DO UPDATE SET uploads = 1`).run(A.id, w.now.toISOString().slice(0, 7));
    const second = await up("b.bin");
    expect(second.status).toBe(412);
    expect(second.json.error.details).toMatchObject({ reason: "uploads", limit: 1 });
  });

  it("bring-your-own storage follows the plan's feature; moving back to managed storage is always allowed", async () => {
    entitle("feature.byo_storage", false, null);
    const bucket = { endpoint: "https://s3.example.com", bucket: "b-bucket", accessKeyId: "AKIA1234", secretAccessKey: "secret-1234" };
    const attach = await w.call(owner, "POST", `${base}/storage`, bucket);
    expect(attach.status).toBe(402);
    expect(attach.json.error).toMatchObject({ code: "plan_required", details: { feature: "byo_storage" } });
    expect((await w.call(owner, "POST", `${base}/storage/migrations`, { target: "bucket", ...bucket })).status).toBe(402);
    expect((await w.call(owner, "POST", `${base}/storage/migrations`, { target: "managed" })).json.error.code).not.toBe("plan_required"); // never a plan refusal
    expect((await usage()).plan.byoStorage).toBe(false);
  });
});
