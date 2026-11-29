import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "../../../apps/media-web/src/api/client.js";

// The pure helpers live in ImportSettings.vue's script block; pull them out so they run without a Vue toolchain.
const sfc = readFileSync(new URL("../../../apps/media-web/src/components/ImportSettings.vue", import.meta.url), "utf8");
const grab = (name) => new Function(`${sfc.match(new RegExp(`export function ${name}\\(([^)]*)\\) \\{[\\s\\S]*?\\n\\}`))[0].replace("export ", "")}; return ${name};`)();
const backupFileCount = grab("backupFileCount");
const importProgress = grab("importProgress");

test("counts the files an ImgBed backup lists, ignoring settings and chunk keys", () => {
  assert.equal(backupFileCount({ data: { files: { "a.png": {}, "b/c.png": {}, "manage@x": {}, chunk_1: {} } } }), 2);
  assert.equal(backupFileCount({ data: { files: [] } }), null);
  assert.equal(backupFileCount({ nope: 1 }), null);
  assert.equal(backupFileCount(null), null);
});

test("progress counts every outcome against the total", () => {
  assert.equal(importProgress({ total: 10, imported: 3, deduplicated: 1, skipped: 1, failed: 0 }), 50);
  assert.equal(importProgress({ total: 0 }), 0);
  assert.equal(importProgress({ total: 3, imported: 3, deduplicated: 1, skipped: 0, failed: 0 }), 100);
});

test("every import string exists in both languages with the same placeholders", () => {
  const read = (l) => JSON.parse(readFileSync(new URL(`../../../apps/media-web/src/locales/${l}.json`, import.meta.url), "utf8"));
  const en = read("en"), zh = read("zh-CN");
  const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const zhMap = Object.fromEntries(flat(zh.imports));
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const [k, v] of flat(en.imports)) {
    assert.ok(zhMap[k], k);
    assert.equal(ph(v), ph(zhMap[k]), k);
  }
  for (const s of ["queued", "running", "succeeded", "failed", "canceled"]) assert.ok(en.imports.status[s] && zh.imports.status[s], s);
});

test("the client starts, lists, reads and cancels imports", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const c = createClient({ base: "https://edge", fetchImpl, token: () => "tok" });
  await c.libraries.imports("org_1", "lib_1");
  await c.libraries.startImport("org_1", "lib_1", { source: "host-backup", instanceUrl: "https://img.example.com", backup: { data: { files: {} } } });
  await c.libraries.importStatus("org_1", "lib_1", "imp_ab");
  await c.libraries.cancelImport("org_1", "lib_1", "imp_ab");
  const L = "https://edge/v1/organizations/org_1/libraries/lib_1/imports";
  assert.deepEqual(calls.map((x) => `${x.init.method} ${x.url}`), [`GET ${L}`, `POST ${L}`, `GET ${L}/imp_ab`, `POST ${L}/imp_ab/cancel`]);
});

test("S3 and WebDAV forms send only their own fields", () => {
  const src = { endpoint: " https://s3.example.com ", region: "", bucket: "b", prefix: "p/", pathStyle: true, accessKeyId: " AK ", secretAccessKey: "s3cret", url: " https://nas.example.com/dav/ ", username: "me", password: "pw" };
  const sourceBody = new Function(`${sfc.match(/export function sourceBody\(kind, src, label\) \{[\s\S]*?\n\}/)[0].replace("export ", "")}; return sourceBody;`)();
  assert.deepEqual(sourceBody("s3", src, "L"), { source: "s3", endpoint: "https://s3.example.com", region: "auto", bucket: "b", prefix: "p/", pathStyle: true, accessKeyId: "AK", secretAccessKey: "s3cret", label: "L" });
  assert.deepEqual(sourceBody("webdav", src, ""), { source: "webdav", url: "https://nas.example.com/dav/", username: "me", password: "pw", label: "" });
});

test("channel tokens: only the ones given, trimmed; none means none", () => {
  const channelTokens = new Function(`${sfc.match(/export function channelTokens\(t\) \{[\s\S]*?\n\}/)[0].replace("export ", "")}; return channelTokens;`)();
  assert.equal(channelTokens({ telegramBotToken: "", discordBotToken: " ", huggingfaceToken: "" }), null);
  assert.deepEqual(channelTokens({ telegramBotToken: " 1:abc ", discordBotToken: "", huggingfaceToken: "hf_x" }), { telegramBotToken: "1:abc", huggingfaceToken: "hf_x" });
});
