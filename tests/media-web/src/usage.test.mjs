import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sfc = readFileSync(new URL("../../../apps/media-web/src/views/Usage.vue", import.meta.url), "utf8");
const grab = (name) => new Function(`${sfc.match(new RegExp(`export function ${name}\\(([^)]*)\\) \\{[\\s\\S]*?\\n\\}`))[0].replace("export ", "")}; return ${name};`)();
const fmtBytes = grab("fmtBytes");
const usedPct = grab("usedPct");

test("bytes read naturally", () => {
  assert.equal(fmtBytes(0), "0 B");
  assert.equal(fmtBytes(1536), "1.5 KB");
  assert.equal(fmtBytes(10 * 1024 ** 3), "10 GB");
  assert.equal(fmtBytes(1024 ** 4), "1.0 TB");
});

test("percent used is bounded", () => {
  assert.equal(usedPct(5, 10), 50);
  assert.equal(usedPct(20, 10), 100);
  assert.equal(usedPct(1, null), 0);
});

test("usage strings exist in both languages", () => {
  for (const l of ["en", "zh-CN"]) {
    const d = JSON.parse(readFileSync(new URL(`../../../apps/media-web/src/locales/${l}.json`, import.meta.url), "utf8"));
    for (const k of ["title", "plan", "change", "storage", "uploads", "maxFile", "byo", "included", "notIncluded", "unlimited", "note"]) assert.ok(d.usage[k], `${l} usage.${k}`);
    assert.ok(d.nav.usage);
  }
});
