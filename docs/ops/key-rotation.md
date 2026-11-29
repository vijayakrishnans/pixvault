# Rotating the credential key (`STORAGE_KEK`)

`STORAGE_KEK` seals every customer bucket key, WebDAV password and channel token that storage-worker stores
(BYO storage backends and import sources). Each sealed value records the id of the key that sealed it, so a new key
can be brought in without a moment where anything stops opening. Rotate when a key may have been exposed, when someone
who could read Worker secrets leaves, or on a schedule.

The key values never need to be read back: you generate the new one, use it from a file only you can read, and
delete the file at the end. Run this per environment (`stage`, then `prod`), from `apps/storage-worker`.

## 1. Bring in the next key

```sh
umask 077
openssl rand -hex 32 > /tmp/pixvault-kek-next          # the new key; never print it
pnpm exec wrangler secret put STORAGE_KEK_NEXT --config wrangler.jsonc --env stage < /tmp/pixvault-kek-next
echo k2 | pnpm exec wrangler secret put STORAGE_KEK_NEXT_ID --config wrangler.jsonc --env stage
```

Use the next unused id (`k2`, then `k3`, …). From now on new values are sealed with the next key, and values sealed
with either key open. `GET /health` on storage-worker reports `"rotating": true`.

## 2. Re-seal what's stored

In the app at `/admin` → **Teams** → **Credential keys**, press **Re-seal a batch** until it shows `0 remaining`
(each press handles up to 200 values). `unreadable` must be 0: a value neither key opens is left as it was and
needs looking into (it would already have failed before the rotation).

## 3. Promote the next key, in this order

```sh
pnpm exec wrangler secret put STORAGE_KEK --config wrangler.jsonc --env stage < /tmp/pixvault-kek-next
echo k2 | pnpm exec wrangler secret put STORAGE_KEK_ID --config wrangler.jsonc --env stage
pnpm exec wrangler secret delete STORAGE_KEK_NEXT --config wrangler.jsonc --env stage
pnpm exec wrangler secret delete STORAGE_KEK_NEXT_ID --config wrangler.jsonc --env stage
shred -u /tmp/pixvault-kek-next 2>/dev/null || rm -f /tmp/pixvault-kek-next
```

Every intermediate state opens everything: after the first command the new key is current under the old id and also
the next key under the new id; after the second the ids match and the next key is ignored; then it's removed.

## 4. Check

Press **Re-seal a batch** once more: it should say the new id with `0 re-sealed, 0 remaining`. Open a library that
uses its own bucket and load a file. `GET /health` reports `"rotating": false`.

The old key is gone from the Worker. Nothing sealed with it remains (step 2), so it can't open anything stored.

Tests: `tests/storage-worker/src/rotation.test.ts` runs this sequence end to end.
