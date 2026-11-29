// PV-68: rotating the key that seals stored credentials (G96). Seal under k1; add k2 as the next key (new seals use
// it, both open); re-seal everything; promote k2 to current with k1 gone; everything still opens and k1 opens nothing.

import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { D1ApiAdapter } from "@saas/db/runner";
import type { D1Binding } from "@saas/db/d1";
import { aadFor, kidOf, open, parseKek, parseKeyring, sealWith } from "@storage-worker/envelope";
import { sourceAad } from "@storage-worker/sources";
import { reseal } from "@storage-worker/index";

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const st of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(st);
  }
  return db;
}
function d1Over(db: DatabaseSync): D1Database {
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const st = {
        bind(...v: unknown[]) {
          bound = v;
          return st;
        },
        all<T>() {
          return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
        },
      };
      return st;
    },
  } as unknown as D1Binding as unknown as D1Database;
}

const ORG = "11111111-1111-4111-8111-111111111111";
const LIB = "22222222-2222-4222-8222-222222222222";
const K1 = "1".repeat(64);
const K2 = "2".repeat(64);
const secret = (n: number) => ({ accessKeyId: `AKIA${n}EXAMPLE`, secretAccessKey: `secret-${n}-value` });

describe("rotating the credential key", () => {
  it("next key seals, both open; re-seal moves every value; after promotion the old key opens nothing", async () => {
    const db = migrated();
    const d1 = d1Over(db);
    const v1 = parseKeyring({ STORAGE_KEK: K1 })!;
    expect(v1.current.id).toBe("k1");
    // three BYO backends and two import sources sealed under k1
    for (let i = 0; i < 3; i++) {
      const id = `b${i}`;
      db.prepare(`INSERT INTO media_storage_backends (id, org_id, library_id, kind, prefix, status, credential_ref, created_at, updated_at) VALUES (?, ?, ?, 's3-compatible', 'p/', 'active', ?, 'now', 'now')`).run(id, ORG, LIB, await sealWith(v1, secret(i), aadFor(ORG, LIB, id)));
    }
    for (let i = 0; i < 2; i++) {
      const id = `s${i}`;
      db.prepare(`INSERT INTO media_import_sources (id, org_id, library_id, kind, config_json, credential_ref, created_by, created_at) VALUES (?, ?, ?, 's3', '{}', ?, 'u', 'now')`).run(id, ORG, LIB, await sealWith(v1, secret(10 + i), sourceAad(ORG, LIB, id)));
    }
    // a forgotten source has no credential and is left alone
    db.prepare(`INSERT INTO media_import_sources (id, org_id, library_id, kind, config_json, credential_ref, created_by, created_at) VALUES ('gone', ?, ?, 'webdav', '{}', NULL, 'u', 'now')`).run(ORG, LIB);

    // rotation starts: k2 is the next key
    const rotating = parseKeyring({ STORAGE_KEK: K1, STORAGE_KEK_NEXT: K2, STORAGE_KEK_NEXT_ID: "k2" })!;
    expect(rotating.next?.id).toBe("k2");
    const fresh = await sealWith(rotating, secret(99), aadFor(ORG, LIB, "new"));
    expect(kidOf(fresh)).toBe("k2");
    const ref0 = (db.prepare(`SELECT credential_ref FROM media_storage_backends WHERE id = 'b0'`).get() as { credential_ref: string }).credential_ref;
    expect(await open(rotating, ref0, aadFor(ORG, LIB, "b0"))).toEqual(secret(0));

    // re-seal in batches of two until nothing remains
    let r = await reseal(d1, rotating, 2);
    expect(r).toMatchObject({ sealingKid: "k2", unreadable: 0 });
    let rounds = 1;
    while (r.remaining > 0 && rounds < 10) {
      r = await reseal(d1, rotating, 2);
      rounds++;
    }
    expect(r.remaining).toBe(0);
    const all = [...(db.prepare(`SELECT credential_ref FROM media_storage_backends`).all() as { credential_ref: string }[]), ...(db.prepare(`SELECT credential_ref FROM media_import_sources WHERE credential_ref IS NOT NULL`).all() as { credential_ref: string }[])];
    expect(all).toHaveLength(5);
    expect(all.every((x) => kidOf(x.credential_ref) === "k2")).toBe(true);
    expect((db.prepare(`SELECT credential_ref FROM media_import_sources WHERE id = 'gone'`).get() as { credential_ref: null }).credential_ref).toBeNull();

    // promotion: k2 is the current key, k1 is gone
    const promoted = parseKeyring({ STORAGE_KEK: K2, STORAGE_KEK_ID: "k2" })!;
    for (let i = 0; i < 3; i++) {
      const ref = (db.prepare(`SELECT credential_ref FROM media_storage_backends WHERE id = ?`).get(`b${i}`) as { credential_ref: string }).credential_ref;
      expect(await open(promoted, ref, aadFor(ORG, LIB, `b${i}`))).toEqual(secret(i));
      expect(await open(parseKek(K1)!, ref, aadFor(ORG, LIB, `b${i}`))).toBeNull();
    }
    const src = (db.prepare(`SELECT credential_ref FROM media_import_sources WHERE id = 's1'`).get() as { credential_ref: string }).credential_ref;
    expect(await open(promoted, src, sourceAad(ORG, LIB, "s1"))).toEqual(secret(11));
    // nothing left to do
    expect(await reseal(d1, promoted, 100)).toMatchObject({ resealed: 0, remaining: 0 });
  });

  it("a value no key opens is counted, not touched; a bad next key is ignored", async () => {
    const db = migrated();
    const stray = await sealWith(parseKeyring({ STORAGE_KEK: "9".repeat(64), STORAGE_KEK_ID: "k9" })!, secret(1), aadFor(ORG, LIB, "x"));
    db.prepare(`INSERT INTO media_storage_backends (id, org_id, library_id, kind, prefix, status, credential_ref, created_at, updated_at) VALUES ('x', ?, ?, 's3-compatible', 'p/', 'active', ?, 'now', 'now')`).run(ORG, LIB, stray);
    const r = await reseal(d1Over(db), parseKeyring({ STORAGE_KEK: K1 })!, 100);
    expect(r).toMatchObject({ resealed: 0, unreadable: 1, remaining: 1 });
    expect((db.prepare(`SELECT credential_ref FROM media_storage_backends`).get() as { credential_ref: string }).credential_ref).toBe(stray);
    expect(parseKeyring({ STORAGE_KEK: K1, STORAGE_KEK_NEXT: "short", STORAGE_KEK_NEXT_ID: "k2" })!.next).toBeUndefined();
    expect(parseKeyring({ STORAGE_KEK: K1, STORAGE_KEK_NEXT: K2, STORAGE_KEK_NEXT_ID: "k1" })!.next).toBeUndefined(); // same id as current
    expect(parseKeyring({})).toBeNull();
  });
});
