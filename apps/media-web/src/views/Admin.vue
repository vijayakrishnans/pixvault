<!--
  Platform admin (PV11, PV-67), for platform operators only: abuse reports (take down, dismiss, reinstate), failed
  pipeline runs (replay), and team suspension. Not linked from the menu; anyone who isn't an operator gets the API's
  404 and sees "Not found". Each report carries a 10-minute signed link to see what was reported.
-->
<template>
  <AppShell>
    <template #title>{{ $t("admin.title") }}</template>
    <div v-if="denied" class="pv-card" data-test="admin-denied">{{ $t("notFound.title") }}</div>
    <el-tabs v-else v-model="tab" data-test="admin">
      <el-tab-pane :label="$t('admin.reports')" name="reports">
        <el-radio-group v-model="status" size="small" class="filter" @change="loadCases">
          <el-radio-button v-for="s in ['open', 'actioned', 'dismissed']" :key="s" :value="s">{{ $t(`admin.caseStatus.${s}`) }}</el-radio-button>
        </el-radio-group>
        <p v-if="!cases.length" class="pv-muted small">{{ $t("admin.noReports") }}</p>
        <div v-for="c in cases" :key="c.id" class="pv-card item" :data-test="`case-${c.id}`">
          <div class="row">
            <el-tag :type="c.category === 'csam' ? 'danger' : 'warning'" size="small">{{ c.category }}</el-tag>
            <strong class="mono">{{ c.fileName || c.fileId }}</strong>
            <span class="pv-muted small">{{ $t("admin.reportsCount", { n: c.reportCount }) }} · {{ new Date(c.createdAt).toLocaleString() }}</span>
            <el-tag v-if="c.fileStatus" size="small" type="info">{{ c.fileStatus }}</el-tag>
          </div>
          <p v-if="c.details" class="details">{{ c.details }}</p>
          <div class="pv-muted small mono">{{ c.orgId }} / {{ c.libraryId }}</div>
          <div class="row">
            <a v-if="c.viewUrl" :href="c.viewUrl" target="_blank" rel="noopener noreferrer"><el-button size="small">{{ $t("admin.view") }}</el-button></a>
            <template v-if="c.status === 'open'">
              <el-button size="small" type="danger" :data-test="`takedown-${c.id}`" @click="decide(c, 'takedown')">{{ $t("admin.takedown") }}</el-button>
              <el-button size="small" @click="decide(c, 'dismiss')">{{ $t("admin.dismiss") }}</el-button>
            </template>
            <el-button v-else-if="c.fileStatus === 'removed'" size="small" @click="reinstate(c)">{{ $t("admin.reinstate") }}</el-button>
            <span v-if="c.decisionNote" class="pv-muted small">{{ c.decisionNote }}</span>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="$t('admin.failures')" name="failures">
        <p v-if="!failures.length" class="pv-muted small">{{ $t("admin.noFailures") }}</p>
        <el-table v-else :data="failures" size="small" data-test="failures">
          <el-table-column :label="$t('admin.file')" min-width="200"><template #default="{ row }"><span class="mono">{{ row.fileId }}</span></template></el-table-column>
          <el-table-column prop="step" :label="$t('admin.step')" width="110" />
          <el-table-column prop="error" :label="$t('admin.error')" min-width="140" />
          <el-table-column :label="$t('admin.when')" min-width="160"><template #default="{ row }">{{ new Date(row.createdAt).toLocaleString() }}</template></el-table-column>
          <el-table-column width="110" align="right"><template #default="{ row }"><el-button size="small" @click="replay(row)">{{ $t("admin.replay") }}</el-button></template></el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane :label="$t('admin.teams')" name="teams">
        <el-form label-position="top" class="form" @submit.prevent>
          <el-form-item :label="$t('admin.orgId')"><el-input v-model="org" placeholder="org_…" data-test="suspend-org" /></el-form-item>
          <el-form-item :label="$t('admin.reason')"><el-input v-model="reason" maxlength="500" /></el-form-item>
          <div class="row">
            <el-button type="danger" :disabled="!validOrg" @click="suspend(true)">{{ $t("admin.suspend") }}</el-button>
            <el-button :disabled="!validOrg" @click="suspend(false)">{{ $t("admin.unsuspend") }}</el-button>
          </div>
          <p class="pv-muted small">{{ $t("admin.suspendNote") }}</p>
        </el-form>
        <div class="pv-card keys" data-test="reseal">
          <strong>{{ $t("admin.keys") }}</strong>
          <p class="pv-muted small">{{ $t("admin.keysNote") }}</p>
          <div class="row">
            <el-button size="small" :loading="resealing" @click="reseal">{{ $t("admin.reseal") }}</el-button>
            <span v-if="resealed" class="small" data-test="reseal-result">{{ $t("admin.resealResult", resealed) }}</span>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>
  </AppShell>
</template>

<script>
import { ElMessage, ElMessageBox } from "element-plus";
import { api } from "@/api/client";
import AppShell from "@/components/AppShell.vue";

/** A case's ids, as the admin file routes take them. */
export function caseFileTarget(c) {
  return { org: c.orgId, lib: c.libraryId, file: c.fileId };
}

export default {
  name: "PlatformAdmin",
  components: { AppShell },
  data: () => ({ resealing: false, resealed: null, tab: "reports", status: "open", cases: [], failures: [], denied: false, org: "", reason: "" }),
  computed: {
    validOrg() {
      return /^org_[0-9a-f]{32}$/.test(this.org.trim());
    },
  },
  async mounted() {
    await this.loadCases();
    if (!this.denied) this.loadFailures();
  },
  methods: {
    async loadCases() {
      try {
        this.cases = (await api.admin.cases(this.status)).cases;
      } catch (e) {
        if (e.status === 404) this.denied = true;
        else ElMessage.error(e.message);
      }
    },
    async loadFailures() {
      try {
        this.failures = (await api.admin.failures()).failures;
      } catch (e) {
        ElMessage.error(e.message);
      }
    },
    async note(title) {
      try {
        const { value } = await ElMessageBox.prompt(this.$t("admin.notePrompt"), title, { inputPlaceholder: this.$t("admin.notePlaceholder") });
        return value ?? "";
      } catch {
        return null;
      }
    },
    async decide(c, decision) {
      const n = await this.note(this.$t(`admin.${decision}`));
      if (n === null) return;
      try {
        await api.admin.decide(c.id, decision, n);
        ElMessage.success(this.$t("admin.done"));
      } catch (e) {
        ElMessage.error(e.message);
      }
      this.loadCases();
    },
    async reinstate(c) {
      const n = await this.note(this.$t("admin.reinstate"));
      if (n === null) return;
      const t = caseFileTarget(c);
      try {
        await api.admin.file(t.org, t.lib, t.file, "reinstate", n);
        ElMessage.success(this.$t("admin.done"));
      } catch (e) {
        ElMessage.error(e.message);
      }
      this.loadCases();
    },
    async replay(row) {
      try {
        await api.admin.file(row.orgId, row.libraryId, row.fileId, "reprocess");
        ElMessage.success(this.$t("admin.replayed"));
      } catch (e) {
        ElMessage.error(e.message);
      }
      this.loadFailures();
    },
    async reseal() {
      this.resealing = true;
      try {
        this.resealed = await api.admin.reseal();
      } catch (e) {
        ElMessage.error(e.message);
      } finally {
        this.resealing = false;
      }
    },
    async suspend(on) {
      try {
        await ElMessageBox.confirm(this.$t(on ? "admin.suspendConfirm" : "admin.unsuspendConfirm"), this.$t(on ? "admin.suspend" : "admin.unsuspend"), { type: "warning" });
      } catch {
        return;
      }
      try {
        await api.admin.suspend(this.org.trim(), on, this.reason.trim());
        ElMessage.success(this.$t("admin.done"));
      } catch (e) {
        ElMessage.error(e.message);
      }
    },
  },
};
</script>

<style scoped>
.filter { margin-bottom: 12px; }
.item { display: grid; gap: 6px; margin-bottom: 10px; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.details { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; overflow-wrap: anywhere; }
.small { font-size: 12px; }
.form { max-width: 480px; }
.keys { margin-top: 20px; max-width: 560px; display: grid; gap: 6px; }
</style>
