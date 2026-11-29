// PV-54: the edge's WebDAV door. Basic auth with a library key as the password (or the user name), a challenge when
// it's missing, the key's hash only going on, Destination checked against this host.

import { davKey, handleDavRoute, isDavRoute } from "@api-edge/dav-facade";
import { libraryKeyHash } from "@saas/contracts/library-keys";

const KEY = "pvk_" + "D".repeat(43);
const basic = (s: string) => `Basic ${Buffer.from(s).toString("base64")}`;

function media() {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    fetcher: { fetch: async (u: string, init: RequestInit) => (calls.push({ url: u, init }), new Response(null, { status: 207 })) } as unknown as Fetcher,
  };
}

describe("api-edge WebDAV", () => {
  it("matches /dav and below only", () => {
    expect(isDavRoute("/dav")).toBe(true);
    expect(isDavRoute("/dav/a/b")).toBe(true);
    expect(isDavRoute("/davx")).toBe(false);
    expect(isDavRoute("/v1/dav")).toBe(false);
  });

  it("finds the key in the password, or the user name when there's no password", () => {
    expect(davKey(basic(`me@example.test:${KEY}`))).toBe(KEY);
    expect(davKey(basic(`${KEY}:`))).toBe(KEY);
    expect(davKey(basic(KEY))).toBe(KEY);
    expect(davKey(`Bearer ${KEY}`)).toBe(KEY);
    expect(davKey(basic("me:hunter2"))).toBeNull();
    expect(davKey("Basic !!!")).toBeNull();
    expect(davKey(null)).toBeNull();
  });

  it("answers OPTIONS without auth, challenges without a key, and forwards only the hash", async () => {
    const m = media();
    const env = { MEDIA_WORKER: m.fetcher, ENVIRONMENT: "test" } as never;
    const o = await handleDavRoute(new Request("https://edge/dav/", { method: "OPTIONS" }), env, "r1");
    expect(o.status).toBe(200);
    expect(o.headers.get("dav")).toBe("1");
    const c = await handleDavRoute(new Request("https://edge/dav/", { method: "PROPFIND" }), env, "r2");
    expect(c.status).toBe(401);
    expect(c.headers.get("www-authenticate")).toMatch(/^Basic realm="Pixvault"/);
    expect(m.calls).toHaveLength(0);

    const r = await handleDavRoute(new Request("https://edge/dav/a%20b/c.png", { method: "PROPFIND", headers: { authorization: basic(`me:${KEY}`), depth: "1" } }), env, "r3");
    expect(r.status).toBe(207);
    expect(m.calls[0]!.url).toBe("https://media.internal/v1/media/dav/a%20b/c.png");
    const h = new Headers(m.calls[0]!.init.headers);
    expect(h.get("x-actor-subject-type")).toBe("library_key");
    expect(h.get("x-actor-subject-id")).toBe(await libraryKeyHash(KEY));
    expect(h.get("depth")).toBe("1");
    expect(h.get("authorization")).toBeNull();
    expect(JSON.stringify([...h])).not.toContain(KEY);
  });

  it("passes MOVE's destination as a path on this host, and refuses another host", async () => {
    const m = media();
    const env = { MEDIA_WORKER: m.fetcher, ENVIRONMENT: "test" } as never;
    const ok = await handleDavRoute(new Request("https://edge/dav/a.png", { method: "MOVE", headers: { authorization: basic(`x:${KEY}`), destination: "https://edge/dav/b%20c.png", overwrite: "F" } }), env, "r4");
    expect(ok.status).toBe(207);
    const h = new Headers(m.calls[0]!.init.headers);
    expect(h.get("x-dav-destination")).toBe("/b%20c.png");
    expect(h.get("overwrite")).toBe("F");
    const other = await handleDavRoute(new Request("https://edge/dav/a.png", { method: "MOVE", headers: { authorization: basic(`x:${KEY}`), destination: "https://evil.example/dav/b.png" } }), env, "r5");
    expect(other.status).toBe(502);
    const outside = await handleDavRoute(new Request("https://edge/dav/a.png", { method: "COPY", headers: { authorization: basic(`x:${KEY}`), destination: "https://edge/v1/organizations/x" } }), env, "r6");
    expect(outside.status).toBe(502);
    expect(m.calls).toHaveLength(1);
  });

  it("refuses plain HTTP outside tests, and unknown methods", async () => {
    const m = media();
    const prod = await handleDavRoute(new Request("http://edge/dav/", { method: "PROPFIND", headers: { authorization: basic(`x:${KEY}`) } }), { MEDIA_WORKER: m.fetcher, ENVIRONMENT: "prod" } as never, "r7");
    expect(prod.status).toBe(403);
    const bad = await handleDavRoute(new Request("https://edge/dav/", { method: "PATCH" }), { MEDIA_WORKER: m.fetcher, ENVIRONMENT: "test" } as never, "r8");
    expect(bad.status).toBe(405);
    expect(m.calls).toHaveLength(0);
  });
});

describe("the worker's front door for WebDAV", () => {
  it("a client's OPTIONS (no Origin) reaches WebDAV; a browser preflight still gets CORS", async () => {
    const { default: worker } = await import("@api-edge/index");
    const env = { ENVIRONMENT: "test", CORS_ALLOWED_ORIGINS: "https://app.example" } as never;
    const probe = await worker.fetch(new Request("https://edge/dav/", { method: "OPTIONS" }), env);
    expect(probe.status).toBe(200);
    expect(probe.headers.get("dav")).toBe("1");
    const pre = await worker.fetch(new Request("https://edge/dav/", { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "PROPFIND" } }), env);
    expect(pre.status).toBe(204);
    expect(pre.headers.get("dav")).toBeNull();
  });
});
