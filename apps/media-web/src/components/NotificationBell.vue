<!--
  In-app notifications (PV-51): mentions, a new library role, and files arriving through your upload links. They
  reach people whether or not email is delivered. The badge refreshes every minute while the tab is visible; opening
  the list marks nothing by itself, clicking an item marks it read and goes to its library.
-->
<template>
  <el-popover v-model:visible="open" placement="bottom-end" :width="360" trigger="click" @show="refresh">
    <template #reference>
      <button type="button" class="bell" data-test="notifications" :aria-label="$t('notifications.open', { n: unread })" :title="$t('notifications.title')">
        <el-badge :value="unread" :hidden="!unread" :max="99"><el-icon :size="20"><Bell /></el-icon></el-badge>
      </button>
    </template>
    <div class="head">
      <strong>{{ $t("notifications.title") }}</strong>
      <el-button v-if="unread" link type="primary" size="small" data-test="notifications-read-all" @click="readAll">{{ $t("notifications.markAll") }}</el-button>
    </div>
    <p v-if="!items.length" class="pv-muted small" data-test="notifications-empty">{{ $t("notifications.empty") }}</p>
    <ul v-else class="list" data-test="notifications-list">
      <li v-for="n in items" :key="n.id" :class="{ unread: !n.read }">
        <button type="button" class="item" @click="go(n)">
          <span class="text">{{ describe(n) }}</span>
          <span v-if="n.kind === 'upload_received' && n.data.reviewRequired" class="pv-muted small">{{ $t("notifications.review") }}</span>
          <span class="pv-muted small">{{ new Date(n.createdAt).toLocaleString() }}</span>
          <span v-if="n.kind === 'comment_mention' && n.data.excerpt" class="excerpt small">“{{ n.data.excerpt }}”</span>
        </button>
      </li>
    </ul>
    <el-button v-if="cursor" link size="small" class="more" @click="more">{{ $t("notifications.more") }}</el-button>
  </el-popover>
</template>

<script>
import { api } from "@/api/client";

/** The words for one notification: a locale key and its values (exported for tests). */
export function wordsFor(n) {
  const d = n.data || {};
  const library = d.libraryName || "";
  if (n.kind === "comment_mention") return ["notifications.comment_mention", { actor: d.actorName || null, file: d.fileName || "", library }];
  if (n.kind === "library_role") return ["notifications.library_role", { actor: d.actorName || null, role: d.role || "", library }];
  if (n.kind === "upload_received") return ["notifications.upload_received", { count: d.count || 1, link: d.linkLabel || null, library }];
  return ["notifications.title", {}];
}

const EVERY_MS = 60_000;

export default {
  name: "NotificationBell",
  data: () => ({ items: [], unread: 0, cursor: null, open: false, timer: null }),
  mounted() {
    this.refresh();
    this.timer = setInterval(() => {
      if (document.visibilityState === "visible") this.refresh();
    }, EVERY_MS);
  },
  beforeUnmount() {
    clearInterval(this.timer);
  },
  methods: {
    describe(n) {
      const [key, v] = wordsFor(n);
      if ("actor" in v && !v.actor) v.actor = this.$t("notifications.someone");
      if ("link" in v && !v.link) v.link = this.$t("notifications.yourLink");
      if (n.kind === "library_role" && v.role) v.role = this.$t(`members.roles.${v.role}`);
      return this.$t(key, v);
    },
    async refresh() {
      try {
        const r = await api.notifications.list();
        this.items = r.notifications;
        this.unread = r.unread ?? 0;
        this.cursor = r.cursor;
      } catch {
        // the bell stays quiet when the list can't be read; the rest of the app is unaffected
      }
    },
    async more() {
      try {
        const r = await api.notifications.list(this.cursor);
        this.items = [...this.items, ...r.notifications];
        this.cursor = r.cursor;
      } catch {
        this.cursor = null;
      }
    },
    async readAll() {
      await api.notifications.read("all").catch(() => null);
      this.items = this.items.map((n) => ({ ...n, read: true }));
      this.unread = 0;
    },
    async go(n) {
      if (!n.read) {
        await api.notifications.read([n.id]).catch(() => null);
        n.read = true;
        this.unread = Math.max(0, this.unread - 1);
      }
      this.open = false;
      this.$router.push({ name: "library", params: { org: n.orgId, lib: n.libraryId } });
    },
  },
};
</script>

<style scoped>
.bell { background: none; border: 0; padding: 6px; cursor: pointer; color: inherit; display: inline-flex; align-items: center; }
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.list { list-style: none; margin: 0; padding: 0; max-height: 420px; overflow-y: auto; display: grid; gap: 2px; }
.item { width: 100%; text-align: left; background: none; border: 0; padding: 8px; border-radius: 6px; cursor: pointer; color: inherit; display: grid; gap: 2px; }
.item:hover { background: var(--el-fill-color-light); }
.unread .text { font-weight: 600; }
.unread .item { border-left: 3px solid var(--el-color-primary); }
.text { overflow-wrap: anywhere; }
.excerpt { color: var(--el-text-color-regular); overflow-wrap: anywhere; }
.small { font-size: 12px; }
.more { margin-top: 6px; }
</style>
