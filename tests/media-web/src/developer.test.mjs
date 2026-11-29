import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLIENTS, KEY_PLACEHOLDER, keyRolesFor, mcpConfigFor } from "../../../apps/media-web/src/utils/clientConfigs.js";
import { createClient } from "../../../apps/media-web/src/api/client.js";

const docs = (f) => readFileSync(new URL(`../../../docs/clients/${f}`, import.meta.url), "utf8");
const byId = Object.fromEntries(CLIENTS.map((c) => [c.id, c]));

test("the configs in the app are the documented ones, with the API host filled in", () => {
  // docs/clients is what compat.test.ts replays against the server; the app must hand out the same thing.
  assert.deepEqual(JSON.parse(byId.sharex.text("https://API_HOST")), JSON.parse(docs("sharex.sxcu")));
  assert.deepEqual(JSON.parse(byId.picgo.text("https://API_HOST")), JSON.parse(docs("picgo-web-uploader.json")));
  assert.deepEqual(JSON.parse(byId.upic.text("https://API_HOST")), JSON.parse(docs("upic.json")));
  const curl = byId.curl.text("https://api.example");
  assert.match(curl, /https:\/\/api\.example\/upload\?/);
  assert.match(curl, /-F "file=@/);
});

test("no config carries a real key", () => {
  for (const c of CLIENTS) {
    const t = c.text("https://api.example");
    assert.ok(t.includes(KEY_PLACEHOLDER), c.id);
    assert.doesNotMatch(t.replaceAll(KEY_PLACEHOLDER, ""), /pvk_[A-Za-z0-9_-]{20,}/, c.id);
  }
});

test("a key's role is never above its maker's, and never manager", () => {
  assert.deepEqual(keyRolesFor("manager"), ["viewer", "uploader", "editor"]);
  assert.deepEqual(keyRolesFor("editor"), ["viewer", "uploader", "editor"]);
  assert.deepEqual(keyRolesFor("uploader"), ["uploader"]);
  assert.deepEqual(keyRolesFor("viewer"), ["viewer"]);
  assert.deepEqual(keyRolesFor(null), []);
});

test("every developer string exists in both languages with the same placeholders", () => {
  const read = (l) => JSON.parse(readFileSync(new URL(`../../../apps/media-web/src/locales/${l}.json`, import.meta.url), "utf8"));
  const en = read("en"), zh = read("zh-CN");
  const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const zhMap = Object.fromEntries(flat(zh.developer));
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const [k, v] of flat(en.developer)) {
    assert.ok(zhMap[k], k);
    assert.equal(ph(v), ph(zhMap[k]), k);
  }
  assert.ok(en.settings.developer && zh.settings.developer);
});

test("the client lists, creates and revokes keys", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const c = createClient({ base: "https://edge", fetchImpl, token: () => "tok" });
  await c.libraries.apiKeys("org_1", "lib_1");
  await c.libraries.createApiKey("org_1", "lib_1", { role: "uploader", label: "x", expiresInDays: 90 });
  await c.libraries.revokeApiKey("org_1", "lib_1", "key_ab");
  const L = "https://edge/v1/organizations/org_1/libraries/lib_1/api-keys";
  assert.deepEqual(calls.map((x) => `${x.init.method} ${x.url}`), [`GET ${L}`, `POST ${L}`, `DELETE ${L}/key_ab`]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { role: "uploader", label: "x", expiresInDays: 90 });
});

test("the app offers the file events the server sends, and subscribes through the org webhooks API", async () => {
  const sfc = readFileSync(new URL("../../../apps/media-web/src/components/DeveloperSettings.vue", import.meta.url), "utf8");
  const types = JSON.parse(sfc.match(/export const FILE_EVENT_TYPES = (\[[^\]]*\])/)[1].replace(/"/g, '"'));
  const server = readFileSync(new URL("../../../apps/media-worker/src/file-events.ts", import.meta.url), "utf8");
  const serverTypes = JSON.parse(server.match(/FILE_EVENT_TYPES = (\[[^\]]*\]) as const/)[1]);
  assert.deepEqual(types, serverTypes);
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const c = createClient({ base: "https://edge", fetchImpl, token: () => "tok" });
  await c.orgs.webhookEndpoints("org_1");
  await c.orgs.webhookSubscriptions("org_1", "whe_1");
  await c.orgs.subscribeWebhook("org_1", "whe_1", "file.uploaded");
  await c.orgs.unsubscribeWebhook("org_1", "whs_1");
  const W = "https://edge/v1/organizations/org_1/webhooks";
  assert.deepEqual(calls.map((x) => `${x.init.method} ${x.url}`), [`GET ${W}/endpoints`, `GET ${W}/endpoints/whe_1/subscriptions`, `POST ${W}/subscriptions`, `DELETE ${W}/subscriptions/whs_1`]);
  assert.deepEqual(JSON.parse(calls[2].init.body), { endpointId: "whe_1", eventType: "file.uploaded" });
});

test("the MCP config points at /mcp with a bearer placeholder", () => {
  const c = JSON.parse(mcpConfigFor("https://api.example"));
  assert.deepEqual(c, { mcpServers: { pixvault: { type: "http", url: "https://api.example/mcp", headers: { Authorization: `Bearer ${KEY_PLACEHOLDER}` } } } });
});
