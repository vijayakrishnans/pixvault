// Library API keys (PV9): the key's shape and how it is hashed. api-edge hashes the bearer and forwards only the
// hash; media-worker looks the hash up. The raw key is shown once, at creation, and never stored or forwarded.

/** `pvk_` and 256 random bits, base64url. */
export const LIBRARY_KEY_RE = /^pvk_[A-Za-z0-9_-]{43}$/;
/** The part shown in lists: `pvk_` and the first 8 characters. */
export const LIBRARY_KEY_PREFIX_LEN = 12;
/** The subject type api-edge forwards for a library key; x-actor-subject-id then carries the key's hash. */
export const LIBRARY_KEY_SUBJECT = "library_key";

// contracts compiles without DOM or Workers types; both runtimes that call this (Workers, Node 20+) have these.
declare const crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } };
declare const TextEncoder: { new (): { encode(s: string): Uint8Array } };

export async function libraryKeyHash(key: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`pixvault-library-key:${key}`));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
