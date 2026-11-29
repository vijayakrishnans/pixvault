import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "../../../apps/media-web/src/api/client.js";

// wordsFor lives in NotificationBell.vue's script block; pull it out so it runs without a Vue toolchain.
const sfc = readFileSync(new URL("../../../apps/media-web/src/components/NotificationBell.vue", import.meta.url), "utf8");
const src = sfc.match(/export function wordsFor\(n\) \{[\s\S]*?\n\}/)[0].replace("export ", "");
const wordsFor = new Function(`${src}; return wordsFor;`)();

test("each kind of notification has its words and values", () => {
  assert.deepEqual(wordsFor({ kind: "comment_mention", data: { actorName: "a@x.test", fileName: "f.png", libraryName: "Brand" } }), ["notifications.comment_mention", { actor: "a@x.test", file: "f.png", library: "Brand" }]);
  assert.deepEqual(wordsFor({ kind: "library_role", data: { role: "editor", libraryName: "Brand" } }), ["notifications.library_role", { actor: null, role: "editor", library: "Brand" }]);
  assert.deepEqual(wordsFor({ kind: "upload_received", data: { count: 3, linkLabel: "", libraryName: "Brand" } }), ["notifications.upload_received", { count: 3, link: null, library: "Brand" }]);
});

test("every notification string exists in both languages with the same placeholders", () => {
  const keys = ["title", "open", "empty", "markAll", "more", "comment_mention", "library_role", "upload_received", "someone", "yourLink", "review"];
  const en = JSON.parse(readFileSync(new URL("../../../apps/media-web/src/locales/en.json", import.meta.url), "utf8")).notifications;
  const zh = JSON.parse(readFileSync(new URL("../../../apps/media-web/src/locales/zh-CN.json", import.meta.url), "utf8")).notifications;
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const k of keys) {
    assert.ok(en[k] && zh[k], k);
    assert.equal(ph(en[k]), ph(zh[k]), `placeholders of ${k}`);
  }
});

test("the client reads and marks the caller's own notifications", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const c = createClient({ base: "https://edge", fetchImpl, token: () => "tok" });
  await c.notifications.list();
  await c.notifications.list("2026-11-29T00:00:00.000Z");
  await c.notifications.read(["ntf_1"]);
  await c.notifications.read("all");
  assert.deepEqual(calls.map((x) => `${x.init.method} ${x.url}`), [
    "GET https://edge/v1/media/notifications",
    "GET https://edge/v1/media/notifications?before=2026-11-29T00%3A00%3A00.000Z",
    "POST https://edge/v1/media/notifications/read",
    "POST https://edge/v1/media/notifications/read",
  ]);
  assert.deepEqual(JSON.parse(calls[2].init.body), { ids: ["ntf_1"] });
  assert.deepEqual(JSON.parse(calls[3].init.body), { all: true });
});
