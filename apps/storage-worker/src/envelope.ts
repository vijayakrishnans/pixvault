// Envelope encryption for customer bucket credentials (PV7; OWASP A02/A04). Each backend gets its own random data
// key; the credentials are sealed with it (AES-256-GCM), and the data key is sealed with the key-encryption key
// (STORAGE_KEK, a Worker secret only this worker holds). Both seals are bound to the backend's org, library and id
// as additional data, so a sealed value copied onto another row won't open. Nothing here is logged.

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface BucketSecret {
  accessKeyId: string;
  secretAccessKey: string;
}

interface Sealed {
  v: 1;
  /** KEK id, for rotation. */
  kid: string;
  wdek: string;
  wiv: string;
  iv: string;
  ct: string;
}

function b64(u: Uint8Array): string {
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** STORAGE_KEK is 64 hex characters (32 bytes). */
export function parseKek(hex: string | undefined): Uint8Array | null {
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex.trim())) return null;
  return Uint8Array.from(hex.trim().match(/../g)!.map((h) => parseInt(h, 16)));
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw as Uint8Array<ArrayBuffer>, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export const aadFor = (orgId: string, libraryId: string, backendId: string) => enc.encode(`pixvault-storage:${orgId}:${libraryId}:${backendId}`);

export async function seal(kek: Uint8Array, secret: BucketSecret, aad: Uint8Array, kid = "k1"): Promise<string> {
  const dek = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wiv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad as Uint8Array<ArrayBuffer> }, await aesKey(dek), enc.encode(JSON.stringify(secret))));
  const wdek = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: wiv, additionalData: aad as Uint8Array<ArrayBuffer> }, await aesKey(kek), dek));
  dek.fill(0);
  const sealed: Sealed = { v: 1, kid, wdek: b64(wdek), wiv: b64(wiv), iv: b64(iv), ct: b64(ct) };
  return JSON.stringify(sealed);
}

/**
 * The keys this worker holds (PV-68, G96). `current` seals; while a rotation is under way `next` is set and seals
 * instead, and opening picks the key by the id recorded in each sealed value. Ids aren't secret.
 */
export interface Keyring {
  current: { id: string; key: Uint8Array };
  next?: { id: string; key: Uint8Array };
}
const KID = /^[A-Za-z0-9_-]{1,16}$/;

export function parseKeyring(env: { STORAGE_KEK?: string; STORAGE_KEK_ID?: string; STORAGE_KEK_NEXT?: string; STORAGE_KEK_NEXT_ID?: string }): Keyring | null {
  const key = parseKek(env.STORAGE_KEK);
  if (!key) return null;
  const id = env.STORAGE_KEK_ID && KID.test(env.STORAGE_KEK_ID.trim()) ? env.STORAGE_KEK_ID.trim() : "k1";
  const ring: Keyring = { current: { id, key } };
  const nextKey = parseKek(env.STORAGE_KEK_NEXT);
  const nextId = env.STORAGE_KEK_NEXT_ID?.trim();
  if (nextKey && nextId && KID.test(nextId) && nextId !== id) ring.next = { id: nextId, key: nextKey };
  return ring;
}

/** The key new seals use: the next key during a rotation, else the current one. */
export const sealingKey = (ring: Keyring) => ring.next ?? ring.current;

/** Seal with the keyring's sealing key, recording its id. */
export const sealWith = (ring: Keyring, secret: BucketSecret, aad: Uint8Array) => seal(sealingKey(ring).key, secret, aad, sealingKey(ring).id);

/** The id a sealed value was sealed with, or null. */
export function kidOf(sealedJson: string): string | null {
  try {
    const s = JSON.parse(sealedJson) as Partial<Sealed>;
    return typeof s.kid === "string" ? s.kid : null;
  } catch {
    return null;
  }
}

/** Open sealed credentials with a raw key or a keyring; null when the value, the key or the binding doesn't match. */
export async function open(keys: Uint8Array | Keyring, sealedJson: string, aad: Uint8Array): Promise<BucketSecret | null> {
  try {
    const s = JSON.parse(sealedJson) as Sealed;
    if (s.v !== 1) return null;
    let kek: Uint8Array;
    if (keys instanceof Uint8Array) kek = keys;
    else if (keys.next && s.kid === keys.next.id) kek = keys.next.key;
    else if (s.kid === keys.current.id) kek = keys.current.key;
    else return null;
    const dek = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.wiv) as Uint8Array<ArrayBuffer>, additionalData: aad as Uint8Array<ArrayBuffer> }, await aesKey(kek), unb64(s.wdek) as Uint8Array<ArrayBuffer>));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) as Uint8Array<ArrayBuffer>, additionalData: aad as Uint8Array<ArrayBuffer> }, await aesKey(dek), unb64(s.ct) as Uint8Array<ArrayBuffer>);
    dek.fill(0);
    const v = JSON.parse(dec.decode(pt)) as BucketSecret;
    return typeof v.accessKeyId === "string" && typeof v.secretAccessKey === "string" ? v : null;
  } catch {
    return null;
  }
}
