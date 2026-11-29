// WebDAV (PV-54): `/dav/<path>` for desktop and mobile clients. HTTP Basic, where the password (or, for clients that
// only have one field, the user name) is a library API key; the user name is otherwise free (e.g. your email). Only
// the key's hash goes on to media-worker. HTTPS only. Destination headers must name this host and /dav/.

import type { Env } from "./env.js";
import { replayOrExecute } from "./idempotency.js";
import { LIBRARY_KEY_RE, LIBRARY_KEY_SUBJECT, libraryKeyHash } from "@saas/contracts/library-keys";

const DAV_METHODS = new Set(["OPTIONS", "PROPFIND", "PROPPATCH", "GET", "HEAD", "PUT", "DELETE", "MKCOL", "MOVE", "COPY", "LOCK", "UNLOCK"]);
const ALLOW = "OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY";
const FORWARD = ["content-type", "content-length", "depth", "overwrite", "if-match", "if-none-match", "range"];

export function isDavRoute(pathname: string): boolean {
  return pathname === "/dav" || pathname.startsWith("/dav/");
}

const challenge = () =>
  new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="Pixvault", charset="UTF-8"', "cache-control": "no-store" } });

/** The library key from a Basic header: the password, or the user name when the password is empty. */
export function davKey(authorization: string | null): string | null {
  if (!authorization) return null;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authorization.trim());
  if (!m) {
    const b = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    return b && LIBRARY_KEY_RE.test(b[1]!) ? b[1]! : null;
  }
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  const i = decoded.indexOf(":");
  const user = i < 0 ? decoded : decoded.slice(0, i);
  const pass = i < 0 ? "" : decoded.slice(i + 1);
  if (LIBRARY_KEY_RE.test(pass)) return pass;
  if (!pass && LIBRARY_KEY_RE.test(user)) return user;
  return null;
}

export async function handleDavRoute(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (!DAV_METHODS.has(method)) return new Response(null, { status: 405, headers: { allow: ALLOW } });
  if (url.protocol !== "https:" && env.ENVIRONMENT !== "test" && env.ENVIRONMENT !== "local") return new Response(null, { status: 403 });
  // Clients probe capabilities before they authenticate.
  if (method === "OPTIONS") return new Response(null, { status: 200, headers: { DAV: "1", Allow: ALLOW, "MS-Author-Via": "DAV" } });
  const key = davKey(request.headers.get("authorization"));
  if (!key) return challenge();
  if (!env.MEDIA_WORKER) return new Response(null, { status: 503 });

  const rest = url.pathname.slice("/dav".length) || "/";
  let destination: string | null = null;
  const dest = request.headers.get("destination");
  if (dest !== null) {
    let d: URL;
    try {
      d = new URL(dest, url);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (d.host !== url.host || !isDavRoute(d.pathname)) return new Response(null, { status: 502 });
    destination = d.pathname.slice("/dav".length) || "/";
  }

  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${key}`);
  // WebDAV requests count against the key's upload budget; there's no Idempotency-Key replay for them.
  headers.delete("idempotency-key");
  const keyed = new Request(url.toString(), { method, headers, body: request.body, duplex: "half" } as RequestInit);
  return replayOrExecute(keyed, requestId, env, "media_upload", async () => {
    const h = new Headers();
    h.set("x-request-id", requestId);
    h.set("x-actor-subject-id", await libraryKeyHash(key));
    h.set("x-actor-subject-type", LIBRARY_KEY_SUBJECT);
    h.set("x-actor-email", "");
    for (const n of FORWARD) {
      const v = request.headers.get(n);
      if (v) h.set(n, v);
    }
    if (destination !== null) h.set("x-dav-destination", destination);
    const target = new URL(`/v1/media/dav${rest}`, "https://media.internal");
    try {
      const res = await env.MEDIA_WORKER!.fetch(target.toString(), { method, headers: h, body: ["GET", "HEAD", "DELETE", "PROPFIND", "MKCOL", "MOVE", "COPY"].includes(method) ? null : keyed.body, duplex: "half" } as RequestInit);
      if (res.status === 401) return challenge();
      return new Response(res.body, { status: res.status, headers: res.headers });
    } catch {
      return new Response(null, { status: 503 });
    }
  });
}
