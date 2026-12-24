import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { createProfileSnapshots, applyProfileDelta, unpackProfile, profileFingerprint } from '../runtime/profileDelta.ts';

test('a same-size local answer writes changed blocks instead of the public vocabulary database', async () => {
  const database = randomFillSync(new Uint8Array(2 * 1024 * 1024));
  const capture = await createProfileSnapshots(null);
  const base = await capture({ 'vocab.sqlite': database });
  const edited = database.slice(); edited[17_000] ^= 1;
  const update = await capture({ 'vocab.sqlite': edited });
  assert.equal(update.kind, 'delta');
  assert.ok(update.data.length < 32_000, `small answer exported ${update.data.length} bytes`);
  const restored = applyProfileDelta(unpackProfile(base.data), update.data);
  assert.deepEqual(restored['vocab.sqlite'], edited);
  assert.equal(await profileFingerprint(restored), update.to);
  assert.equal(await capture({ 'vocab.sqlite': edited }), undefined);
});

test('growth, truncation, empty files and deleted media survive a restart and the next delta', async () => {
  const capture = await createProfileSnapshots(null);
  const base = await capture({ db: new Uint8Array(33_000), 'audio/old': new Uint8Array([1]) });
  const a = { db: new Uint8Array(12_345).fill(8), empty: new Uint8Array(), 'audio/new': new Uint8Array([4,5]) };
  const delta = await capture(a);
  const restored = applyProfileDelta(unpackProfile(base.data), delta.data);
  assert.deepEqual(restored, a);
  const afterRestart = await createProfileSnapshots(restored);
  const b = { ...a, db: new Uint8Array(99_999).fill(7) };
  const next = await afterRestart(b);
  assert.equal(next.from, delta.to);
  assert.deepEqual(applyProfileDelta(restored, next.data), b);
});

test('an accumulated history compacts without changing file bytes', async () => {
  const files = { db: new Uint8Array(100).fill(1) };
  const capture = await createProfileSnapshots(files, { count:128, bytes:0 });
  const edited = { db: files.db.slice() }; edited.db[0] = 2;
  const update = await capture(edited);
  assert.equal(update.kind, 'checkpoint');
  assert.deepEqual(applyProfileDelta(files, update.data), edited);
});

test('a long learning session consolidates history without rewriting the large unchanged base', async () => {
  const initial={db:randomFillSync(new Uint8Array(2*1024*1024))};
  const capture=await createProfileSnapshots(initial,{count:128,bytes:0});
  const edited={db:initial.db.slice()};edited.db[17000]^=1;
  const update=await capture(edited);
  assert.ok(update.data.length<32_000,`history consolidation rewrote ${update.data.length} bytes`);
  assert.deepEqual(applyProfileDelta(initial,update.data),edited);
});

test('reopening a long journal applies small pages without copying the complete database per record',async()=>{
 const data=randomFillSync(new Uint8Array(2*1024*1024)), files={db:data};
 const capture=await createProfileSnapshots(files);
 const edited=data.slice();edited[17500]^=1;
 const update=await capture({db:edited});
 const restored=applyProfileDelta(files,update.data,true);
 assert.equal(restored,files);assert.equal(restored.db,data);assert.deepEqual(restored.db,edited);
});
