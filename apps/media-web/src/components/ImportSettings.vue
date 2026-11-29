<!--
  Importing into a library (PV10, PV-62, PV-63): start an import from another image host (its backup file plus its
  address), an S3-compatible bucket or a WebDAV folder; watch it, cancel it, and read what didn't come over. Managers
  only (the API answers 404 to anyone else). The backup file is read in the browser only to check it and count its
  files. Bucket keys and WebDAV passwords are sent once, to be sealed server-side and wiped when the import ends; the
  form forgets them as soon as they're sent.
-->
<template>
  <div class="imports" data-test="imports">
    <div class="pv-card">
      <h3>{{ $t("imports.title") }}</h3>
      <p class="pv-muted small">{{ $t("imports.intro") }}</p>
      <el-radio-group v-model="kind" class="kinds" data-test="import-kind" @change="fields = {}">
        <el-radio-button value="backup">{{ $t("imports.kinds.backup") }}</el-radio-button>
        <el-radio-button value="s3">{{ $t("imports.kinds.s3") }}</el-radio-button>
        <el-radio-button value="webdav">{{ $t("imports.kinds.webdav") }}</el-radio-button>
      </el-radio-group>
      <el-form v-if="kind !== 'backup'" label-position="top" class="form" autocomplete="off" @submit.prevent="startSource">
        <template v-if="kind === 's3'">
          <el-form-item :label="$t('storage.endpoint')" :error="fields.endpoint?.[0] ?? ''"><el-input v-model="src.endpoint" placeholder="https://s3.eu-central-1.amazonaws.com" data-test="src-endpoint" /></el-form-item>
          <el-form-item :label="$t('storage.region')" :error="fields.region?.[0] ?? ''"><el-input v-model="src.region" placeholder="auto" /></el-form-item>
          <el-form-item :label="$t('storage.bucket')" :error="fields.bucket?.[0] ?? ''"><el-input v-model="src.bucket" data-test="src-bucket" /></el-form-item>
          <el-form-item :label="$t('imports.prefix')" :error="fields.prefix?.[0] ?? ''"><el-input v-model="src.prefix" placeholder="photos/" /></el-form-item>
          <el-form-item :label="$t('storage.accessKeyId')" :error="fields.accessKeyId?.[0] ?? ''"><el-input v-model="src.accessKeyId" autocomplete="off" data-test="src-key" /></el-form-item>
          <el-form-item :label="$t('storage.secretAccessKey')" :error="fields.secretAccessKey?.[0] ?? ''"><el-input v-model="src.secretAccessKey" type="password" show-password autocomplete="new-password" data-test="src-secret" /></el-form-item>
          <el-checkbox v-model="src.pathStyle">{{ $t("storage.pathStyle") }}</el-checkbox>
        </template>
        <template v-else>
          <el-form-item :label="$t('imports.davUrl')" :error="fields.url?.[0] ?? ''"><el-input v-model="src.url" placeholder="https://nas.example.com/dav/photos/" data-test="src-url" /></el-form-item>
          <el-form-item :label="$t('imports.davUser')" :error="fields.username?.[0] ?? ''"><el-input v-model="src.username" autocomplete="off" /></el-form-item>
          <el-form-item :label="$t('imports.davPassword')" :error="fields.password?.[0] ?? ''"><el-input v-model="src.password" type="password" show-password autocomplete="new-password" /></el-form-item>
        </template>
        <p class="pv-muted small">{{ $t("imports.readOnly") }}</p>
        <el-alert v-if="sourceError" type="warning" :closable="false" :title="$t('imports.sourceFailed', { code: sourceError })" data-test="src-error" />
        <el-form-item :label="$t('imports.label')"><el-input v-model="label" maxlength="100" /></el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="hasActive" data-test="src-start">{{ $t("imports.start") }}</el-button>
      </el-form>
      <el-form v-else label-position="top" class="form" @submit.prevent="start">
        <el-form-item :label="$t('imports.site')" :error="fields.instanceUrl?.[0] ?? ''">
          <el-input v-model="site" :placeholder="$t('imports.sitePlaceholder')" data-test="import-site" />
        </el-form-item>
        <el-form-item :label="$t('imports.backup')" :error="fileError || (fields.backup?.[0] ?? '')">
          <div class="row">
            <input ref="file" type="file" accept="application/json,.json" class="hidden" data-test="import-file" @change="pick" />
            <el-button @click="$refs.file.click()">{{ $t("imports.choose") }}</el-button>
            <span v-if="fileName" class="mono">{{ fileName }}</span>
            <span v-if="count !== null" class="pv-muted small" data-test="import-count">{{ $t("imports.files", { n: count }) }}</span>
          </div>
          <div class="pv-muted small">{{ $t("imports.backupHint") }}</div>
        </el-form-item>
        <details class="tokens" data-test="import-tokens">
          <summary>{{ $t("imports.tokens") }}</summary>
          <p class="pv-muted small">{{ $t("imports.tokensHint") }}</p>
          <el-form-item label="Telegram" :error="fields.telegramBotToken?.[0] ?? ''"><el-input v-model="tokens.telegramBotToken" type="password" show-password autocomplete="off" :placeholder="$t('imports.tgPlaceholder')" /></el-form-item>
          <el-form-item label="Discord" :error="fields.discordBotToken?.[0] ?? ''"><el-input v-model="tokens.discordBotToken" type="password" show-password autocomplete="off" /></el-form-item>
          <el-form-item label="Hugging Face" :error="fields.huggingfaceToken?.[0] ?? ''"><el-input v-model="tokens.huggingfaceToken" type="password" show-password autocomplete="off" placeholder="hf_…" /></el-form-item>
        </details>
        <el-alert v-if="sourceError" type="warning" :closable="false" :title="$t('imports.sourceFailed', { code: sourceError })" />
        <el-form-item :label="$t('imports.label')">
          <el-input v-model="label" maxlength="100" />
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="!backup || !site || hasActive" data-test="import-start">{{ $t("imports.start") }}</el-button>
      </el-form>
    </div>

    <div class="pv-card">
      <h3>{{ $t("imports.history") }}</h3>
      <p v-if="!jobs.length" class="pv-muted small">{{ $t("imports.none") }}</p>
      <div v-for="j in jobs" :key="j.id" class="job" :data-test="`import-${j.id}`" :data-status="j.status">
        <div class="row">
          <el-tag size="small" :type="tagType(j.status)">{{ $t(`imports.status.${j.status}`) }}</el-tag>
          <span class="mono">{{ j.sourceRef }}</span>
          <span v-if="j.label" class="pv-muted">{{ j.label }}</span>
          <span class="pv-muted small">{{ new Date(j.createdAt).toLocaleString() }}</span>
          <el-button v-if="j.status === 'queued' || j.status === 'running'" size="small" link type="danger" @click="cancel(j)">{{ $t("imports.cancel") }}</el-button>
        </div>
        <el-progress v-if="j.status === 'running' || j.status === 'queued'" :percentage="progress(j)" :stroke-width="8" />
        <div class="small" data-test="import-counts">{{ $t("imports.counts", j.stats) }}</div>
        <details v-if="j.stats.failures.length" class="small">
          <summary>{{ $t("imports.failures") }} ({{ j.stats.failures.length }})</summary>
          <ul>
            <li v-for="f in j.stats.failures" :key="f.item"><span class="mono">{{ f.item }}</span>: {{ reason(f.reason) }}</li>
          </ul>
        </details>
      </div>
    </div>
  </div>
</template>

<script>
import { ElMessage, ElMessageBox } from "element-plus";
import { api } from "@/api/client";

export const blankTokens = () => ({ telegramBotToken: "", discordBotToken: "", huggingfaceToken: "" });

/** The channel tokens to send, or null when none were given. */
export function channelTokens(t) {
  const out = {};
  for (const k of ["telegramBotToken", "discordBotToken", "huggingfaceToken"]) if (t[k] && t[k].trim()) out[k] = t[k].trim();
  return Object.keys(out).length ? out : null;
}

const blankSource = () => ({ endpoint: "", region: "auto", bucket: "", prefix: "", pathStyle: false, accessKeyId: "", secretAccessKey: "", url: "", username: "", password: "" });

/** What the API gets for an S3 or WebDAV import (only that kind's fields). */
export function sourceBody(kind, src, label) {
  if (kind === "s3") return { source: "s3", endpoint: src.endpoint.trim(), region: src.region.trim() || "auto", bucket: src.bucket.trim(), prefix: src.prefix.trim(), pathStyle: !!src.pathStyle, accessKeyId: src.accessKeyId.trim(), secretAccessKey: src.secretAccessKey, label };
  return { source: "webdav", url: src.url.trim(), username: src.username, password: src.password, label };
}

export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

/** Count the files a host backup lists (as the server will), or null when it isn't one. */
export function backupFileCount(parsed) {
  const files = parsed?.data?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) return null;
  return Object.keys(files).filter((k) => !k.startsWith("manage@") && !k.startsWith("chunk_")).length;
}

/** How far along a job is, 0–100. */
export function importProgress(stats) {
  if (!stats?.total) return 0;
  return Math.min(100, Math.round((100 * (stats.imported + stats.deduplicated + stats.skipped + stats.failed)) / stats.total));
}

export default {
  name: "ImportSettings",
  props: { org: { type: String, required: true }, lib: { type: String, required: true } },
  data: () => ({ kind: "backup", tokens: blankTokens(), src: blankSource(), sourceError: "", site: "", label: "", backup: null, fileName: "", count: null, fileError: "", fields: {}, busy: false, jobs: [], timer: null }),
  computed: {
    hasActive() {
      return this.jobs.some((j) => j.status === "queued" || j.status === "running");
    },
  },
  mounted() {
    this.load();
  },
  beforeUnmount() {
    clearTimeout(this.timer);
    this.backup = null;
    this.src = blankSource();
    this.tokens = blankTokens();
  },
  methods: {
    async load() {
      try {
        this.jobs = (await api.libraries.imports(this.org, this.lib)).imports;
      } catch (e) {
        ElMessage.error(e.message);
      }
      clearTimeout(this.timer);
      if (this.hasActive) this.timer = setTimeout(() => this.load(), 4000);
    },
    async pick(ev) {
      const f = ev.target.files?.[0];
      this.backup = null;
      this.count = null;
      this.fileError = "";
      this.fileName = f?.name ?? "";
      if (!f) return;
      if (f.size > MAX_BACKUP_BYTES) {
        this.fileError = this.$t("imports.tooBig");
        return;
      }
      try {
        const parsed = JSON.parse(await f.text());
        const n = backupFileCount(parsed);
        if (n === null) throw new Error("not a backup");
        this.backup = parsed;
        this.count = n;
      } catch {
        this.fileError = this.$t("imports.badFile");
      }
    },
    async start() {
      this.busy = true;
      this.fields = {};
      try {
        const channels = channelTokens(this.tokens);
        await api.libraries.startImport(this.org, this.lib, { source: "host-backup", instanceUrl: this.site.trim(), backup: this.backup, label: this.label.trim(), ...(channels ? { channels } : {}) });
        this.tokens = blankTokens(); // tokens leave the page once sent
        this.backup = null;
        this.count = null;
        this.fileName = "";
        this.label = "";
        if (this.$refs.file) this.$refs.file.value = "";
        await this.load();
      } catch (e) {
        if (e.code === "validation_failed") this.fields = e.details?.fields ?? {};
        else if (e.code === "source_check_failed") this.sourceError = e.details?.code ?? "?";
        else ElMessage.error(e.message);
      } finally {
        this.busy = false;
      }
    },
    async startSource() {
      this.busy = true;
      this.fields = {};
      this.sourceError = "";
      try {
        await api.libraries.startImport(this.org, this.lib, sourceBody(this.kind, this.src, this.label.trim()));
        this.src = blankSource(); // the keys leave the page as soon as they're used
        this.label = "";
        await this.load();
      } catch (e) {
        if (e.code === "validation_failed") this.fields = e.details?.fields ?? {};
        else if (e.code === "source_check_failed") this.sourceError = e.details?.code ?? "?";
        else ElMessage.error(e.message);
      } finally {
        this.busy = false;
      }
    },
    async cancel(j) {
      try {
        await ElMessageBox.confirm(this.$t("imports.cancelConfirm"), this.$t("imports.cancel"), { type: "warning" });
      } catch {
        return;
      }
      try {
        await api.libraries.cancelImport(this.org, this.lib, j.id);
      } catch (e) {
        ElMessage.error(e.message);
      }
      this.load();
    },
    progress(j) {
      return importProgress(j.stats);
    },
    reason(code) {
      const key = `imports.reasons.${code}`;
      return this.$te(key) ? this.$t(key) : code;
    },
    tagType(s) {
      return s === "succeeded" ? "success" : s === "failed" ? "danger" : s === "canceled" ? "info" : "warning";
    },
  },
};
</script>

<style scoped>
.imports { display: grid; gap: 16px; }
.form { max-width: 560px; }
.kinds { margin-bottom: 12px; }
.tokens { margin: 4px 0 12px; }
.tokens summary { cursor: pointer; font-size: 13px; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.hidden { display: none; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; overflow-wrap: anywhere; }
.small { font-size: 12px; }
.job { display: grid; gap: 6px; padding: 10px 0; border-top: 1px solid var(--el-border-color-lighter); }
details ul { margin: 6px 0 0; padding-left: 18px; max-height: 240px; overflow-y: auto; }
</style>
