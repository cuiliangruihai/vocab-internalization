import { test } from "node:test";
import assert from "node:assert/strict";
import { createProfileStore } from "../runtime/profileStore.ts";

test("an interrupted native write preserves the last acknowledged learning data", async () => {
  const disk = new Map();
  let fail = false;
  const files = {
    read: async name => disk.get(name) ?? null,
    write: async (name, value) => {
      disk.set(name, fail ? value.slice(0, 20) : value);
      if (fail) throw new Error("disk full");
    },
  };
  const store = createProfileStore(files);
  assert.equal(await store.read(), null);
  await store.write(new Uint8Array([1, 2, 3]));
  fail = true;
  await assert.rejects(store.write(new Uint8Array([4, 5, 6])), /disk full/);
  const reopened = createProfileStore(files);
  assert.deepEqual(await reopened.read(), new Uint8Array([1, 2, 3]));
  fail = false;
  await reopened.write(new Uint8Array([7, 8, 9]));
  assert.deepEqual(await createProfileStore(files).read(), new Uint8Array([7, 8, 9]));
});

test("a storage read failure or corrupt-only profile never becomes an empty new database", async () => {
  await assert.rejects(createProfileStore({ read: async () => { throw new Error("read failed"); }, write: async () => {} }).read(), /read failed/);
  const store = createProfileStore({ read: async () => "corrupt", write: async () => assert.fail("must not overwrite") });
  await assert.rejects(store.read(), /校验失败/);
  await assert.rejects(store.write(new Uint8Array()), /先打开/);
});
