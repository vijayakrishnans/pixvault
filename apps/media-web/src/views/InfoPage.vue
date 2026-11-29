<!--
  Help, terms and privacy (PV11, PV-66): public pages anyone can read, signed in or not. Their words live in the
  locale files (`pages.<name>`), so both languages stay in step and a test checks every section exists in each.
  Terms and privacy are plain notices for an open-source project; a legal review comes before any commercial launch.
-->
<template>
  <div class="info">
    <header class="top">
      <router-link to="/" class="brand"><PvLogo /></router-link>
      <nav class="links">
        <router-link v-for="p in pages" :key="p" :to="`/${p}`" :class="{ on: p === page }">{{ $t(`pages.${p}.title`) }}</router-link>
      </nav>
      <div class="tools"><LanguageSwitcher /><ToggleDark /></div>
    </header>
    <main class="pv-card body" :data-test="`page-${page}`">
      <h1>{{ $t(`pages.${page}.title`) }}</h1>
      <p class="pv-muted lead">{{ $t(`pages.${page}.intro`) }}</p>
      <section v-for="(s, i) in sections" :key="i">
        <h2>{{ s.h }}</h2>
        <p v-for="(para, j) in s.p" :key="j">{{ para }}</p>
      </section>
      <p class="pv-muted small">{{ $t("pages.updated", { date: "2026-11-29" }) }}</p>
    </main>
  </div>
</template>

<script>
import PvLogo from "@/components/Logo.vue";
import ToggleDark from "@/components/ToggleDark.vue";
import LanguageSwitcher from "@/components/LanguageSwitcher.vue";

export const INFO_PAGES = ["help", "terms", "privacy"];

export default {
  name: "InfoPage",
  components: { PvLogo, ToggleDark, LanguageSwitcher },
  props: { page: { type: String, required: true } },
  data: () => ({ pages: INFO_PAGES }),
  computed: {
    sections() {
      const s = this.$tm(`pages.${this.page}.sections`);
      return Array.isArray(s) ? s.map((x) => ({ h: this.$rt(x.h), p: (x.p ?? []).map((para) => this.$rt(para)) })) : [];
    },
  },
};
</script>

<style scoped>
.info { min-height: 100vh; background: var(--pv-bg); }
.top { display: flex; align-items: center; gap: 16px; padding: 14px 20px; flex-wrap: wrap; }
.brand { display: inline-flex; }
.links { display: flex; gap: 14px; flex: 1; flex-wrap: wrap; }
.links a { color: var(--el-text-color-regular); text-decoration: none; }
.links a.on { color: var(--el-color-primary); font-weight: 600; }
.tools { display: flex; gap: 8px; }
.body { max-width: 760px; margin: 12px auto 40px; padding: 28px; line-height: 1.6; }
.body h1 { margin-top: 0; }
.body h2 { font-size: 17px; margin: 22px 0 6px; }
.lead { font-size: 15px; }
.small { font-size: 12px; margin-top: 28px; }
@media (max-width: 480px) { .body { margin: 8px 16px 32px; padding: 18px; } }
</style>
