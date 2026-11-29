import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (l) => JSON.parse(readFileSync(new URL(`../../../apps/media-web/src/locales/${l}.json`, import.meta.url), "utf8"));

test("help, terms and privacy have the same sections in both languages", () => {
  const en = read("en").pages, zh = read("zh-CN").pages;
  for (const page of ["help", "terms", "privacy"]) {
    assert.ok(en[page].title && zh[page].title && en[page].intro && zh[page].intro, page);
    assert.equal(en[page].sections.length, zh[page].sections.length, `${page} sections`);
    en[page].sections.forEach((s, i) => {
      assert.ok(s.h && s.p.length, `${page} en ${i}`);
      assert.ok(zh[page].sections[i].h && zh[page].sections[i].p.length === s.p.length, `${page} zh ${i}`);
    });
  }
});

test("the pages are public routes and linked from the sign-in page", () => {
  const router = readFileSync(new URL("../../../apps/media-web/src/router/index.js", import.meta.url), "utf8");
  assert.match(router, /path: "\/:page\(help\|terms\|privacy\)".*meta: \{ public: true \}/);
  const login = readFileSync(new URL("../../../apps/media-web/src/views/Login.vue", import.meta.url), "utf8");
  for (const p of ["/help", "/terms", "/privacy"]) assert.ok(login.includes(`to="${p}"`), p);
});

test("the privacy page says what the service actually does with secrets and logs", () => {
  const p = read("en").pages.privacy.sections.map((s) => s.p.join(" ")).join(" ");
  for (const fact of ["location data", "hashes", "erased when the import ends", "never contain file contents", "90 days"]) assert.ok(p.toLowerCase().includes(fact.toLowerCase()), fact);
});
