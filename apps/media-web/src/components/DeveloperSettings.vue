<!--
  A library's developer settings (PV9, PV-53): API keys for this library, and ready-made configs for upload clients
  (ShareX, PicGo, uPic, curl). A new key's secret is shown once in a dialog, with a copy button, and dropped when the
  dialog closes; it's never written to the page's storage or into the configs.
-->
<template>
  <div class="dev" data-test="developer">
    <div class="pv-card">
      <div class="head">
        <h3>{{ $t("developer.keys") }}</h3>
        <span class="pv-muted small">{{ $t("developer.keysIntro") }}</span>
        <span class="pv-muted small">{{ $t("developer.apiRef") }} <a :href="`${apiBase}/api/v1/openapi.json`" target="_blank" rel="noopener" data-test="openapi-link">{{ apiBase }}/api/v1/openapi.json</a></span>
      </div>
      <el-form v-if="roles.length" inline class="create" @submit.prevent="create">
        <el-form-item :label="$t('developer.label')">
          <el-input v-model="form.label" maxlength="100" :placeholder="$t('developer.labelHint')" data-test="key-label" />
        </el-form-item>
        <el-form-item :label="$t('developer.role')">
          <el-select v-model="form.role" style="width: 140px" data-test="key-role">
            <el-option v-for="r in roles" :key="r" :label="$t(`members.roles.${r}`)" :value="r" />
          </el-select>
        </el-form-item>
        <el-form-item :label="$t('developer.expires')">
          <el-select v-model="form.expires" style="width: 140px" data-test="key-expires">
            <el-option v-for="d in [30, 90, 365]" :key="d" :label="$t('developer.days', { n: d })" :value="d" />
            <el-option :label="$t('developer.never')" :value="0" />
          </el-select>
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy" data-test="key-create">{{ $t("developer.create") }}</el-button>
      </el-form>
      <el-table :data="keys" size="small" :empty-text="$t('developer.noKeys')" data-test="keys">
        <el-table-column :label="$t('developer.label')" min-width="140">
          <template #default="{ row }">{{ row.label || "—" }}</template>
        </el-table-column>
        <el-table-column :label="$t('developer.key')" min-width="130">
          <template #default="{ row }"><span class="mono">{{ row.prefix }}…</span></template>
        </el-table-column>
        <el-table-column :label="$t('developer.role')" width="110">
          <template #default="{ row }">{{ $t(`members.roles.${row.role}`) }}</template>
        </el-table-column>
        <el-table-column :label="$t('developer.lastUsed')" min-width="150">
          <template #default="{ row }">{{ row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleString() : $t("developer.neverUsed") }}</template>
        </el-table-column>
        <el-table-column :label="$t('developer.status')" width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ $t(`developer.statuses.${row.status}`) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column width="100" align="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 'active'" size="small" type="danger" link :data-test="`key-revoke-${row.prefix}`" @click="revoke(row)">{{ $t("developer.revoke") }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="pv-card">
      <div class="head">
        <h3>{{ $t("developer.clients") }}</h3>
        <span class="pv-muted small">{{ $t("developer.clientsIntro") }}</span>
      </div>
      <el-tabs v-model="client">
        <el-tab-pane v-for="c in clients" :key="c.id" :label="c.name" :name="c.id">
          <pre class="config" :data-test="`config-${c.id}`">{{ c.text(apiBase) }}</pre>
          <div class="row">
            <el-button size="small" @click="copy(c.text(apiBase))">{{ $t("developer.copy") }}</el-button>
            <el-button v-if="c.file" size="small" @click="download(c)">{{ $t("developer.download") }}</el-button>
            <span class="pv-muted small">{{ $t("developer.replaceKey", { placeholder }) }}</span>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <div class="pv-card" data-test="webdav">
      <div class="head">
        <h3>{{ $t("developer.webdav") }}</h3>
        <span class="pv-muted small">{{ $t("developer.webdavIntro") }}</span>
      </div>
      <dl class="dav">
        <dt>{{ $t("developer.webdavUrl") }}</dt>
        <dd><code data-test="webdav-url">{{ apiBase }}/dav/</code> <el-button size="small" link @click="copy(`${apiBase}/dav/`)">{{ $t("developer.copy") }}</el-button></dd>
        <dt>{{ $t("developer.webdavUser") }}</dt>
        <dd>{{ $t("developer.webdavUserHint") }}</dd>
        <dt>{{ $t("developer.webdavPassword") }}</dt>
        <dd>{{ $t("developer.webdavPasswordHint") }}</dd>
      </dl>
      <p class="pv-muted small">{{ $t("developer.webdavNote") }}</p>
    </div>

    <div class="pv-card" data-test="mcp">
      <div class="head">
        <h3>{{ $t("developer.mcp") }}</h3>
        <span class="pv-muted small">{{ $t("developer.mcpIntro") }}</span>
      </div>
      <pre class="config" data-test="mcp-config">{{ mcpConfig }}</pre>
      <div class="row">
        <el-button size="small" @click="copy(mcpConfig)">{{ $t("developer.copy") }}</el-button>
        <span class="pv-muted small">{{ $t("developer.replaceKey", { placeholder }) }}</span>
      </div>
    </div>

    <div v-if="hooks" class="pv-card" data-test="webhooks">
      <div class="head">
        <h3>{{ $t("developer.webhooks") }}</h3>
        <span class="pv-muted small">{{ $t("developer.webhooksIntro") }}</span>
      </div>
      <p v-if="!hooks.length" class="pv-muted small">
        {{ $t("developer.noEndpoints") }} <a v-if="consoleUrl" :href="consoleUrl" target="_blank" rel="noopener">{{ $t("developer.openConsole") }}</a>
      </p>
      <div v-for="h in hooks" :key="h.endpoint.id" class="hook" :data-test="`hook-${h.endpoint.id}`">
        <div class="mono">{{ h.endpoint.url }} <el-tag size="small" :type="h.endpoint.status === 'active' ? 'success' : 'info'">{{ h.endpoint.status }}</el-tag></div>
        <div class="row">
          <el-checkbox v-for="t in eventTypes" :key="t" :model-value="!!h.subs[t]" :disabled="busyHook" :data-test="`hook-${t}`" @change="(v) => toggle(h, t, v)">{{ t }}</el-checkbox>
        </div>
      </div>
    </div>

    <el-dialog v-model="shown" :title="$t('developer.newKey')" width="520px" :close-on-click-modal="false" data-test="key-secret-dialog" @closed="secret = ''">
      <el-alert type="warning" :closable="false" :title="$t('developer.onceOnly')" />
      <pre class="config secret" data-test="key-secret">{{ secret }}</pre>
      <template #footer>
        <el-button @click="copy(secret)">{{ $t("developer.copy") }}</el-button>
        <el-button type="primary" @click="shown = false">{{ $t("developer.done") }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script>
import { ElMessage, ElMessageBox } from "element-plus";
import { api } from "@/api/client";
import { CLIENTS, KEY_PLACEHOLDER, keyRolesFor, mcpConfigFor } from "@/utils/clientConfigs";

/** The file events Pixvault sends to webhooks (PV-58). */
export const FILE_EVENT_TYPES = ["file.uploaded", "file.updated", "file.deleted", "file.restored", "file.flagged"];

export default {
  name: "DeveloperSettings",
  props: { org: { type: String, required: true }, lib: { type: String, required: true }, myRole: { type: String, default: null } },
  data: () => ({ keys: [], form: { label: "", role: "uploader", expires: 90 }, busy: false, secret: "", shown: false, client: "sharex", clients: CLIENTS, placeholder: KEY_PLACEHOLDER, hooks: null, busyHook: false, eventTypes: FILE_EVENT_TYPES }),
  computed: {
    roles() {
      return keyRolesFor(this.myRole);
    },
    apiBase() {
      return api.base;
    },
    mcpConfig() {
      return mcpConfigFor(this.apiBase);
    },
    consoleUrl() {
      const m = /^pixvault-media-web-([a-z0-9]+)\.(.+)$/.exec(window.location.hostname);
      return m ? `https://pixvault-web-console-next-${m[1]}.${m[2]}` : null;
    },
  },
  mounted() {
    if (!this.roles.includes(this.form.role)) this.form.role = this.roles[0] ?? "viewer";
    this.load();
    if (this.myRole === "manager") this.loadHooks();
  },
  beforeUnmount() {
    this.secret = "";
  },
  methods: {
    async load() {
      try {
        this.keys = (await api.libraries.apiKeys(this.org, this.lib)).apiKeys;
      } catch (e) {
        ElMessage.error(e.message);
      }
    },
    /** Org webhook endpoints and their file-event subscriptions; hidden for anyone who can't manage webhooks. */
    async loadHooks() {
      try {
        const { endpoints } = await api.orgs.webhookEndpoints(this.org);
        const hooks = [];
        for (const endpoint of endpoints) {
          const { subscriptions } = await api.orgs.webhookSubscriptions(this.org, endpoint.id);
          hooks.push({ endpoint, subs: Object.fromEntries(subscriptions.filter((x) => FILE_EVENT_TYPES.includes(x.eventType)).map((x) => [x.eventType, x.id])) });
        }
        this.hooks = hooks;
      } catch {
        this.hooks = null;
      }
    },
    async toggle(h, type, on) {
      this.busyHook = true;
      try {
        if (on) h.subs = { ...h.subs, [type]: (await api.orgs.subscribeWebhook(this.org, h.endpoint.id, type)).subscription.id };
        else {
          await api.orgs.unsubscribeWebhook(this.org, h.subs[type]);
          const { [type]: _gone, ...rest } = h.subs;
          h.subs = rest;
        }
      } catch (e) {
        ElMessage.error(e.message);
      } finally {
        this.busyHook = false;
      }
    },
    async create() {
      this.busy = true;
      try {
        const body = { role: this.form.role, label: this.form.label.trim(), expiresInDays: this.form.expires || null };
        const r = await api.libraries.createApiKey(this.org, this.lib, body);
        this.secret = r.secret;
        this.shown = true;
        this.form.label = "";
        await this.load();
      } catch (e) {
        ElMessage.error(e.message);
      } finally {
        this.busy = false;
      }
    },
    async revoke(row) {
      try {
        await ElMessageBox.confirm(this.$t("developer.revokeConfirm", { prefix: row.prefix }), this.$t("developer.revoke"), { type: "warning" });
      } catch {
        return;
      }
      try {
        await api.libraries.revokeApiKey(this.org, this.lib, row.id);
        await this.load();
      } catch (e) {
        ElMessage.error(e.message);
      }
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        ElMessage.success(this.$t("developer.copied"));
      } catch {
        ElMessage.warning(this.$t("developer.copyFailed"));
      }
    },
    download(c) {
      const url = URL.createObjectURL(new Blob([c.text(this.apiBase)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = c.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  },
};
</script>

<style scoped>
.dev { display: grid; gap: 16px; }
.head { display: grid; gap: 4px; margin-bottom: 12px; }
.head h3 { margin: 0; }
.create { margin-bottom: 8px; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; }
.config { font-family: ui-monospace, monospace; font-size: 12px; background: var(--el-fill-color-light); padding: 12px; border-radius: 6px; overflow-x: auto; white-space: pre; margin: 0 0 8px; }
.secret { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; margin-top: 12px; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.small { font-size: 12px; }
.dav { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0 0 8px; }
.dav dt { font-weight: 600; }
.dav dd { margin: 0; overflow-wrap: anywhere; }
.hook { display: grid; gap: 6px; padding: 8px 0; border-top: 1px solid var(--el-border-color-lighter); }
.dav code { font-family: ui-monospace, monospace; font-size: 12px; }
</style>
