import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "../../../apps/media-web/src/api/client.js";

test("the admin client calls the operator routes", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const c = createClient({ base: "https://edge", fetchImpl, token: () => "tok" });
  await c.admin.cases("actioned");
  await c.admin.decide("abc_1", "takedown", "csam report");
  await c.admin.file("org_1", "lib_1", "fil_1", "reinstate", "mistake");
  await c.admin.file("org_1", "lib_1", "fil_1", "reprocess");
  await c.admin.failures();
  await c.admin.suspend("org_1", true, "spam");
  const A = "https://edge/v1/media/admin";
  assert.deepEqual(calls.map((x) => `${x.init.method} ${x.url}`), [
    `GET ${A}/abuse-cases?status=actioned`,
    `POST ${A}/abuse-cases/abc_1/takedown`,
    `POST ${A}/organizations/org_1/libraries/lib_1/files/fil_1/reinstate`,
    `POST ${A}/organizations/org_1/libraries/lib_1/files/fil_1/reprocess`,
    `GET ${A}/pipeline-failures?status=open`,
    `POST ${A}/organizations/org_1/suspend`,
  ]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { note: "csam report" });
  assert.deepEqual(JSON.parse(calls[5].init.body), { reason: "spam" });
});

test("admin strings exist in both languages, and the page isn't in the menu", () => {
  const read = (l) => JSON.parse(readFileSync(new URL(`../../../apps/media-web/src/locales/${l}.json`, import.meta.url), "utf8"));
  const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const zh = Object.fromEntries(flat(read("zh-CN").admin));
  for (const [k] of flat(read("en").admin)) assert.ok(zh[k], k);
  const shell = readFileSync(new URL("../../../apps/media-web/src/components/AppShell.vue", import.meta.url), "utf8");
  assert.ok(!shell.includes("/admin") && !shell.includes("'admin'"));
});
