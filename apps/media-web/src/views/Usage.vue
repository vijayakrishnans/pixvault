<!--
  The team's usage (PV11, PV-65): its plan, storage used against the plan's limit, uploads this month, the largest
  file allowed, and whether bring-your-own storage is included. Plans are changed in Org admin (billing).
-->
<template>
  <AppShell>
    <template #title>{{ $t("usage.title") }}</template>
    <div class="usage" data-test="usage">
      <div v-if="!data" class="pv-muted">…</div>
      <template v-else>
        <div class="pv-card plan">
          <div>
            <div class="pv-muted small">{{ $t("usage.plan") }}</div>
            <div class="plan-name" data-test="usage-plan">{{ data.plan.name }}</div>
          </div>
          <a v-if="consoleUrl" :href="consoleUrl" target="_blank" rel="noopener"><el-button>{{ $t("usage.change") }}</el-button></a>
        </div>
        <div class="grid">
          <div class="pv-card" data-test="usage-storage">
            <div class="label">{{ $t("usage.storage") }}</div>
            <div class="value">{{ fmtBytes(data.usage.storageBytes) }} <span class="pv-muted">/ {{ limitText(data.usage.storageBytesLimit, fmtBytes) }}</span></div>
            <el-progress v-if="data.usage.storageBytesLimit !== null" :percentage="pct(data.usage.storageBytes, data.usage.storageBytesLimit)" :status="status(data.usage.storageBytes, data.usage.storageBytesLimit)" :stroke-width="10" />
          </div>
          <div class="pv-card" data-test="usage-uploads">
            <div class="label">{{ $t("usage.uploads", { month: data.usage.month }) }}</div>
            <div class="value">{{ data.usage.uploadsThisMonth.toLocaleString() }} <span class="pv-muted">/ {{ limitText(data.usage.uploadsPerMonthLimit, (n) => n.toLocaleString()) }}</span></div>
            <el-progress v-if="data.usage.uploadsPerMonthLimit !== null" :percentage="pct(data.usage.uploadsThisMonth, data.usage.uploadsPerMonthLimit)" :status="status(data.usage.uploadsThisMonth, data.usage.uploadsPerMonthLimit)" :stroke-width="10" />
          </div>
          <div class="pv-card">
            <div class="label">{{ $t("usage.maxFile") }}</div>
            <div class="value">{{ fmtBytes(data.usage.maxFileBytes) }}</div>
          </div>
          <div class="pv-card">
            <div class="label">{{ $t("usage.byo") }}</div>
            <div class="value" data-test="usage-byo">{{ data.plan.byoStorage ? $t("usage.included") : $t("usage.notIncluded") }}</div>
          </div>
        </div>
        <p class="pv-muted small">{{ $t("usage.note") }}</p>
      </template>
    </div>
  </AppShell>
</template>

<script>
import { mapState } from "vuex";
import { ElMessage } from "element-plus";
import { api } from "@/api/client";
import AppShell from "@/components/AppShell.vue";

/** Bytes in binary units, one decimal under 10. */
export function fmtBytes(n) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

/** Percent of a limit used, 0–100. */
export function usedPct(used, limit) {
  return limit ? Math.min(100, Math.round((100 * used) / limit)) : 0;
}

export default {
  name: "UsagePage",
  components: { AppShell },
  props: { org: { type: String, required: true } },
  data: () => ({ data: null }),
  computed: {
    ...mapState(["orgs"]),
    consoleUrl() {
      const m = /^pixvault-media-web-([a-z0-9]+)\.(.+)$/.exec(window.location.hostname);
      return m ? `https://pixvault-web-console-next-${m[1]}.${m[2]}` : null;
    },
  },
  async mounted() {
    try {
      this.data = await api.libraries.usage(this.org);
    } catch (e) {
      ElMessage.error(e.message);
    }
  },
  methods: {
    fmtBytes,
    pct: usedPct,
    status(used, limit) {
      const p = usedPct(used, limit);
      return p >= 100 ? "exception" : p >= 80 ? "warning" : "";
    },
    limitText(limit, fmt) {
      return limit === null ? this.$t("usage.unlimited") : fmt(limit);
    },
  },
};
</script>

<style scoped>
.usage { display: grid; gap: 16px; max-width: 900px; }
.plan { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.plan-name { font-size: 22px; font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
.label { font-size: 13px; color: var(--el-text-color-secondary); margin-bottom: 6px; }
.value { font-size: 18px; font-weight: 600; margin-bottom: 8px; }
.small { font-size: 12px; }
</style>
