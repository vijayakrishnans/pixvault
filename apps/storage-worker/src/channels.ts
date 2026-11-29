// Channel files for imports (PV10, PV-64): an old image host may have kept its files on Telegram, Discord or Hugging
// Face, recording only references (a Telegram file id, a Discord channel and message, a Hugging Face dataset path).
// With the tokens the team gives, storage-worker fetches those files directly when the old site doesn't serve them.
//
// Read-only and host-locked (OWASP A10): token checks are identity calls (getMe, users/@me, whoami-v2); downloads are
// GETs to api.telegram.org, discord.com and its attachment CDN, and huggingface.co and its CDN, nowhere else; any
// redirect is followed by hand only to those hosts, and Authorization goes only to the API host. Tokens are never
// put in a response, a log line or an error.

export interface ChannelTokens {
  telegram?: string;
  discord?: string;
  huggingface?: string;
}

export type ChannelRef =
  | { kind: "telegram"; fileId: string }
  | { kind: "discord"; channelId: string; messageId: string }
  | { kind: "hf"; repo: string; path: string };

const TG_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const DISCORD_TOKEN = /^[A-Za-z0-9._-]{50,100}$/;
const HF_TOKEN = /^hf_[A-Za-z0-9]{20,64}$/;
const SNOWFLAKE = /^\d{5,25}$/;
const TG_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const HF_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export function validateTokens(raw: Record<string, unknown>): { ok: true; value: ChannelTokens } | { ok: false; fields: Record<string, string[]> } {
  const fields: Record<string, string[]> = {};
  const t: ChannelTokens = {};
  const str = (k: string) => (typeof raw[k] === "string" && (raw[k] as string).trim() ? (raw[k] as string).trim() : undefined);
  const tg = str("telegramBotToken");
  const dc = str("discordBotToken");
  const hf = str("huggingfaceToken");
  if (tg !== undefined) TG_TOKEN.test(tg) ? (t.telegram = tg) : (fields.telegramBotToken = ["A Telegram bot token, like 123456789:AA…"]);
  if (dc !== undefined) DISCORD_TOKEN.test(dc) ? (t.discord = dc) : (fields.discordBotToken = ["A Discord bot token"]);
  if (hf !== undefined) HF_TOKEN.test(hf) ? (t.huggingface = hf) : (fields.huggingfaceToken = ["A Hugging Face token, like hf_…"]);
  if (!Object.keys(fields).length && !Object.keys(t).length) fields.channels = ["Give at least one token"];
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value: t };
}

export function parseChannelRef(raw: unknown): ChannelRef | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === "telegram" && typeof r.fileId === "string" && TG_FILE_ID.test(r.fileId)) return { kind: "telegram", fileId: r.fileId };
  if (r.kind === "discord" && typeof r.channelId === "string" && typeof r.messageId === "string" && SNOWFLAKE.test(r.channelId) && SNOWFLAKE.test(r.messageId)) return { kind: "discord", channelId: r.channelId, messageId: r.messageId };
  if (r.kind === "hf" && typeof r.repo === "string" && typeof r.path === "string" && HF_REPO.test(r.repo) && r.path.length > 0 && r.path.length <= 1024 && !r.path.split("/").some((s) => s === ".." || s === ".")) return { kind: "hf", repo: r.repo, path: r.path };
  return null;
}

class ChannelError extends Error {}
const fail = (code: string) => new ChannelError(code);

/** Prove each token works with a read-only identity call. Returns the first failing token's code, or null. */
export async function checkTokens(f: typeof fetch, t: ChannelTokens): Promise<string | null> {
  if (t.telegram) {
    const r = await f(`https://api.telegram.org/bot${t.telegram}/getMe`, { method: "GET", redirect: "manual" }).catch(() => null);
    if (!r || !r.ok || ((await r.json().catch(() => ({}))) as { ok?: boolean }).ok !== true) return "TelegramTokenRefused";
  }
  if (t.discord) {
    const r = await f("https://discord.com/api/v10/users/@me", { method: "GET", redirect: "manual", headers: { authorization: `Bot ${t.discord}` } }).catch(() => null);
    if (!r || !r.ok) return "DiscordTokenRefused";
  }
  if (t.huggingface) {
    const r = await f("https://huggingface.co/api/whoami-v2", { method: "GET", redirect: "manual", headers: { authorization: `Bearer ${t.huggingface}` } }).catch(() => null);
    if (!r || !r.ok) return "HuggingFaceTokenRefused";
  }
  return null;
}

const DISCORD_CDN = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const hfHost = (h: string) => h === "huggingface.co" || h.endsWith(".huggingface.co") || h.endsWith(".hf.co");

/** GET a URL, following up to 3 redirects by hand, each to an allowed https host; auth only on the first hop. */
async function getFollowing(f: typeof fetch, url: string, allowed: (host: string) => boolean, auth?: string): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(current);
    if (u.protocol !== "https:" || !allowed(u.hostname)) throw fail("ChannelRedirectRefused");
    const res = await f(current, { method: "GET", redirect: "manual", headers: hop === 0 && auth ? { authorization: auth } : {} });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw fail("ChannelRedirectRefused");
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw fail("ChannelRedirectRefused");
}

/** A channel file's bytes, or an error code. */
export async function fetchChannelFile(f: typeof fetch, t: ChannelTokens, ref: ChannelRef): Promise<Response> {
  if (ref.kind === "telegram") {
    if (!t.telegram) throw fail("NoTelegramToken");
    const info = await f(`https://api.telegram.org/bot${t.telegram}/getFile?file_id=${encodeURIComponent(ref.fileId)}`, { method: "GET", redirect: "manual" });
    const j = (await info.json().catch(() => ({}))) as { ok?: boolean; result?: { file_path?: string } };
    const path = j.result?.file_path;
    if (!info.ok || j.ok !== true || !path || !/^[A-Za-z0-9_./-]{1,300}$/.test(path) || path.includes("..")) throw fail(info.status === 400 ? "TelegramFileGone" : "TelegramFailed");
    return getFollowing(f, `https://api.telegram.org/file/bot${t.telegram}/${path}`, (h) => h === "api.telegram.org");
  }
  if (ref.kind === "discord") {
    if (!t.discord) throw fail("NoDiscordToken");
    const msg = await f(`https://discord.com/api/v10/channels/${ref.channelId}/messages/${ref.messageId}`, { method: "GET", redirect: "manual", headers: { authorization: `Bot ${t.discord}` } });
    if (msg.status === 404) throw fail("DiscordMessageGone");
    if (!msg.ok) throw fail("DiscordFailed");
    const url = ((await msg.json().catch(() => ({}))) as { attachments?: { url?: string }[] }).attachments?.[0]?.url;
    if (!url) throw fail("DiscordNoAttachment");
    return getFollowing(f, url, (h) => DISCORD_CDN.has(h));
  }
  const url = `https://huggingface.co/datasets/${ref.repo}/resolve/main/${ref.path.split("/").map(encodeURIComponent).join("/")}`;
  return getFollowing(f, url, hfHost, t.huggingface ? `Bearer ${t.huggingface}` : undefined);
}

export function channelCode(e: unknown): string {
  return e instanceof ChannelError ? e.message : ["AbortError", "TimeoutError"].includes((e as { name?: string } | null)?.name ?? "") ? "Timeout" : "Unreachable";
}
