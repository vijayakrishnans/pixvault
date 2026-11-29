// PV-68: the operator's credential re-seal, through media-worker to the real storage-worker handler.

import { clearRowCache, handle as storageHandle, type Env as StorageEnv } from "@storage-worker/index";
import { World } from "./harness.js";

describe("re-sealing stored credentials", () => {
  it("is operators-only and reports storage-worker's counts", async () => {
    const w = new World();
    const operator = w.newUser("operator");
    const sw: StorageEnv = { ENVIRONMENT: "test", PLATFORM_DB: w.env.PLATFORM_DB!, STORAGE_KEK: "1".repeat(64), STORAGE_KEK_NEXT: "2".repeat(64), STORAGE_KEK_NEXT_ID: "k2" };
    clearRowCache();
    w.env.STORAGE_WORKER = { fetch: (i: RequestInfo | URL, init?: RequestInit) => storageHandle(new Request(String(i), init), sw) } as unknown as Fetcher;
    expect((await w.call(operator, "POST", "/v1/media/admin/storage/reseal")).status).toBe(404);
    w.db.prepare(`INSERT INTO platform_media_operators (subject_id) VALUES (?)`).run(operator.id);
    const r = await w.call(operator, "POST", "/v1/media/admin/storage/reseal");
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ sealingKid: "k2", resealed: 0, unreadable: 0, remaining: 0 });
  });
});
